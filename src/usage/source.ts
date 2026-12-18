import fs from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { object } from "../kernel/pi-usage-records.ts";
import { readRegularFile } from "../kernel/read-regular-file.ts";

/** A directory whose Pi sessions make usage: one Run attempt, triage, ranking, or Retro. */
export type UsageSource = {
  kind: "run-attempt" | "triage" | "selection" | "retro";
  /** Absolute. */
  dir: string;
  /** Relative to `paths.runsDir`, with `/` separators. */
  key: string;
  issue?: number;
  runAttemptId?: string;
};

/** The producer file of a triage, Issue ranking, or Retro source. */
export type SourceFile = {
  issue?: number;
  pid?: number;
  host?: string;
  endedAt?: string;
};

export type FinishedInput = {
  now: Date;
  host: string;
  probeIssueLock: (path: string) => Promise<boolean>;
  isProcessAlive: (pid: number) => boolean;
};

/** Every source directory name comes from `newRunId`. */
const SOURCE_ID = /^\d{8}-\d{6}-[0-9a-f]{4}$/u;
const ISSUE_DIR = /^issue-(\d+)$/u;
const QUIET_MS = 60 * 60 * 1000;

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

export async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(
      (await readRegularFile(path)).toString("utf8"),
    ) as unknown;
  } catch {
    return undefined;
  }
}

export async function readSourceFile(dir: string): Promise<SourceFile> {
  return parseSourceFile(await readJsonFile(join(dir, "source.json")));
}

export function parseSourceFile(json: unknown): SourceFile {
  const value = object(json);
  if (!value) return {};
  const issue = positive(value.issue);
  const pid = positive(value.pid);
  return {
    ...(issue !== undefined ? { issue } : {}),
    ...(pid !== undefined ? { pid } : {}),
    ...(typeof value.host === "string" ? { host: value.host } : {}),
    ...(typeof value.endedAt === "string" ? { endedAt: value.endedAt } : {}),
  };
}

/** The usage source at `dir`, or undefined when `dir` is not one. */
export async function sourceAt(
  runsDir: string,
  dir: string,
): Promise<UsageSource | undefined> {
  const root = resolve(runsDir);
  const absolute = resolve(dir);
  const parts = relative(root, absolute).split(sep);
  const id = parts.at(-1) ?? "";
  if (!SOURCE_ID.test(id)) return undefined;
  const key = parts.join("/");
  if (
    parts.length === 2 &&
    (parts[0] === "triage" || parts[0] === "selection")
  ) {
    const issue = (await readSourceFile(absolute)).issue;
    return {
      kind: parts[0],
      dir: absolute,
      key,
      ...(issue !== undefined ? { issue } : {}),
    };
  }
  const issueMatch = ISSUE_DIR.exec(parts[0] ?? "");
  const issue = issueMatch ? positive(Number(issueMatch[1])) : undefined;
  if (issue === undefined) return undefined;
  if (parts.length === 2)
    return { kind: "run-attempt", dir: absolute, key, issue, runAttemptId: id };
  if (parts.length === 3 && parts[1] === "retros")
    return { kind: "retro", dir: absolute, key, issue };
  return undefined;
}

async function directories(
  dir: string,
  report: (dir: string, error: unknown) => void,
): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    // Only a missing folder is empty; any other failure is reported.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") report(dir, error);
    return [];
  }
}

/**
 * Every usage source below `runsDir`, in key order. A folder that cannot be
 * listed goes to `report`, and the readable folders are still listed.
 */
export async function listSources(
  runsDir: string,
  report: (dir: string, error: unknown) => void = () => {},
): Promise<UsageSource[]> {
  const root = resolve(runsDir);
  const dirs: string[] = [];
  for (const top of await directories(root, report)) {
    if (top === "triage" || top === "selection") {
      for (const id of await directories(join(root, top), report))
        dirs.push(join(root, top, id));
    } else if (ISSUE_DIR.test(top)) {
      for (const id of await directories(join(root, top), report))
        dirs.push(join(root, top, id));
      for (const id of await directories(join(root, top, "retros"), report))
        dirs.push(join(root, top, "retros", id));
    }
  }
  const sources: UsageSource[] = [];
  for (const dir of dirs) {
    const source = await sourceAt(root, dir);
    if (source) sources.push(source);
  }
  return sources.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** The marker that the recorder writes; it is no change of the producer. */
export const MARKER = "usage-recorded.json";

/** The latest modification time of any file in `dir`, apart from markers. */
async function lastChange(dir: string): Promise<number> {
  let latest = 0;
  async function walk(path: string): Promise<void> {
    let stat;
    try {
      stat = await fs.stat(path);
    } catch {
      return;
    }
    if (!stat.isDirectory()) {
      if (!basename(path).startsWith(MARKER))
        latest = Math.max(latest, stat.mtimeMs);
      return;
    }
    let names: string[];
    try {
      names = await fs.readdir(path);
    } catch {
      return;
    }
    for (const name of names) await walk(join(path, name));
  }
  await walk(dir);
  return latest;
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
}

/** The issue lock that `runOneIssue` holds for an attempt and its Retros. */
function issueLockPath(source: UsageSource): string {
  return source.kind === "retro"
    ? join(source.dir, "..", "..", "lock")
    : join(source.dir, "..", "lock");
}

async function lockHeld(
  source: UsageSource,
  input: FinishedInput,
): Promise<boolean> {
  try {
    return await input.probeIssueLock(issueLockPath(source));
  } catch {
    // A lock that cannot be probed counts as held; a later catch-up tries again.
    return true;
  }
}

/**
 * Whether the producer of a source is done writing. The quiet hour guards
 * against a detached Pi process that still writes after Patchmill died.
 */
export async function isFinished(
  source: UsageSource,
  input: FinishedInput,
): Promise<boolean> {
  const quiet = async () =>
    input.now.getTime() - (await lastChange(source.dir)) >= QUIET_MS;
  if (source.kind === "run-attempt") {
    if (await exists(join(source.dir, "result.json"))) return true;
    return !(await lockHeld(source, input)) && (await quiet());
  }
  const file = await readSourceFile(source.dir);
  if (source.kind === "retro") {
    if (await lockHeld(source, input)) return false;
    return file.endedAt !== undefined || (await quiet());
  }
  if (file.endedAt !== undefined) return true;
  if (!(await quiet())) return false;
  return !(
    file.pid !== undefined &&
    file.host === input.host &&
    input.isProcessAlive(file.pid)
  );
}
