import type { Host, Issue } from "../host/types.ts";
import { errorMessage } from "../kernel/errors.ts";
import { SYNC_OVERLAP_MS } from "../state/sync.ts";
import type { ControlPlaneLog } from "./log.ts";
import type {
  ControlPlaneStore,
  DependencyRead,
  StoredIssue,
} from "./store.ts";

/** A required repository download failed. */
export class DownloadError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DownloadError";
  }
}

export type PollResult =
  | { kind: "ok"; full: boolean; changed: number[] }
  | { kind: "failed"; error: string };
/** One issue and its dependency links, downloaded but not stored. */
export type FetchedIssue = { issue: Issue; dependencies?: DependencyRead };
export type IssueDownload = {
  poll(): Promise<PollResult>;
  syncIssue(n: number): Promise<StoredIssue>;
  /** Downloads one issue and its links, and stores nothing. */
  fetchIssue(n: number): Promise<FetchedIssue>;
};
export type DownloadHost = Pick<
  Host,
  | "listIssuesSince"
  | "listCommentsSince"
  | "listOpenPullRequests"
  | "viewIssue"
  | "listIssueDependencies"
>;

/**
 * Downloads the Issue copy into the store. Only one download runs at a time;
 * a second call waits for the first.
 */
export function createIssueDownload(input: {
  host: DownloadHost;
  store: ControlPlaneStore;
  now: () => Date;
  log: ControlPlaneLog;
}): IssueDownload {
  const { host, store, now, log } = input;
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  async function readDependencies(n: number): Promise<DependencyRead> {
    try {
      return await host.listIssueDependencies(n);
    } catch (error) {
      log({
        level: "warn",
        op: "poll",
        issue: n,
        result: "unreadable",
        code: "download-failed",
        error: errorMessage(error),
      });
      return "unreadable";
    }
  }

  async function poll(): Promise<PollResult> {
    const cursor = store.cursor();
    const full = !cursor || store.damaged().length > 0;
    const since = full
      ? undefined
      : new Date(Date.parse(cursor.syncedUpTo) - SYNC_OVERLAP_MS).toISOString();
    const startedAt = now().toISOString();
    let issues, comments, pullRequests;
    try {
      // One request at a time, as local state mode downloads.
      issues = await host.listIssuesSince(since);
      comments = await host.listCommentsSince(since);
      pullRequests = await host.listOpenPullRequests();
    } catch (error) {
      const message = errorMessage(error);
      log({
        level: "warn",
        op: "poll",
        result: "failed",
        code: "download-failed",
        error: message,
      });
      return { kind: "failed", error: message };
    }
    try {
      const wasDue = store.triageDue();
      const { changed, removed } = store.applyDownload({
        full,
        startedAt,
        issues,
        comments,
        pullRequests,
      });
      if (!wasDue && store.triageDue())
        log({
          level: "info",
          op: "due",
          result: "set",
          changed: changed.length,
        });
      for (const n of removed)
        log({ level: "warn", op: "poll", issue: n, result: "removed-damaged" });
      const reads = new Map<number, DependencyRead>();
      for (const issue of store.issues({ state: "open" }))
        if (issue.status === "ready")
          reads.set(issue.number, await readDependencies(issue.number));
      store.storeDependencies(reads);
      log({
        level: "info",
        op: "poll",
        result: "ok",
        full,
        changed: changed.length,
      });
      return { kind: "ok", full, changed };
    } catch (error) {
      const message = errorMessage(error);
      log({
        level: "error",
        op: "poll",
        result: "failed",
        code: "unavailable",
        error: message,
      });
      return { kind: "failed", error: message };
    }
  }

  async function fetchIssue(n: number): Promise<FetchedIssue> {
    let issue;
    try {
      issue = await host.viewIssue(n);
    } catch (error) {
      log({
        level: "warn",
        op: "sync",
        issue: n,
        result: "failed",
        code: "download-failed",
        error: errorMessage(error),
      });
      throw new DownloadError(
        `Cannot download issue #${n}: ${errorMessage(error)}`,
        { cause: error },
      );
    }
    if (issue.number !== n) {
      log({
        level: "warn",
        op: "sync",
        issue: n,
        result: "failed",
        code: "download-failed",
        error: `the host answered with issue #${issue.number}`,
      });
      throw new DownloadError(
        `Cannot download issue #${n}: the host answered with issue #${issue.number}.`,
      );
    }
    const dependencies =
      issue.state === "open" ? await readDependencies(n) : undefined;
    return { issue, ...(dependencies !== undefined ? { dependencies } : {}) };
  }

  async function syncIssue(n: number): Promise<StoredIssue> {
    const { issue, dependencies } = await fetchIssue(n);
    const stored = store.replaceIssue(issue, dependencies);
    log({ level: "info", op: "sync", issue: n, result: "ok" });
    return stored;
  }

  return {
    poll: () => serial(poll),
    syncIssue: (n) => serial(() => syncIssue(n)),
    fetchIssue: (n) => serial(() => fetchIssue(n)),
  };
}

export type PollClock = { after(ms: number, fn: () => void): () => void };

export const SYSTEM_POLL_CLOCK: PollClock = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** Polls once at once, then once per interval after each poll ends. */
export function startPolling(input: {
  download: Pick<IssueDownload, "poll">;
  intervalMs: number;
  clock: PollClock;
  log: ControlPlaneLog;
}): { stop(): Promise<void> } {
  let stopped = false;
  let cancel: (() => void) | undefined;
  let running: Promise<void> | undefined;
  const tick = () => {
    cancel = undefined;
    running = input.download
      .poll()
      .then(
        () => {},
        (error: unknown) =>
          input.log({
            level: "error",
            op: "poll",
            result: "failed",
            code: "internal",
            error: errorMessage(error),
          }),
      )
      .finally(() => {
        running = undefined;
        if (!stopped) cancel = input.clock.after(input.intervalMs, tick);
      });
  };
  tick();
  return {
    async stop() {
      stopped = true;
      cancel?.();
      cancel = undefined;
      await running;
    },
  };
}

const MIN_DURATION_MS = 10_000;
const MAX_DURATION_MS = 24 * 3_600_000;
const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000 } as const;

/** Parses `30s`, `3m`, or `1h` to milliseconds, from 10s to 24h. */
export function parseDuration(text: string): number {
  const match = /^([1-9]\d{0,6})([smh])$/u.exec(text);
  const ms = match
    ? Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS]
    : Number.NaN;
  if (!(ms >= MIN_DURATION_MS && ms <= MAX_DURATION_MS))
    throw new Error(
      `Invalid duration: ${text}. Use a whole number with s, m, or h, from 10s to 24h, for example 3m.`,
    );
  return ms;
}
