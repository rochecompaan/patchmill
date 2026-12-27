import fs from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { notifiedChildFiles, object } from "../kernel/pi-usage-records.ts";
import { parseSessionRows } from "../kernel/pi-cost.ts";
import type { UsagePhase } from "../ledger/types.ts";
import {
  consoleDir,
  consoleFiles,
  defaultStat,
  folderFiles,
  SOURCE_FILES,
  sessionFolders,
  sortInventory,
  stamp,
  type FileStamp,
  type StatFn,
} from "./inventory.ts";
import {
  addFault,
  attributionOf,
  completionRows,
  readFileRows,
  sha256,
  type Completion,
  type FileRead,
  type Sink,
  type UsageFact,
  type UsageFault,
} from "./session-file.ts";
import { readRegularFile } from "../kernel/read-regular-file.ts";
import {
  parseSourceFile,
  readJsonFile,
  type SourceFile,
  type UsageSource,
} from "./source.ts";

export type { UsageFact, UsageFault } from "./session-file.ts";
export type { FileStamp } from "./inventory.ts";

export type SkipReason =
  | "no-phase"
  | "planning-record-missing"
  | "async-usage-not-found"
  | "held-form-missing";

export type Skip = {
  /** `sessions/<n>` or `async/<asyncId>`. */
  entry: string;
  why: SkipReason;
};

/** The facts and faults of one form of an async launch. */
export type AsyncForm = Sink;

export type AsyncForms = {
  asyncId: string;
  completion?: AsyncForm;
  file?: AsyncForm;
  /** The child usage rows of the run, when no completion form has the child. */
  rows?: AsyncForm;
};

export type UsageEvidence = {
  facts: UsageFact[];
  faults: UsageFault[];
  skipped: Skip[];
  inventory: FileStamp[];
  /** The producer is known to have stopped. */
  stopped: boolean;
  /** A file changed during the read. */
  unstable: boolean;
  /** The one read of `source.json`; empty when it is missing. */
  producer: SourceFile;
  /** The recorder chooses one form for each launch. */
  asyncForms: AsyncForms[];
};

export type EvidenceOptions = { stat?: StatFn };

const PLANNING_RECORD = "console-planning.jsonl";

type History = { phases: Map<number, UsagePhase>; interactive: boolean };

function attemptPhase(value: unknown): UsagePhase | undefined {
  return value === "planning" || value === "implementation" ? value : undefined;
}

async function readHistory(dir: string): Promise<History> {
  const history: History = { phases: new Map(), interactive: false };
  let text: string;
  try {
    text = (await readRegularFile(join(dir, "history.jsonl"))).toString("utf8");
  } catch {
    return history;
  }
  for (const row of parseSessionRows(Buffer.from(text))) {
    if (!("value" in row)) continue;
    const record = object(row.value);
    if (
      record?.kind === "snapshot" &&
      object(record.progress)?.interactive === true
    )
      history.interactive = true;
    const phase = attemptPhase(record?.phase);
    if (
      record?.kind === "session" &&
      typeof record.number === "number" &&
      phase
    )
      history.phases.set(record.number, phase);
  }
  return history;
}

async function resultPhases(dir: string): Promise<Map<number, UsagePhase>> {
  const phases = new Map<number, UsagePhase>();
  const sessions = object(
    await readJsonFile(join(dir, "result.json")),
  )?.sessions;
  if (Array.isArray(sessions))
    for (const [index, session] of sessions.entries()) {
      const phase = attemptPhase(object(session)?.phase);
      if (phase) phases.set(index + 1, phase);
    }
  return phases;
}

const FIXED_PHASE: Record<
  Exclude<UsageSource["kind"], "run-attempt">,
  UsagePhase
> = {
  triage: "triage",
  selection: "selection",
  retro: "retro",
};

