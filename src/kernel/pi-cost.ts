import fs from "node:fs/promises";
import { join } from "node:path";
import {
  amount,
  parseUsageRecord,
  type ParsedChild,
  type ParsedRecord,
} from "./pi-usage-records.ts";

export type PiUsage = {
  inputTokens: number;
  outputTokens: number;
  /** Sum of recorded prices. Undefined when any part has no recorded cost. */
  costUsd?: number;
  /** Present and true when some part is Unpriced usage. */
  unpriced?: true;
};
export type PiUsageRecord = {
  key?: string;
  model: string;
  usage: PiUsage;
};

export function totalUsage(entries: PiUsage[]): PiUsage | undefined {
  if (entries.length === 0) return undefined;
  const inputTokens = entries.reduce(
    (sum, entry) => sum + entry.inputTokens,
    0,
  );
  const outputTokens = entries.reduce(
    (sum, entry) => sum + entry.outputTokens,
    0,
  );
  if (!amount(inputTokens) || !amount(outputTokens)) return undefined;
  const cost = entries.every((entry) => entry.costUsd !== undefined)
    ? entries.reduce((sum, entry) => sum + entry.costUsd!, 0)
    : undefined;
  return {
    inputTokens,
    outputTokens,
    ...(amount(cost) ? { costUsd: cost } : {}),
    ...(entries.some((entry) => entry.unpriced) ? { unpriced: true } : {}),
  };
}

/** One non-blank line of a session file, 1-based. */
export type SessionRow =
  | { line: number; value: unknown }
  | { line: number; error: "unreadable" };

/** Parses the lines of a session file. A line that is not JSON stays a row. */
export function parseSessionRows(bytes: Buffer): SessionRow[] {
  const rows: SessionRow[] = [];
  for (const [index, text] of bytes.toString("utf8").split("\n").entries()) {
    if (!text.trim()) continue;
    const line = index + 1;
    try {
      rows.push({ line, value: JSON.parse(text) as unknown });
    } catch {
      rows.push({ line, error: "unreadable" });
    }
  }
  return rows;
}

/** Reads the rows of one session file. Throws when the file cannot be read. */
export async function readSessionRows(path: string): Promise<SessionRow[]> {
  return parseSessionRows(await fs.readFile(path));
}

export type SessionFileUsage = {
  path: string;
  /** Path relative to the session directory, with `/` separators. */
  relative: string;
  records: ParsedRecord[];
};

/**
 * Reads every JSONL file below a directory. A file or folder that cannot be
 * read or parsed goes to `unreadable` and does not hide the others.
 */
export async function readSessionFiles(
  dir: string,
): Promise<{ files: SessionFileUsage[]; unreadable: string[] }> {
  const files: SessionFileUsage[] = [];
  const unreadable: string[] = [];
  async function walk(dir: string, relative: string): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      unreadable.push(dir);
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(path, name);
      } else if (entry.name.endsWith(".jsonl")) {
        let rows: SessionRow[];
        try {
          rows = await readSessionRows(path);
        } catch {
          unreadable.push(path);
          continue;
        }
        const records: ParsedRecord[] = [];
        for (const row of rows) {
          if ("error" in row) break;
          records.push(parseUsageRecord(row.value));
        }
        if (records.length === rows.length)
          files.push({ path, relative: name, records });
        else unreadable.push(path);
      }
    }
  }
  await walk(dir, "");
  return { files, unreadable };
}

/**
 * Recorded child paths are absolute. A suffix match keeps moved or archived
 * run directories working.
 */
export function matchesFile(
  file: Pick<SessionFileUsage, "path" | "relative">,
  recorded: Iterable<string>,
): boolean {
  // Every child file has the name `session.jsonl`, so for a parent with that
  // name at the top, a path ending proves nothing.
  const suffix = file.relative !== "session.jsonl";
  for (const path of recorded)
    if (path === file.path || (suffix && path.endsWith(`/${file.relative}`)))
      return true;
  return false;
}

const TRANSCRIPT =
  /(?:^|\/)subagent-artifacts\/([^/_]+)_[^/]*_transcript\.jsonl$/u;

const runKey = (kind: "run" | "row-run" | "child-run", ...parts: unknown[]) =>
  JSON.stringify([kind, ...parts]);

/** The key of a counted session file, so that a later session, which does not
 * hold the file, does not count its child again. */
const FILE_KEY = "file:";
const fileKey = ({ path, relative }: SessionFileUsage) =>
  FILE_KEY + JSON.stringify({ path, relative });

function countedFiles(
  seen: Set<string>,
): Pick<SessionFileUsage, "path" | "relative">[] {
  return [...seen]
    .filter((key) => key.startsWith(FILE_KEY))
    .map((key) => JSON.parse(key.slice(FILE_KEY.length)));
}

const foldersOf = (relative: string) => relative.split("/").slice(0, -1);

