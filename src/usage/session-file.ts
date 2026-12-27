import { createHash } from "node:crypto";
import { parseUsageRecorded } from "../ledger/usage-events.ts";
import { parseSessionRows } from "../kernel/pi-cost.ts";
import {
  asyncLaunch,
  childModel,
  notifiedChildFiles,
  object,
  readUsageAmounts,
  usageCandidates,
  type UsageCandidate,
} from "../kernel/pi-usage-records.ts";
import type {
  UsageFaultedPayload,
  UsageFaultReason,
  UsagePhase,
  UsageRecordedPayload,
} from "../ledger/types.ts";

/** What the ledger can hold already for one child of a background run. */
export type FactOrigin = {
  /** The run ID that the child usage row of this child names. */
  runId?: string;
  /** pi-subagents writes a row for this child, because its model is known. */
  attributed: boolean;
  /** The keys that Patchmill gave to this usage before it knew the child usage
   * rows and the 0.91 tools. */
  oldKeys: string[];
};

export type UsageFact = {
  idempotencyKey: string;
  occurredAt: string;
  payload: UsageRecordedPayload;
  /** In memory only, for a conflict fault. */
  line: number;
  /** In memory only, for a conflict fault. */
  fileHash: string;
  /** In memory only, on the facts of a completion or of child usage rows. */
  origin?: FactOrigin;
};

export type UsageFault = {
  /** `<source key>:<reason>:<file>:<line>:<hash>`, without the occurrence. */
  base: string;
  payload: UsageFaultedPayload;
};

/** Where the facts and faults of some rows go. */
export type Sink = { facts: UsageFact[]; faults: UsageFault[] };

const DETAILS: Record<UsageFaultReason, string> = {
  unreadable: "The usage evidence cannot be read.",
  "invalid-usage": "The usage row is not valid.",
  "missing-cost": "The usage row has tokens but no cost.",
  conflict: "A recorded usage row has other content now.",
};

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function usageKey(source: string, identity: unknown[]): string {
  return `usage:${source}:${sha256(JSON.stringify(identity))}`;
}

export function addFault(
  sink: Sink,
  input: {
    source: string;
    reason: UsageFaultReason;
    file?: string;
    line?: number;
    hash: string;
  },
): void {
  const base = [
    input.source,
    input.reason,
    input.file ?? "-",
    input.line ?? "-",
    input.hash,
  ].join(":");
  const bases = faultBases(sink.faults);
  if (bases.has(base)) return;
  bases.add(base);
  sink.faults.push({
    base,
    payload: {
      source: input.source,
      reason: input.reason,
      ...(input.file !== undefined ? { file: input.file } : {}),
      ...(input.line !== undefined ? { line: input.line } : {}),
      detail: DETAILS[input.reason],
    },
  });
}

// Lookups by key, so that a large session file is read in linear time. An
// index that no longer matches its array is built again.
const factIndex = new WeakMap<UsageFact[], Map<string, UsageFact>>();
const faultIndex = new WeakMap<UsageFault[], Set<string>>();

function factsByKey(facts: UsageFact[]): Map<string, UsageFact> {
  let index = factIndex.get(facts);
  if (!index || index.size !== facts.length) {
    index = new Map(facts.map((fact) => [fact.idempotencyKey, fact]));
    factIndex.set(facts, index);
  }
  return index;
}

function faultBases(faults: UsageFault[]): Set<string> {
  let index = faultIndex.get(faults);
  if (!index || index.size !== faults.length) {
    index = new Set(faults.map((fault) => fault.base));
    faultIndex.set(faults, index);
  }
  return index;
}

