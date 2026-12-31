import { promises as fs } from "node:fs";
import { join } from "node:path";
import { newRunId } from "./names.ts";

/** An Issue run end: a merged implementation pull request or a Needs Info stop. */
export type RetroEnd =
  | { kind: "merged"; pullRequest: number }
  | { kind: "needs-info"; runId: string };
export type RetroClaimMode = "findings-only" | "file-issues";
export type RetroStatus = "started" | "done" | "failed" | "skipped";

export type RetroScope = {
  retroId: string;
  /** `<issueDir>/retros/<retroId>` */
  dir: string;
  /** `<dir>/findings.md` */
  findings: string;
  end: RetroEnd;
  mode: RetroClaimMode;
  /** Run attempt folders that no earlier Retro covers, oldest first. */
  runIds: string[];
  /** startedAt of the oldest covered Run attempt. */
  since: string;
};

type RetroRecord = {
  version: 1;
  end: string;
  runIds: string[];
  since: string;
  mode: RetroClaimMode;
  status: RetroStatus;
  summary: string;
  startedAt: string;
  finishedAt?: string;
};

export const RETROS_DIR = "retros";
const RECORD = "retro.json";

export function retroEndKey(end: RetroEnd): string {
  return end.kind === "merged"
    ? `merged-${end.pullRequest}`
    : `needs-info-${end.runId}`;
}

async function readRecords(retrosDir: string): Promise<Partial<RetroRecord>[]> {
  let names: string[];
  try {
    names = await fs.readdir(retrosDir);
  } catch {
    return [];
  }
  const records: Partial<RetroRecord>[] = [];
  for (const name of names) {
    try {
      const value: unknown = JSON.parse(
        await fs.readFile(join(retrosDir, name, RECORD), "utf8"),
      );
      if (value && typeof value === "object")
        records.push(value as Partial<RetroRecord>);
    } catch {
      // An unreadable record covers nothing and has no end key.
    }
  }
  return records;
}

async function runAttempts(
  issueDir: string,
): Promise<{ runId: string; startedAt: string }[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(issueDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const runs: { runId: string; startedAt: string }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === RETROS_DIR) continue;
    const resultPath = join(issueDir, entry.name, "result.json");
    let text: string;
    try {
      text = await fs.readFile(resultPath, "utf8");
    } catch {
      continue;
    }
    let startedAt: string | undefined;
    try {
      const value = JSON.parse(text) as { startedAt?: unknown };
      if (typeof value.startedAt === "string") startedAt = value.startedAt;
    } catch {
      // Fall back to the time of the result file.
    }
    startedAt ??= (await fs.stat(resultPath)).mtime.toISOString();
    runs.push({ runId: entry.name, startedAt });
  }
  return runs.sort(
    (a, b) =>
      a.startedAt.localeCompare(b.startedAt) || a.runId.localeCompare(b.runId),
  );
}

/**
 * Claims the Retro of one Issue run end. Undefined when the end already had a
 * Retro or when no Run attempt is uncovered. The caller holds the issue lock.
 */
export async function claimRetro(input: {
  issueDir: string;
  end: RetroEnd;
  mode: RetroClaimMode;
  now: () => Date;
}): Promise<RetroScope | undefined> {
  const retrosDir = join(input.issueDir, RETROS_DIR);
  const key = retroEndKey(input.end);
  const records = await readRecords(retrosDir);
  if (records.some((record) => record.end === key)) return undefined;
  const covered = new Set(
    records.flatMap((record) =>
      Array.isArray(record.runIds)
        ? record.runIds.filter((id) => typeof id === "string")
        : [],
    ),
  );
  const runs = (await runAttempts(input.issueDir)).filter(
    (run) => !covered.has(run.runId),
  );
  if (!runs.length) return undefined;
  const now = input.now();
  const retroId = newRunId(now);
  const dir = join(retrosDir, retroId);
  await fs.mkdir(retrosDir, { recursive: true });
  await fs.mkdir(dir);
  const scope: RetroScope = {
    retroId,
    dir,
    findings: join(dir, "findings.md"),
    end: input.end,
    mode: input.mode,
    runIds: runs.map((run) => run.runId),
    since: runs[0]!.startedAt,
  };
  const record: RetroRecord = {
    version: 1,
    end: key,
    runIds: scope.runIds,
    since: scope.since,
    mode: scope.mode,
    status: "started",
    summary: "",
    startedAt: now.toISOString(),
  };
  await fs.writeFile(
    join(dir, RECORD),
    `${JSON.stringify(record, null, 2)}\n`,
    { flag: "wx" },
  );
  return scope;
}