async function isStopped(
  source: UsageSource,
  producer: SourceFile,
): Promise<boolean> {
  try {
    await fs.access(join(source.dir, "result.json"));
    return true;
  } catch {
    /* Not ended by a result. */
  }
  if (producer.endedAt !== undefined) return true;
  const status = object(
    await readJsonFile(join(source.dir, "retro.json")),
  )?.status;
  return typeof status === "string" && status !== "started";
}

type Launch = {
  asyncId: string;
  file: string;
  line: number;
  phase: UsagePhase;
};
type ReadFile = FileRead & { file: string; hash: string; phase: UsagePhase };

class EvidenceReader {
  readonly source: UsageSource;
  readonly stat: StatFn;
  readonly sink: Sink = { facts: [], faults: [] };
  readonly skipped: Skip[] = [];
  readonly inventory = new Map<string, FileStamp>();
  readonly asyncForms: AsyncForms[] = [];
  /** The child run IDs that a completion form counts. */
  readonly completed = new Set<string>();
  unstable = false;

  constructor(source: UsageSource, stat: StatFn) {
    this.source = source;
    this.stat = stat;
  }

  /** Reads a file once, with a stat before and after. */
  async readStable(path: string): Promise<{ bytes: Buffer; hash: string }> {
    const before = await this.stat(path);
    const bytes = await readRegularFile(path);
    const after = await this.stat(path);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      this.unstable = true;
    this.inventory.set(path, {
      path,
      size: before.size,
      mtimeMs: before.mtimeMs,
    });
    return { bytes, hash: sha256(bytes) };
  }

  async addStamp(path: string): Promise<FileStamp> {
    const entry = await stamp(path, this.stat);
    this.inventory.set(path, entry);
    return entry;
  }

  unreadable(file: string): void {
    addFault(this.sink, {
      source: this.source.key,
      reason: "unreadable",
      file,
      hash: "-",
    });
  }
}

/** The child files that the issue's Console notices name, and the files read. */
async function consoleNotices(reader: EvidenceReader): Promise<{
  notices: Map<string, string>;
  stamps: FileStamp[];
  /** A Console log or the folder could not be read. */
  failed: boolean;
}> {
  const notices = new Map<string, string>();
  const dir = consoleDir(reader.source);
  // Stamps taken before each read, so a later append changes the inventory.
  const stamps: FileStamp[] = [await stamp(dir, reader.stat)];
  let failed = false;
  let paths: string[] = [];
  try {
    paths = await consoleFiles(reader.source);
  } catch {
    failed = true;
  }
  for (const path of paths) {
    const before = await stamp(path, reader.stat);
    stamps.push(before);
    let bytes: Buffer;
    try {
      bytes = await readRegularFile(path);
    } catch {
      failed = true;
      continue;
    }
    if (
      JSON.stringify(await stamp(path, reader.stat)) !== JSON.stringify(before)
    )
      reader.unstable = true;
    // Console usage never counts; only its notices do.
    for (const row of parseSessionRows(bytes))
      if ("value" in row)
        for (const { runId, sessionFile } of notifiedChildFiles(row.value))
          if (!notices.has(runId)) notices.set(runId, sessionFile);
  }
  if (
    JSON.stringify(await stamp(dir, reader.stat)) !== JSON.stringify(stamps[0])
  )
    reader.unstable = true;
  return { notices, stamps, failed };
}

/** The completion form of one background run. */
function completionForm(
  reader: EvidenceReader,
  files: ReadFile[],
  asyncId: string,
  completion: Completion,
  from: { file: string; hash: string; phase: UsagePhase },
): AsyncForm {
  const form: AsyncForm = { facts: [], faults: [] };
  completionRows(form, completion, {
    source: reader.source.key,
    phase: from.phase,
    asyncId,
    file: from.file,
    hash: from.hash,
    oldKeys: (runId, attributed) =>
      files.flatMap(
        (read) =>
          (attributed ? read.rowKeys : read.resultKeys).get(runId) ?? [],
      ),
  });
  for (const child of completion.children) {
    const id = attributionOf(child);
    if (id) reader.completed.add(id);
  }
  return form;
}