function timestamp(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

type Model = { provider?: string; model?: string };

/** The context that one usage row needs. */
export type RowContext = {
  source: string;
  phase: UsagePhase;
  /** The `file` of the payload; also the first part of the key. */
  keyFile: string;
  /** The file that faults name. */
  faultFile: string;
  hash: string;
  line: number;
  occurredAt: string | undefined;
  /** The entry ID, or undefined for a key by line or by child index only. */
  entry: string | number | undefined;
  /** The model of a summary row. */
  inherited?: Model;
  origin?: FactOrigin;
  /** Separates the runs that one wait returns in a recovered child file. */
  run?: string;
};

function modelOf(candidate: UsageCandidate, inherited?: Model): Model {
  if (candidate.kind === "aggregate") return {};
  if (candidate.kind === "child") {
    const model = childModel(candidate.model);
    return {
      ...(candidate.provider ? { provider: candidate.provider } : {}),
      ...(candidate.model && model !== "Unknown model" ? { model } : {}),
    };
  }
  if (candidate.model)
    return {
      ...(candidate.provider ? { provider: candidate.provider } : {}),
      model: candidate.model,
    };
  return inherited ?? {};
}

/** Turns one usage candidate into a fact, a fault, or nothing. */
export function usageRow(
  sink: Sink,
  candidate: UsageCandidate,
  context: RowContext,
): void {
  const fault = (reason: UsageFaultReason) =>
    addFault(sink, {
      source: context.source,
      reason,
      file: context.faultFile,
      line: context.line,
      hash: context.hash,
    });
  const amounts = readUsageAmounts(candidate.raw);
  if ("fault" in amounts) return fault(amounts.fault);
  const { input, output, cacheRead, cacheWrite, cost } = amounts;
  if (input + output + cacheRead + cacheWrite === 0) return;
  if (context.occurredAt === undefined) return fault("invalid-usage");
  const identity = [
    context.keyFile,
    context.entry ?? null,
    candidate.kind === "child"
      ? (candidate.childIndex ?? null)
      : candidate.kind === "aggregate"
        ? "aggregate"
        : null,
    ...(context.run !== undefined ? [context.run] : []),
  ];
  const idempotencyKey = usageKey(context.source, identity);
  const payload: UsageRecordedPayload = {
    source: context.source,
    file: context.keyFile,
    phase: context.phase,
    ...modelOf(candidate, context.inherited),
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    costUsd: cost,
    unpriced: cost === 0,
  };
  // A field that the ledger would refuse makes the row invalid, not the batch.
  try {
    parseUsageRecorded(payload);
  } catch {
    return fault("invalid-usage");
  }
  // An exact replay of a row counts once; other usage under its key conflicts.
  const byKey = factsByKey(sink.facts);
  const known = byKey.get(idempotencyKey);
  if (known) {
    if (
      known.occurredAt !== context.occurredAt ||
      JSON.stringify(known.payload) !== JSON.stringify(payload)
    )
      fault("conflict");
    // Another session file can hold the same row, under its own old key.
    else if (known.origin && context.origin)
      known.origin.oldKeys = [
        ...new Set([...known.origin.oldKeys, ...context.origin.oldKeys]),
      ];
    return;
  }
  const fact: UsageFact = {
    idempotencyKey,
    occurredAt: context.occurredAt,
    payload,
    line: context.line,
    fileHash: context.hash,
    ...(context.origin ? { origin: context.origin } : {}),
  };
  byKey.set(idempotencyKey, fact);
  sink.facts.push(fact);
}

export type Completion = {
  line: number;
  occurredAt: string | undefined;
  children: UsageCandidate[];
};

/** What one session file holds apart from its own facts and faults. */
export type FileRead = {
  launches: { asyncId: string; line: number }[];
  /** The first completion of each async run ID in the file. */
  completions: Map<string, Completion>;
  /** The first child file that a notice names for each async run ID. */
  notices: Map<string, string>;
  /** The old keys of the child usage rows, by the run ID that they name. */
  rowKeys: Map<string, string[]>;
  /** The old keys of the tool results that return a child, by the run ID that
   * its row names. */
  resultKeys: Map<string, string[]>;
};

/** The run ID that the child usage row of a child entry names. */
export function attributionOf(candidate: UsageCandidate): string | undefined {
  return candidate.childRunId ?? candidate.runId;
}

function addTo(map: Map<string, string[]>, id: string, key: string): void {
  const keys = map.get(id);
  if (!keys) map.set(id, [key]);
  else if (!keys.includes(key)) keys.push(key);
}

/**
 * Reads the own rows of one session file into `sink`. A file with a `session`
 * header skips the rows that a Pi fork copied: rows with a valid timestamp
 * earlier than the header. Completion children go to `completions`. A child
 * usage row copies a child entry, so it goes to `rows`, or nowhere when a
 * child entry of the file already counts for it.
 */
export function readFileRows(
  sink: Sink,
  bytes: Buffer,
  input: {
    source: string;
    phase: UsagePhase;
    file: string;
    /** For a recovered child file: `async/<asyncId>/file`. */
    keyFile?: string;
    /** Collects the child usage rows that no direct child entry of the file
     * repeats, by the run ID that they name. The session files of one source
     * share it, because two files can hold the same row. A recovered child
     * file has none: it counts its rows directly. */
    rows?: Map<string, Sink>;
    hash: string;
  },
): FileRead {
  const read: FileRead = {
    launches: [],
    completions: new Map(),
    notices: new Map(),
    rowKeys: new Map(),
    resultKeys: new Map(),
  };
  const rows = parseSessionRows(bytes);
  const keyFile = input.keyFile ?? input.file;
  const first = rows[0];
  const header =
    first && "value" in first && object(first.value)?.type === "session"
      ? Date.parse(timestamp(object(first.value)?.timestamp) ?? "")
      : undefined;
  const copied = (occurredAt: string | undefined) =>
    header !== undefined &&
    !Number.isNaN(header) &&
    occurredAt !== undefined &&
    Date.parse(occurredAt) < header;
  // A row comes before its tool result, so find the counted entries first. A
  // recovered child file counts its completion children directly too.
  const counted = new Set<string>();
  for (const row of rows) {
    if ("error" in row || copied(timestamp(object(row.value)?.timestamp)))
      continue;
    for (const candidate of usageCandidates(row.value)) {
      if (candidate.kind !== "child") continue;
      const id = attributionOf(candidate);
      if (id && (candidate.runId === undefined || input.keyFile !== undefined))
        counted.add(id);
    }
  }
  let latest: Model | undefined;
  /** For a recovered child file: the entry that first returns each run. */
  const returned = new Map<string, string | number>();
  for (const row of rows) {
    if ("error" in row) {
      addFault(sink, {
        source: input.source,
        reason: "unreadable",
        file: keyFile,
        line: row.line,
        hash: input.hash,
      });
      continue;
    }
    if (row === first && header !== undefined) continue;
    const top = object(row.value);
    const message = object(top?.message);
    if (top?.type === "model_change" && text(top.modelId))
      latest = {
        ...(text(top.provider) ? { provider: top.provider as string } : {}),
        model: top.modelId as string,
      };
    if (message?.role === "assistant" && text(message.model))
      latest = {
        ...(text(message.provider)
          ? { provider: message.provider as string }
          : {}),
        model: message.model as string,
      };
    const occurredAt = timestamp(top?.timestamp);
    if (copied(occurredAt)) continue;
    for (const { runId, sessionFile } of notifiedChildFiles(row.value))
      if (!read.notices.has(runId)) read.notices.set(runId, sessionFile);
    const asyncId = asyncLaunch(row.value);
    if (asyncId) read.launches.push({ asyncId, line: row.line });
    const entry = text(top?.id) ?? row.line;
    const summary =
      top?.type === "compaction" || top?.type === "branch_summary";
    const oldKey = usageKey(input.source, [keyFile, entry, null]);
    let firstRun: string | undefined;
    for (const candidate of usageCandidates(row.value)) {
      const child = attributionOf(candidate);
      if (candidate.kind === "row" && child !== undefined) {
        addTo(read.rowKeys, child, oldKey);
        if (counted.has(child)) continue;
        if (input.rows) {
          const rowSink = input.rows.get(child) ?? { facts: [], faults: [] };
          input.rows.set(child, rowSink);
          usageRow(rowSink, candidate, {
            source: input.source,
            phase: input.phase,
            keyFile: `async/${child}/rows`,
            faultFile: keyFile,
            hash: input.hash,
            line: row.line,
            occurredAt,
            entry,
            origin: { runId: child, attributed: true, oldKeys: [oldKey] },
          });
          continue;
        }
      }
      if (candidate.kind === "child" && child !== undefined)
        addTo(read.resultKeys, child, oldKey);
      if (
        candidate.kind === "child" &&
        candidate.runId !== undefined &&
        input.keyFile === undefined
      ) {
        const completion = read.completions.get(candidate.runId);
        if (!completion)
          read.completions.set(candidate.runId, {
            line: row.line,
            occurredAt,
            children: [candidate],
          });
        else if (completion.line === row.line)
          completion.children.push(candidate);
        continue;
      }
      let run: string | undefined;
      if (candidate.kind === "child" && candidate.runId !== undefined) {
        // In a recovered child file, a repeated wait returns a run again, and
        // one wait can return more runs, each with a child 0. The first run
        // keeps the key without a run ID that the ledger can hold already.
        if (!returned.has(candidate.runId))
          returned.set(candidate.runId, entry);
        if (returned.get(candidate.runId) !== entry) continue;
        firstRun ??= candidate.runId;
        if (candidate.runId !== firstRun) run = candidate.runId;
      }
      const attributed = candidate.provider !== undefined;
      usageRow(sink, candidate, {
        source: input.source,
        phase: input.phase,
        keyFile,
        faultFile: keyFile,
        hash: input.hash,
        line: row.line,
        occurredAt,
        entry,
        ...(run !== undefined ? { run } : {}),
        ...(summary && latest ? { inherited: latest } : {}),
        ...(candidate.kind === "child" && child && input.keyFile !== undefined
          ? {
              origin: {
                runId: child,
                attributed,
                oldKeys: attributed
                  ? (read.rowKeys.get(child) ?? [])
                  : [oldKey],
              },
            }
          : {}),
      });
    }
  }
  return read;
}

/** The facts and faults of one completion, keyed by its async run ID. */
export function completionRows(
  sink: Sink,
  completion: Completion,
  input: {
    source: string;
    phase: UsagePhase;
    asyncId: string;
    file: string;
    hash: string;
    /** The old keys of the usage of one child. */
    oldKeys: (runId: string, attributed: boolean) => string[];
  },
): void {
  for (const candidate of completion.children) {
    const runId = attributionOf(candidate) ?? input.asyncId;
    const attributed = candidate.provider !== undefined;
    usageRow(sink, candidate, {
      source: input.source,
      phase: input.phase,
      keyFile: `async/${input.asyncId}/completion`,
      faultFile: input.file,
      hash: input.hash,
      line: completion.line,
      occurredAt: completion.occurredAt,
      entry: undefined,
      origin: { runId, attributed, oldKeys: input.oldKeys(runId, attributed) },
    });
  }
}
