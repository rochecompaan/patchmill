import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import { probeIssueLock } from "../kernel/lock.ts";
import type { BoardEvent, RunWait, WaitingIssue } from "./api-types.ts";
import { readIssueObservation } from "./file-run-observations.ts";
import type { Presence } from "./presence.ts";

export const WAIT_NOTIFY_DELAY_MS = 30_000;
export const WAIT_POLL_MS = 1000;

export type WaitFeedClock = {
  now(): number;
  every(ms: number, fn: () => void): () => void;
  after(ms: number, fn: () => void): () => void;
};

export type WaitFeed = {
  snapshot(): readonly WaitingIssue[];
  subscribe(listener: (event: BoardEvent) => void): () => void;
  close(): void;
};

export type EligibleIssue = {
  readonly number: number;
  readonly title: string | null;
};

function earliestStartedAt(waits: readonly RunWait[]): string {
  let best = waits[0]!.startedAt;
  let bestMs = Date.parse(best);
  for (let i = 1; i < waits.length; i++) {
    const candidate = waits[i]!.startedAt;
    const ms = Date.parse(candidate);
    if (ms < bestMs) {
      best = candidate;
      bestMs = ms;
    }
  }
  return best;
}

export function sortWaitingIssues(
  issues: readonly WaitingIssue[],
): WaitingIssue[] {
  return [...issues].sort(
    (a, b) => Date.parse(a.since) - Date.parse(b.since) || a.issue - b.issue,
  );
}

/**
 * Prefilters `<runsDir>/issue-*` directories by probing `lock` first, then
 * reads active waits via `readIssueObservation` and filters to eligible issues.
 */