/** Records the final status of a claimed Retro. */
export async function finishRetro(
  scope: RetroScope,
  status: Exclude<RetroStatus, "started">,
  summary: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const path = join(scope.dir, RECORD);
  const record = JSON.parse(await fs.readFile(path, "utf8")) as RetroRecord;
  await fs.writeFile(
    path,
    `${JSON.stringify(
      { ...record, status, summary, finishedAt: now().toISOString() },
      null,
      2,
    )}\n`,
  );
}

/** The scope of a claimed Retro, read back from its Retro record. */
export type ClaimedRetro = Pick<RetroScope, "retroId" | "runIds" | "since"> & {
  /** The end key, for example `merged-41` or `needs-info-<runId>`. */
  end: string;
};

// A plain folder name below the issue folder: no path parts, no control
// characters, and none of the folders that are not Run attempts.
function plainName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !/[/\\\u0000-\u001f\u007f]/u.test(value) &&
    ![".", "..", RETROS_DIR, "console", "workflow"].includes(value)
  );
}

function validEnd(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const merged = /^merged-([1-9]\d*)$/.exec(value);
  if (merged) return Number.isSafeInteger(Number(merged[1]));
  return (
    value.startsWith("needs-info-") &&
    plainName(value.slice("needs-info-".length))
  );
}

/**
 * Whether each run ID names a real folder of the issue, or nothing. A link
 * would let the source collector read files outside the issue folder.
 */
async function realFolders(
  issueDir: string,
  runIds: readonly string[],
): Promise<boolean> {
  for (const runId of runIds) {
    try {
      if (!(await fs.lstat(join(issueDir, runId))).isDirectory()) return false;
    } catch (error) {
      // A removed run folder stays covered; the collector finds no files.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return true;
}

const timestamp = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

/**
 * The newest claimed Retro of an issue, by claim time. Undefined when no Retro
 * has been claimed. Rejects when any Retro record is damaged, because a
 * damaged record can be the newest one. Reads only.
 */
export async function newestClaimedRetro(
  issueDir: string,
): Promise<ClaimedRetro | undefined> {
  const retrosDir = join(issueDir, RETROS_DIR);
  let entries: import("node:fs").Dirent[];
  try {
    // A linked Retro folder could hold the claims of another issue.
    if (!(await fs.lstat(retrosDir)).isDirectory())
      throw new Error(`Damaged Retro record: ${retrosDir}`);
    entries = await fs.readdir(retrosDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let newest: (ClaimedRetro & { startedAt: number }) | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(retrosDir, entry.name, RECORD);
    let value: Partial<Record<keyof RetroRecord, unknown>> | undefined;
    try {
      // A linked record is damaged: it may be the record of another issue.
      if (!(await fs.lstat(path)).isFile()) throw new Error("not a file");
      const parsed: unknown = JSON.parse(await fs.readFile(path, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        value = parsed;
    } catch {
      // Damaged below.
    }
    if (
      !value ||
      !timestamp(value.startedAt) ||
      !timestamp(value.since) ||
      !Array.isArray(value.runIds) ||
      !value.runIds.length ||
      !value.runIds.every(plainName) ||
      !validEnd(value.end) ||
      !(await realFolders(issueDir, value.runIds))
    )
      throw new Error(`Damaged Retro record: ${path}`);
    const startedAt = Date.parse(value.startedAt);
    if (
      !newest ||
      startedAt > newest.startedAt ||
      (startedAt === newest.startedAt && entry.name > newest.retroId)
    )
      newest = {
        retroId: entry.name,
        end: value.end,
        runIds: [...(value.runIds as string[])],
        since: value.since,
        startedAt,
      };
  }
  if (!newest) return undefined;
  const { retroId, end, runIds, since } = newest;
  return { retroId, end, runIds, since };
}
