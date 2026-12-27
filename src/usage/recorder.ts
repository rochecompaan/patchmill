import fs from "node:fs/promises";
import { probeIssueLock as probeLock } from "../kernel/lock.ts";
import {
  EventLedgerError,
  type EventLedger,
  type NewLedgerEvent,
  type RunnerIdentity,
} from "../ledger/types.ts";
import {
  readUsageEvidence,
  type Skip,
  type UsageEvidence,
  type UsageFact,
  type UsageFault,
} from "./evidence.ts";
import type { StatFn } from "./inventory.ts";
import { clearingKey, faultKey, LedgerIndex } from "./ledger-index.ts";
import {
  markerIsCurrent,
  readMarker,
  writeMarker,
  type UsageMarker,
} from "./marker.ts";
import { addFault } from "./session-file.ts";
import {
  isFinished,
  listSources,
  sourceAt,
  type UsageSource,
} from "./source.ts";

export { isUsageRecorded } from "./marker.ts";

export type UsageRecorder = {
  /** Records one finished source. Never throws. */
  sourceEnded(dir: string): Promise<void>;
  /** Records every unrecorded finished source. Never throws. */
  catchUp(): Promise<void>;
};

export type UsageRecorderInput = {
  ledger: EventLedger;
  runsDir: string;
  runner: RunnerIdentity;
  host: string;
  now: () => Date;
  log: (line: string) => void;
  probeIssueLock?: (path: string) => Promise<boolean>;
  isProcessAlive?: (pid: number) => boolean;
  /** For tests: the stat of the stable read. */
  stat?: StatFn;
};

const PREFIX = "patchmill run:";

const SKIP_TEXT: Record<Skip["why"], string> = {
  "no-phase": "no phase recorded",
  "planning-record-missing": "planning record missing",
  "async-usage-not-found": "subagent usage not found",
  "held-form-missing": "recorded subagent usage missing",
};

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isConflict(error: unknown): boolean {
  return (
    error instanceof EventLedgerError && error.code === "idempotency-conflict"
  );
}

type Chosen = { facts: UsageFact[]; faults: UsageFault[]; skipped: Skip[] };

/**
 * Records Pi usage as Ledger events. It runs one recording at a time. For one
 * source: the facts, then the faults and clearings, then the marker.
 */