export async function readActiveWaits(input: {
  repoRoot: string;
  config: PatchmillConfig;
  readEligibleIssues: () => Promise<readonly EligibleIssue[]>;
  warn: (message: string) => void;
}): Promise<readonly WaitingIssue[]> {
  const runsRoot = resolve(input.repoRoot, input.config.paths.runsDir);
  let entries;
  try {
    entries = await fs.readdir(runsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lockedIssues: number[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = /^issue-([1-9]\d*)$/.exec(entry.name);
    if (!match) continue;
    const issueNumber = Number(match[1]);
    if (!Number.isSafeInteger(issueNumber)) continue;
    try {
      if (await probeIssueLock(join(runsRoot, entry.name, "lock"))) {
        lockedIssues.push(issueNumber);
      }
    } catch {
      input.warn("Could not read optional issue ownership.");
    }
  }
  if (!lockedIssues.length) return [];

  const observed = new Map<
    number,
    { title: string | null; waits: readonly RunWait[] }
  >();
  for (const issueNumber of lockedIssues) {
    const obs = await readIssueObservation({
      repoRoot: input.repoRoot,
      config: input.config,
      issue: issueNumber,
      warn: input.warn,
    });
    if (obs.live && obs.waits.length > 0) {
      observed.set(issueNumber, {
        title: obs.title ?? null,
        waits: obs.waits,
      });
    }
  }
  if (!observed.size) return [];

  const eligible = await input.readEligibleIssues();
  const eligibleMap = new Map<number, string | null>(
    eligible.map((item) => [item.number, item.title]),
  );

  const waiting: WaitingIssue[] = [];
  for (const [issueNumber, data] of observed.entries()) {
    if (!eligibleMap.has(issueNumber)) continue;
    const waits = data.waits;
    waiting.push({
      issue: issueNumber,
      title: data.title ?? eligibleMap.get(issueNumber) ?? null,
      since: earliestStartedAt(waits),
      wait: waits[waits.length - 1]!,
      waits,
    });
  }
  return sortWaitingIssues(waiting);
}

/** Static wait feed for `--sample` mode: emits sample waits and never notifies. */
export function createStaticWaitFeed(
  issues: readonly WaitingIssue[],
): WaitFeed {
  const sorted = sortWaitingIssues(issues);
  return {
    snapshot: () => sorted,
    subscribe(listener) {
      listener({ kind: "waits", issues: sorted });
      return () => {};
    },
    close() {},
  };
}

type PendingTimer = {
  readonly token: number;
  readonly issue: number;
  readonly waitId: string;
  cancel: () => void;
};

export function createWaitFeed(input: {
  readActiveWaits: () => Promise<readonly WaitingIssue[]>;
  presence?: Pick<
    Presence,
    "isAttending" | "hasPendingAttendance" | "onAttendance"
  >;
  clock: WaitFeedClock;
  warn: (message: string) => void;
  pollMs?: number;
  notifyDelayMs?: number;
}): WaitFeed {
  const pollMs = input.pollMs ?? WAIT_POLL_MS;
  const notifyDelayMs = input.notifyDelayMs ?? WAIT_NOTIFY_DELAY_MS;
  let closed = false;
  let current: readonly WaitingIssue[] = [];
  let currentSerialized = JSON.stringify(current);
  const subscribers = new Set<(event: BoardEvent) => void>();
  /** Retained for the server lifetime; never pruned on temporary disappearance. */
  const handled = new Set<string>();
  const firstObservedAt = new Map<string, number>();
  const timers = new Map<string, PendingTimer>();
  const dueRetries = new Set<string>();
  let nextToken = 0;
  let pollTimer: (() => void) | undefined;
  let pollInFlight = false;

  const waitKey = (issue: number, waitId: string) => `${issue}:${waitId}`;

  const broadcast = (event: BoardEvent) => {
    for (const listener of [...subscribers]) {
      try {
        listener(event);
      } catch {
        input.warn("Wait feed listener failed.");
      }
    }
  };

  const updatePolling = () => {
    const shouldPoll =
      !closed &&
      (subscribers.size > 0 || timers.size > 0 || dueRetries.size > 0);
    if (shouldPoll && !pollTimer) {
      pollTimer = input.clock.every(pollMs, () => {
        void poll();
      });
    } else if (!shouldPoll && pollTimer) {
      pollTimer();
      pollTimer = undefined;
    }
  };

  const runDeadlineCheck = async (
    key: string,
    issue: number,
    waitId: string,
    existingToken?: number,
  ) => {
    if (closed || handled.has(key)) return;
    let token = existingToken;
    if (token === undefined) {
      if (timers.has(key)) return;
      token = ++nextToken;
      timers.set(key, { token, issue, waitId, cancel: () => {} });
    }
    if (timers.get(key)?.token !== token) return;

    let fresh: readonly WaitingIssue[];
    try {
      fresh = sortWaitingIssues(await input.readActiveWaits());
    } catch (error) {
      input.warn(
        `Wait feed refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (timers.get(key)?.token === token) timers.delete(key);
      dueRetries.add(key);
      updatePolling();
      return;
    }

    if (closed || timers.get(key)?.token !== token || handled.has(key)) return;
    timers.delete(key);

    let matchedItem: WaitingIssue | undefined;
    let matchedWait: RunWait | undefined;
    for (const item of fresh) {
      if (item.issue !== issue) continue;
      const found = item.waits.find((w) => w.id === waitId);
      if (found) {
        matchedItem = item;
        matchedWait = found;
        break;
      }
    }
    if (!matchedItem || !matchedWait) {
      // Wait absent in fresh read (ended right before deadline or transiently
      // unreadable). Retire token, keep unhandled, preserve firstObservedAt so
      // if it reappears on a later poll it immediately re-runs the deadline check.
      dueRetries.add(key);
      updatePolling();
      return;
    }

    if (input.presence?.isAttending(issue)) {
      handled.add(key);
      dueRetries.delete(key);
      firstObservedAt.delete(key);
      updatePolling();
      return;
    }

    if (subscribers.size === 0) {
      // Zero subscribers (e.g., tab close-before-open stream switch). Keep due
      // so the next subscriber connection re-runs the check.
      dueRetries.add(key);
      updatePolling();
      return;
    }

    if (input.presence?.hasPendingAttendance(issue)) {
      // Matching issue stream is within its bounded initial-attendance grace window.
      dueRetries.add(key);
      updatePolling();
      return;
    }

    handled.add(key);
    dueRetries.delete(key);
    firstObservedAt.delete(key);
    broadcast({
      kind: "notify",
      issue,
      title: matchedItem.title,
      wait: matchedWait,
    });
    updatePolling();
  };

  const applyWaits = (waits: readonly WaitingIssue[]) => {
    const sorted = sortWaitingIssues(waits);
    const serialized = JSON.stringify(sorted);
    if (serialized !== currentSerialized) {
      current = sorted;
      currentSerialized = serialized;
      broadcast({ kind: "waits", issues: current });
    }

    const activeKeys = new Map<string, { item: WaitingIssue; wait: RunWait }>();
    for (const item of sorted) {
      for (const wait of item.waits) {
        activeKeys.set(waitKey(item.issue, wait.id), { item, wait });
      }
    }

    // Cancel timers for waits no longer present.
    for (const [key, timer] of [...timers.entries()]) {
      if (!activeKeys.has(key)) {
        timer.cancel();
        timers.delete(key);
        if (!dueRetries.has(key)) firstObservedAt.delete(key);
      }
    }

    const nowMs = input.clock.now();
    for (const [key, { item, wait }] of activeKeys.entries()) {
      if (handled.has(key)) continue;
      if (timers.has(key)) continue;
      let observedAt = firstObservedAt.get(key);
      if (observedAt === undefined) {
        observedAt = nowMs;
        firstObservedAt.set(key, observedAt);
      }
      const remaining = Math.max(0, notifyDelayMs - (nowMs - observedAt));
      if (remaining === 0) {
        void runDeadlineCheck(key, item.issue, wait.id);
      } else {
        const token = ++nextToken;
        const cancel = input.clock.after(remaining, () => {
          void runDeadlineCheck(key, item.issue, wait.id, token);
        });
        timers.set(key, { token, issue: item.issue, waitId: wait.id, cancel });
      }
    }
    updatePolling();
  };

  const poll = async () => {
    if (closed || pollInFlight) return;
    pollInFlight = true;
    try {
      const waits = await input.readActiveWaits();
      if (closed) return;
      applyWaits(waits);
    } catch (error) {
      input.warn(
        `Wait feed poll failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      pollInFlight = false;
    }
  };

  const recheckDueForIssue = (issue?: number) => {
    if (closed || subscribers.size === 0 || dueRetries.size === 0) return;
    for (const key of [...dueRetries]) {
      if (handled.has(key) || timers.has(key)) continue;
      const sep = key.indexOf(":");
      const keyIssue = Number(key.slice(0, sep));
      const waitId = key.slice(sep + 1);
      if (issue !== undefined && keyIssue !== issue) continue;
      void runDeadlineCheck(key, keyIssue, waitId);
    }
  };

  const unsubAttendance = input.presence?.onAttendance?.((issue) => {
    recheckDueForIssue(issue);
  });

  return {
    snapshot: () => current,
    subscribe(listener) {
      if (closed) return () => {};
      subscribers.add(listener);
      try {
        listener({ kind: "waits", issues: current });
      } catch {
        input.warn("Wait feed listener failed.");
      }
      updatePolling();
      void poll();
      recheckDueForIssue();
      return () => {
        subscribers.delete(listener);
        updatePolling();
      };
    },
    close() {
      if (closed) return;
      closed = true;
      pollTimer?.();
      pollTimer = undefined;
      unsubAttendance?.();
      for (const timer of timers.values()) timer.cancel();
      timers.clear();
      dueRetries.clear();
      subscribers.clear();
    },
  };
}