/** Joins the child usage rows of all session files, by the run they name. */
function joinRows(files: ReadFile[]): Map<string, AsyncForm> {
  const joined = new Map<string, AsyncForm>();
  for (const read of files)
    for (const [id, sink] of read.rows) {
      const form = joined.get(id) ?? { facts: [], faults: [] };
      joined.set(id, form);
      for (const fact of sink.facts)
        // Two session files can hold the same row.
        if (
          !form.facts.some(
            (known) =>
              known.idempotencyKey === fact.idempotencyKey &&
              JSON.stringify(known.payload) === JSON.stringify(fact.payload),
          )
        )
          form.facts.push(fact);
      form.faults.push(...sink.faults);
    }
  return joined;
}

/** Finds the completion form and the file form of each async launch. */
async function resolveLaunches(
  reader: EvidenceReader,
  files: ReadFile[],
  launches: Launch[],
  rows: Map<string, AsyncForm>,
): Promise<void> {
  const key = reader.source.key;
  let console: Awaited<ReturnType<typeof consoleNotices>> | undefined;
  for (const launch of launches) {
    const read = files.find((file) => file.file === launch.file)!;
    const forms: AsyncForms = { asyncId: launch.asyncId };
    // Another session of the source can wait for the run.
    const waiter = [read, ...files].find((file) =>
      file.completions.has(launch.asyncId),
    );
    if (waiter)
      forms.completion = completionForm(
        reader,
        files,
        launch.asyncId,
        waiter.completions.get(launch.asyncId)!,
        { file: waiter.file, hash: waiter.hash, phase: launch.phase },
      );
    let named = read.notices.get(launch.asyncId);
    let searchedConsole = false;
    if (
      named === undefined &&
      reader.source.kind === "run-attempt" &&
      basename(launch.file) === PLANNING_RECORD
    ) {
      console ??= await consoleNotices(reader);
      named = console.notices.get(launch.asyncId);
      searchedConsole = true;
    }
    if (named !== undefined) {
      const path = resolve(reader.source.dir, named);
      const keyFile = `async/${launch.asyncId}/file`;
      if (!("missing" in (await reader.addStamp(path)))) {
        forms.file = { facts: [], faults: [] };
        try {
          const child = await reader.readStable(path);
          readFileRows(forms.file, child.bytes, {
            source: key,
            phase: launch.phase,
            file: keyFile,
            keyFile,
            hash: child.hash,
          });
        } catch {
          addFault(forms.file, {
            source: key,
            reason: "unreadable",
            file: keyFile,
            hash: "-",
          });
        }
      }
    }
    // The Console folder and its logs are inputs whenever they were searched,
    // so a first log, a new notice, or a repaired log changes the inventory.
    if (searchedConsole && console)
      for (const entry of console.stamps)
        reader.inventory.set(entry.path, entry);
    if (rows.has(launch.asyncId)) {
      // The child usage rows show the usage of the run.
    } else if (!forms.file && searchedConsole && console?.failed)
      // A notice can be in the log that failed; read the source again later.
      reader.unreadable(`async/${launch.asyncId}/file`);
    else if (!forms.completion && !forms.file)
      reader.skipped.push({
        entry: `async/${launch.asyncId}`,
        why: "async-usage-not-found",
      });
    reader.asyncForms.push(forms);
  }
}

/**
 * Turns one source directory into usage facts, Usage-data faults, and skips.
 * It reads files and writes nothing. The result depends only on the directory
 * content and the child files it names.
 */