export function createUsageRecorder(input: UsageRecorderInput): UsageRecorder {
  const index = new LedgerIndex(input.ledger);
  const confirmed = new Set<string>();
  const reported = new Set<string>();
  let chain: Promise<void> = Promise.resolve();
  const log = (line: string) => {
    try {
      input.log(`${PREFIX} ${line}`);
    } catch {
      /* A log sink cannot stop recording. */
    }
  };

  function queue(work: () => Promise<void>): Promise<void> {
    const run = chain.then(work).catch((error: unknown) => {
      log(`usage recording failed: ${message(error)}`);
    });
    chain = run;
    return run;
  }

  function envelope(source: UsageSource, key: string, occurredAt: string) {
    return {
      idempotencyKey: key,
      occurredAt,
      runner: input.runner,
      ...(source.issue !== undefined ? { issue: source.issue } : {}),
      ...(source.runAttemptId !== undefined
        ? { runAttemptId: source.runAttemptId }
        : {}),
    };
  }

  function factEvent(source: UsageSource, fact: UsageFact): NewLedgerEvent {
    return {
      ...envelope(source, fact.idempotencyKey, fact.occurredAt),
      type: "usage.recorded",
      payload: fact.payload,
    };
  }

  /** True when the source recorded this usage before Patchmill knew the child
   * usage rows. */
  function oldKeyHeld(source: UsageSource, fact: UsageFact): boolean {
    return (fact.origin?.oldKeys ?? []).some((key) =>
      index.holds(source.key, key),
    );
  }

  /** True when the ledger holds this child in another form. A child usage row
   * proves only a child with a known model. */
  function alreadyRecorded(
    source: UsageSource,
    fact: UsageFact,
    fromRows: boolean,
  ): boolean {
    if (!fact.origin) return false;
    if (oldKeyHeld(source, fact)) return true;
    const { runId, attributed } = fact.origin;
    if (runId === undefined || !attributed) return false;
    const holders = index.rowHolders(runId);
    return fromRows
      ? [...holders].some((holder) => holder !== source.key)
      : holders.size > 0;
  }

  /**
   * One form for each async run: the held form, else the completion, else the
   * child file, else the child usage rows. The child file cannot follow rows
   * that the ledger holds, because it repeats them. Then it drops each child
   * that the ledger already holds.
   */
  function choose(source: UsageSource, evidence: UsageEvidence): Chosen {
    const chosen: Chosen = {
      facts: [...evidence.facts],
      faults: [...evidence.faults],
      skipped: [...evidence.skipped],
    };
    for (const forms of evidence.asyncForms) {
      // An async run ID is unique: the source that recorded it first owns it,
      // so a later attempt that waits for the same run adds nothing.
      if (index.heldElsewhere(source.key, forms.asyncId)) continue;
      const held = index.heldForm(source.key, forms.asyncId);
      const rowsHeld =
        index.rowHolders(forms.asyncId).size > 0 ||
        (forms.rows?.facts.some((fact) => oldKeyHeld(source, fact)) ?? false);
      const form = held
        ? forms[held]
        : (forms.completion ??
          (rowsHeld ? forms.rows : (forms.file ?? forms.rows)));
      if (!form) {
        if (held)
          chosen.skipped.push({
            entry: `async/${forms.asyncId}`,
            why: "held-form-missing",
          });
        continue;
      }
      const fromRows = form === forms.rows;
      chosen.facts.push(
        ...form.facts.filter(
          (fact) => !alreadyRecorded(source, fact, fromRows),
        ),
      );
      chosen.faults.push(...form.faults);
    }
    return chosen;
  }

  /** Appends the facts. Returns the conflict faults, or false on a failure. */
  async function appendFacts(
    source: UsageSource,
    facts: UsageFact[],
  ): Promise<UsageFault[] | false> {
    if (facts.length === 0) return [];
    try {
      await input.ledger.append(facts.map((fact) => factEvent(source, fact)));
      return [];
    } catch (error) {
      if (!isConflict(error)) {
        log(`cannot record usage of ${source.key}: ${message(error)}`);
        return false;
      }
    }
    const sink = { facts: [], faults: [] as UsageFault[] };
    for (const fact of facts)
      try {
        await input.ledger.append([factEvent(source, fact)]);
      } catch (error) {
        if (!isConflict(error)) {
          log(`cannot record usage of ${source.key}: ${message(error)}`);
          return false;
        }
        addFault(sink, {
          source: source.key,
          reason: "conflict",
          file: fact.payload.file,
          line: fact.line,
          hash: fact.fileHash,
        });
      }
    return sink.faults;
  }

  /** Appends new faults and clearings. Returns whether faults remain, or false. */
  async function appendFaults(
    source: UsageSource,
    faults: UsageFault[],
  ): Promise<{ faulted: boolean } | false> {
    await index.refresh();
    const open = index.openFaults(source.key);
    const bases = new Set(faults.map((fault) => fault.base));
    const occurredAt = input.now().toISOString();
    const events: NewLedgerEvent[] = [];
    const added: UsageFault[] = [];
    for (const fault of faults) {
      if (open.has(fault.base) || added.some((a) => a.base === fault.base))
        continue;
      added.push(fault);
      events.push({
        ...envelope(
          source,
          faultKey(fault.base, index.nextOccurrence(fault.base)),
          occurredAt,
        ),
        type: "usage.faulted",
        payload: fault.payload,
      });
    }
    for (const [base, key] of open)
      if (!bases.has(base))
        events.push({
          ...envelope(source, clearingKey(key), occurredAt),
          type: "usage.fault-cleared",
          payload: { source: source.key, faultKey: key },
        });
    if (events.length > 0) {
      try {
        await input.ledger.append(events);
      } catch (error) {
        log(`cannot record usage faults of ${source.key}: ${message(error)}`);
        if (!isConflict(error)) return false;
        await index.refresh();
        return { faulted: true };
      }
      for (const fault of added)
        log(
          `usage-data fault in ${source.key}: ${fault.payload.reason} ${fault.payload.file ?? "-"}:${fault.payload.line ?? "-"}`,
        );
      await index.refresh();
    }
    return { faulted: faults.length > 0 };
  }

  function reportSkips(
    source: UsageSource,
    skipped: Skip[],
    previous: UsageMarker | undefined,
  ): string[] {
    const entries = skipped.map((skip) => `${skip.entry} ${skip.why}`);
    for (const [i, skip] of skipped.entries()) {
      const id = `${source.key}\n${entries[i]}`;
      if (previous?.skipped.includes(entries[i]!) || reported.has(id)) continue;
      reported.add(id);
      log(
        `usage skipped for ${source.key}/${skip.entry}: ${SKIP_TEXT[skip.why]}`,
      );
    }
    return entries;
  }

  async function record(source: UsageSource): Promise<boolean> {
    const evidence = await readUsageEvidence(
      source,
      input.stat ? { stat: input.stat } : {},
    );
    // A file that changed during the read is read again at the next catch-up.
    if (evidence.unstable) return false;
    // Triage and Issue ranking take their issue from the same read.
    if (source.kind === "triage" || source.kind === "selection") {
      const { issue: _discovered, ...rest } = source;
      source = {
        ...rest,
        ...(evidence.producer.issue !== undefined
          ? { issue: evidence.producer.issue }
          : {}),
      };
    }
    await index.refresh();
    const chosen = choose(source, evidence);
    const previous = await readMarker(source.dir);
    const skipped = reportSkips(source, chosen.skipped, previous);
    const conflicts = await appendFacts(source, chosen.facts);
    if (conflicts === false) return false;
    const faults = await appendFaults(source, [...chosen.faults, ...conflicts]);
    if (faults === false) return false;
    await writeMarker(source.dir, {
      ledgerId: input.ledger.ledgerId,
      status: faults.faulted ? "faulted" : "recorded",
      facts: chosen.facts.length,
      skipped,
      stopped: evidence.stopped,
      writtenAt: input.now().toISOString(),
      inventory: evidence.inventory,
    });
    return true;
  }

  async function recordSafely(source: UsageSource): Promise<void> {
    try {
      if (await record(source)) confirmed.delete(source.dir);
    } catch (error) {
      log(`cannot record usage of ${source.key}: ${message(error)}`);
    }
  }

  const finishedInput = () => ({
    now: input.now(),
    host: input.host,
    probeIssueLock: input.probeIssueLock ?? probeLock,
    isProcessAlive: input.isProcessAlive ?? processAlive,
  });

  return {
    sourceEnded(dir) {
      return queue(async () => {
        const source = await sourceAt(input.runsDir, dir);
        // An attempt that stopped before its directory existed made no usage.
        if (!source || !(await isDirectory(source.dir))) return;
        confirmed.add(source.dir);
        await recordSafely(source);
      });
    },
    catchUp() {
      return queue(async () => {
        const sources = await listSources(input.runsDir, (dir, error) =>
          log(`cannot list usage sources in ${dir}: ${message(error)}`),
        );
        for (const source of sources) {
          try {
            const marker = await readMarker(source.dir);
            if (await markerIsCurrent(source, marker, input.ledger.ledgerId))
              continue;
            if (
              !confirmed.has(source.dir) &&
              !(await isFinished(source, finishedInput()))
            )
              continue;
          } catch (error) {
            log(`cannot check usage of ${source.key}: ${message(error)}`);
            continue;
          }
          await recordSafely(source);
        }
      });
    },
  };
}