/** What the walked files show about the subagent runs below a directory. */
function runEvidence(files: SessionFileUsage[]) {
  const transcripts = new Set<string>();
  const folders = new Set<string>();
  const entries = new Set<string>();
  const rows = new Set<string>();
  for (const file of files) {
    for (const folder of foldersOf(file.relative)) folders.add(folder);
    for (const record of file.records) {
      for (const child of record.childFiles)
        if (child.transcriptPath) transcripts.add(child.transcriptPath);
      for (const id of record.childRuns) entries.add(id);
      for (const row of record.childRows) if (row.runId) rows.add(row.runId);
    }
  }
  /** A transcript copies its child session. Without the tool result that names
   * it, the run ID in its file name shows the copy. */
  const isCopy = (file: SessionFileUsage) => {
    if (matchesFile(file, transcripts)) return true;
    const id = TRANSCRIPT.exec(file.relative)?.[1];
    return (
      id !== undefined && (entries.has(id) || rows.has(id) || folders.has(id))
    );
  };
  const copies = new Set(files.filter(isCopy));
  /** An entry holds the total usage of its child so far, so of the entries
   * that repeated waits return, the last one counts. */
  const last = new Map<string, ParsedChild>();
  for (const file of files)
    if (!copies.has(file))
      for (const record of file.records)
        for (const child of record.children)
          if (child.run)
            last.set(runKey("run", child.run.id, child.run.index), child);
  return { folders, entries, copies, last };
}

/**
 * Reads the usage records below a session directory and counts each subagent
 * child once: its session file, else its last child entry, else its child
 * usage rows. `seen` holds the keys already counted by the caller, for example
 * in an earlier session of the same run. This function adds the key of each
 * record it counts or skips, the run keys of each child, and the key of each
 * session file it counts.
 *
 * Returns `[]` when usage records exist but all are already counted, and
 * `undefined` on a read or parse failure or when no usage record exists.
 */
export async function readSessionUsage(
  sessionDir: string,
  seen: Set<string> = new Set(),
): Promise<PiUsageRecord[] | undefined> {
  const { files, unreadable } = await readSessionFiles(sessionDir);
  if (unreadable.length) return undefined;
  const { folders, entries, copies, last } = runEvidence(files);
  // Run keys compare with earlier calls only: the children of one session can
  // share a run ID.
  const earlier = new Set(seen);
  // A child record whose session file is walked, here or in an earlier call,
  // counts through that file.
  const before = countedFiles(seen);
  for (const { relative } of before)
    for (const folder of foldersOf(relative)) folders.add(folder);
  const walked = [...files, ...before];
  const covered = (sessionFile: string | undefined) =>
    sessionFile !== undefined &&
    walked.some((file) => matchesFile(file, [sessionFile]));
  const records: PiUsageRecord[] = [];
  let found = false;
  const count = (record: PiUsageRecord, skip: boolean) => {
    if (record.key && seen.has(record.key)) return;
    if (record.key) seen.add(record.key);
    if (!skip) records.push(record);
  };
  const countChild = (child: ParsedChild, skipFile: boolean) => {
    const { record, run, attribution } = child;
    if (skipFile) return count(record, true);
    if (run) {
      const key = runKey("run", run.id, run.index);
      if (earlier.has(key) || last.get(key) !== child) return;
      seen.add(key);
    }
    if (attribution?.known && earlier.has(runKey("row-run", attribution.id)))
      return;
    if (attribution) seen.add(runKey("child-run", attribution.id));
    count(record, covered(child.files.sessionFile));
  };
  const countRow = (
    { record, runId }: ParsedRecord["childRows"][number],
    skipFile: boolean,
  ) => {
    if (skipFile || runId === undefined) return count(record, skipFile);
    if (
      entries.has(runId) ||
      earlier.has(runKey("row-run", runId)) ||
      earlier.has(runKey("child-run", runId))
    )
      return;
    // Also for a row that its child session covers: a later session can hold
    // the tool result of the run.
    seen.add(runKey("row-run", runId));
    count(record, folders.has(runId));
  };
  for (const file of files) {
    const skipFile = copies.has(file);
    if (!skipFile && file.records.some((record) => record.own.length > 0))
      seen.add(fileKey(file));
    for (const parsed of file.records) {
      if (
        parsed.own.length + parsed.children.length + parsed.childRows.length >
        0
      )
        found = true;
      for (const record of parsed.own) count(record, skipFile);
      for (const child of parsed.children) countChild(child, skipFile);
      for (const row of parsed.childRows) countRow(row, skipFile);
    }
  }
  return found ? records : undefined;
}

export async function sumSessionUsage(
  sessionDir: string,
): Promise<PiUsage | undefined> {
  return totalUsage(
    (await readSessionUsage(sessionDir))?.map((r) => r.usage) ?? [],
  );
}

/**
 * The cost text of usage, or undefined when some cost was not recorded.
 * Unavailable wins over Unpriced; a sum that leaves out Unpriced usage is partial.
 */
export function costText(
  usage: PiUsage,
  fractionDigits: number,
): string | undefined {
  if (usage.costUsd === undefined) return undefined;
  if (usage.unpriced && usage.costUsd === 0) return "Unpriced";
  const dollars = `$${usage.costUsd.toFixed(fractionDigits)}`;
  return usage.unpriced ? `${dollars} (partial)` : dollars;
}

export function costLine(usage: PiUsage | undefined): string {
  if (!usage) return "Cost: unavailable";
  const tokens = `Cost: ${usage.inputTokens.toLocaleString("en-US")} in / ${usage.outputTokens.toLocaleString("en-US")} out tokens`;
  const cost = costText(usage, 2);
  return cost === undefined ? tokens : `${tokens}, ${cost}`;
}