export async function readUsageEvidence(
  source: UsageSource,
  options: EvidenceOptions = {},
): Promise<UsageEvidence> {
  const reader = new EvidenceReader(source, options.stat ?? defaultStat);
  for (const name of SOURCE_FILES) {
    const path = join(source.dir, name);
    if ("missing" in (await stamp(path, reader.stat))) continue;
    await reader.addStamp(path);
  }
  // One read of the producer file gives the attribution and the end.
  const producerPath = join(source.dir, "source.json");
  const producerStamp = await stamp(producerPath, reader.stat);
  let producer: SourceFile = {};
  // Only a missing producer file attributes nothing. An unreadable or broken
  // one is a fault, and triage or ranking usage waits for its issue.
  let producerBroken = false;
  if (!("missing" in producerStamp))
    try {
      const read = await reader.readStable(producerPath);
      producer = parseSourceFile(JSON.parse(read.bytes.toString("utf8")));
    } catch {
      producerBroken = true;
      reader.unreadable("source.json");
    }
  const history =
    source.kind === "run-attempt" ? await readHistory(source.dir) : undefined;
  const fromResult =
    source.kind === "run-attempt" ? await resultPhases(source.dir) : undefined;
  let folders: Awaited<ReturnType<typeof sessionFolders>> = [];
  try {
    folders = await sessionFolders(source);
  } catch {
    reader.unreadable("sessions");
  }
  const files: ReadFile[] = [];
  const launches: Launch[] = [];
  for (const folder of folders) {
    let names: string[];
    try {
      names = await folderFiles(folder.dir);
    } catch {
      reader.unreadable(folder.entry);
      continue;
    }
    for (const name of names) await reader.addStamp(join(folder.dir, name));
    const sessionFiles = names.filter((name) => name.endsWith(".jsonl"));
    let phase: UsagePhase | undefined;
    if (source.kind === "run-attempt") {
      const number = Number(basename(folder.dir));
      phase = history?.phases.get(number) ?? fromResult?.get(number);
      if (phase === undefined) {
        if (sessionFiles.length > 0)
          reader.skipped.push({ entry: folder.entry, why: "no-phase" });
        continue;
      }
      if (
        phase === "planning" &&
        history?.interactive &&
        !sessionFiles.includes(PLANNING_RECORD)
      ) {
        reader.skipped.push({
          entry: folder.entry,
          why: "planning-record-missing",
        });
        continue;
      }
    } else phase = FIXED_PHASE[source.kind];
    for (const name of sessionFiles) {
      const file = `${folder.entry}/${name}`;
      let read: { bytes: Buffer; hash: string };
      try {
        read = await reader.readStable(join(folder.dir, name));
      } catch {
        reader.unreadable(file);
        continue;
      }
      const rows = readFileRows(reader.sink, read.bytes, {
        source: source.key,
        phase,
        file,
        hash: read.hash,
      });
      files.push({ ...rows, file, hash: read.hash, phase });
      for (const launch of rows.launches)
        if (!launches.some((known) => known.asyncId === launch.asyncId))
          launches.push({ ...launch, file, phase });
    }
  }
  const rows = joinRows(files);
  await resolveLaunches(reader, files, launches, rows);
  // A completion without a launch row is a completion form too, once per run
  // ID, so that the recorder keeps the form that the ledger holds.
  for (const read of files)
    for (const [runId, completion] of read.completions) {
      if (reader.asyncForms.some((forms) => forms.asyncId === runId)) continue;
      reader.asyncForms.push({
        asyncId: runId,
        completion: completionForm(reader, files, runId, completion, read),
      });
    }
  for (const [runId, form] of rows) {
    if (reader.completed.has(runId)) continue;
    const forms = reader.asyncForms.find((known) => known.asyncId === runId);
    if (forms) forms.rows = form;
    else reader.asyncForms.push({ asyncId: runId, rows: form });
  }
  // A producer file that appeared, changed, or went away during the read.
  if (
    JSON.stringify(await stamp(producerPath, reader.stat)) !==
    JSON.stringify(producerStamp)
  )
    reader.unstable = true;
  const attributed = source.kind === "triage" || source.kind === "selection";
  return {
    facts: producerBroken && attributed ? [] : reader.sink.facts,
    faults: reader.sink.faults,
    skipped: reader.skipped,
    inventory: sortInventory(reader.inventory.values()),
    producer,
    stopped: await isStopped(source, producer),
    unstable: reader.unstable,
    asyncForms: reader.asyncForms,
  };
}
