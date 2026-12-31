import fs from "node:fs/promises";
import { resolve } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import { errorMessage } from "../kernel/errors.ts";
import {
  settleRanking,
  type RankedIssue,
  type RankingOutcome,
} from "../kernel/issue-order.ts";
import { OLDEST_REASON, ONLY_REASON } from "../kernel/issue-selection.ts";
import { hookIssue, runSelectionHook } from "../kernel/selection-hook.ts";
import type { TrackedIssue } from "../kernel/workflow-state.ts";
import type { CommandRunner } from "../process/command.ts";
import type { Issue } from "../host/types.ts";
import { leadingStatus } from "../kernel/label-workflow.ts";
import type { WorkflowStatus } from "../kernel/workflow-state.ts";
import type { BoardQueue, IssueSummary } from "./api-types.ts";
import {
  buildBoardQueue,
  eligibleIssues,
  isStarted,
  oldestFirst,
  type QueueIssue,
  type QueueRanking,
} from "./board-queue.ts";

const WAIT_MS = 2000;
const RETRY_MS = 5 * 60_000;
const OLDEST_FIRST = "oldest first";

const SKILL_NOTE =
  "The runner ranks issues with `skills.selection`. The board does not start an agent session, so it shows the oldest issue first";
const NOTES = {
  noHook: "No selection hook is set, so the oldest issue starts first.",
  skill: `${SKILL_NOTE} and cannot say which is next.`,
  skillKnown: `${SKILL_NOTE}.`,
  failed:
    "The selection hook failed, so the oldest issue is first. The server log has the cause.",
  controlPlane: "The control plane starts the oldest ready issue first.",
  running: "Patchmill is ranking the issues. The order can change.",
  groupsFailed:
    "The selection hook could not name the groups. The server log has the cause.",
};

type RankInput = {
  /** Oldest first. Started issues can be in it. */
  eligible: readonly TrackedIssue[];
  /** Oldest first: every issue that is not started, eligible or not. */
  notStarted: readonly TrackedIssue[];
  /** True when the control plane selects the issues. */
  controlPlane: boolean;
};
/** What one of the two runs must rank, and the key of its stored result. */
type Job = { issues: readonly TrackedIssue[]; key: string };
type Jobs = { ranking: Job | null; groups: Job | null };
type Stored<T> = { key: string; at: number; failed: boolean; value: T };
type Groups = { groups: Map<number, string>; order: string[] };

export type QueueRanker = {
  rank(input: RankInput): Promise<QueueRanking>;
  /** Stops a running hook. Later calls start none. */
  close(): void;
};

/**
 * The ranking of the Queue view. It keeps the last result of the ranking run
 * and of the groups run, and it runs at most one hook process at a time.
 */
export function createQueueRanker(input: {
  repoRoot: string;
  config: Pick<PatchmillConfig, "selectionHook" | "skills">;
  runner: CommandRunner;
  warn: (message: string) => void;
  now: () => number;
  /** The longest wait of one call for the hook. Default 2000. */
  waitMs?: number;
}): QueueRanker {
  const { repoRoot, config, runner, now } = input;
  const hook = config.selectionHook;
  const stop = new AbortController();
  const warnRanking = onChange(input.warn);
  const warnGroups = onChange(input.warn);
  let ranking: Stored<RankedIssue[]> | undefined;
  let groups: Stored<Groups> | undefined;
  /** The newest input. An older one that did not run yet is dropped. */
  let wanted: Jobs = { ranking: null, groups: null };
  /** The current process and the storage of its result. */
  let step: Promise<void> | undefined;

  const due = (job: Job | null, stored: Stored<unknown> | undefined) =>
    job !== null &&
    (stored?.key !== job.key ||
      (stored.failed && now() - stored.at >= RETRY_MS));
  const rankingFailed = (jobs: Jobs) =>
    jobs.ranking !== null &&
    ranking?.key === jobs.ranking.key &&
    ranking.failed;
  const groupsDue = (jobs: Jobs) =>
    !rankingFailed(jobs) && due(jobs.groups, groups);
  const pending = (jobs: Jobs) => due(jobs.ranking, ranking) || groupsDue(jobs);

  /** Starts the next process, unless one runs or nothing is due. */
  function advance(): void {
    if (step || stop.signal.aborted) return;
    const work = due(wanted.ranking, ranking)
      ? runRanking(wanted.ranking!)
      : groupsDue(wanted)
        ? runGroups(wanted.groups!)
        : undefined;
    step = work?.finally(() => {
      step = undefined;
      advance();
    });
  }

  async function run({ issues }: Job): Promise<RankingOutcome> {
    try {
      const outcome = await runSelectionHook({
        eligible: [...issues],
        hook: hook!,
        repoRoot,
        runner,
        // A missing milestone must not cause a host request.
        host: { listOpenIssues: async () => [...issues] },
        signal: stop.signal,
        warn: input.warn,
      });
      // As in settleRanking, also for the groups run.
      return outcome.kind === "failed" ||
        outcome.entries.some(({ issue }) =>
          issues.some(({ number }) => number === issue),
        )
        ? outcome
        : { kind: "failed", reason: "the result ranks no eligible issue" };
    } catch (error) {
      return { kind: "failed", reason: errorMessage(error) };
    }
  }

  async function runRanking(job: Job): Promise<void> {
    const outcome = await run(job);
    if (stop.signal.aborted) return;
    const eligible = [...job.issues];
    const warnings: string[] = [];
    const value = settleRanking({
      eligible,
      outcome,
      source: "hook",
      warn: (message) => warnings.push(message),
    });
    warnRanking(warnings[0]);
    ranking = {
      key: job.key,
      at: now(),
      failed: outcome.kind === "failed",
      value,
    };
  }

  async function runGroups(job: Job): Promise<void> {
    const outcome = await run(job);
    if (stop.signal.aborted) return;
    const failed = outcome.kind === "failed";
    warnGroups(
      failed
        ? `Selection hook could not name the groups: ${outcome.reason}.`
        : undefined,
    );
    const value: Groups = { groups: new Map(), order: [] };
    const numbers = new Set(job.issues.map((issue) => issue.number));
    for (const { issue, group } of failed ? [] : outcome.entries) {
      if (!group || !numbers.has(issue) || value.groups.has(issue)) continue;
      value.groups.set(issue, group);
      if (!value.order.includes(group)) value.order.push(group);
    }
    groups = { key: job.key, at: now(), failed, value };
  }

  async function jobsFor({ eligible, notStarted }: RankInput): Promise<Jobs> {
    // A missing script has no time; the run reports it.
    const mtime = await fs.stat(resolve(repoRoot, hook!)).then(
      (file) => file.mtimeMs,
      () => null,
    );
    const job = (issues: readonly TrackedIssue[]): Job => ({
      issues,
      key: JSON.stringify([
        mtime,
        issues.map((issue) => hookIssue(issue, issue.milestone ?? null)),
      ]),
    });
    const numbers = new Set(eligible.map((issue) => issue.number));
    const waits = notStarted.some((issue) => !numbers.has(issue.number));
    const single = eligible.length === 1 && notStarted.length > 0;
    return {
      ranking: eligible.length > 1 ? job(eligible) : null,
      groups:
        waits || single
          ? job(notStarted.map((issue) => ({ ...issue, status: "ready" })))
          : null,
    };
  }

  /** Waits until the results of `jobs` are there, the limit, or the end. */
  async function settle(jobs: Jobs): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    let late = false;
    const limit = new Promise<void>((done) => {
      timer = setTimeout(() => {
        late = true;
        done();
      }, input.waitMs ?? WAIT_MS);
    });
    try {
      while (step && !late && pending(jobs)) await Promise.race([step, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function rankWithHook(request: RankInput): Promise<QueueRanking> {
    const jobs = await jobsFor(request);
    wanted = jobs;
    advance();
    await settle(jobs);
    const failed = rankingFailed(jobs);
    const isPending = !stop.signal.aborted && pending(jobs);
    const order = rankedNow(request.eligible, jobs.ranking);
    const useGroups = jobs.groups !== null && !failed && groups !== undefined;
    const named = new Map(useGroups ? groups!.value.groups : []);
    // An issue of the ranking run keeps the group of that run.
    if (jobs.ranking)
      for (const { number } of request.eligible) named.delete(number);
    return {
      ...order,
      groups: named,
      groupOrder: useGroups ? groups!.value.order : [],
      note: failed
        ? NOTES.failed
        : isPending
          ? NOTES.running
          : useGroups && groups!.failed
            ? NOTES.groupsFailed
            : null,
      pending: isPending,
    };
  }

  /** The best order that is known now, with exactly the issues of `eligible`. */
  function rankedNow(
    eligible: readonly TrackedIssue[],
    job: Job | null,
  ): Pick<QueueRanking, "ranked" | "nextKnown"> {
    if (!job)
      return {
        ranked: eligible.map((issue) => ({ issue, reason: ONLY_REASON })),
        nextKnown: true,
      };
    if (!ranking || (ranking.key !== job.key && ranking.failed))
      return {
        ranked: eligible.map((issue) => ({ issue, reason: OLDEST_FIRST })),
        nextKnown: false,
      };
    const left = new Map(eligible.map((issue) => [issue.number, issue]));
    const ranked: RankedIssue[] = [];
    for (const entry of ranking.value) {
      const issue = left.get(entry.issue.number);
      if (!issue) continue;
      left.delete(issue.number);
      ranked.push({ ...entry, issue });
    }
    const nextKnown = ranked.length > 0;
    for (const issue of left.values())
      ranked.push({ issue, reason: "not ranked yet" });
    return { ranked, nextKnown };
  }

  return {
    async rank(request) {
      const { eligible } = request;
      if (hook !== undefined && !request.controlPlane)
        return rankWithHook(request);
      const skill = !request.controlPlane && config.skills.selection !== null;
      const known = !skill || eligible.length < 2;
      return {
        ranked: eligible.map((issue, index) => ({
          issue,
          reason:
            skill && known
              ? ONLY_REASON
              : index === 0
                ? OLDEST_REASON
                : OLDEST_FIRST,
        })),
        groups: new Map(),
        groupOrder: [],
        note: request.controlPlane
          ? NOTES.controlPlane
          : !skill
            ? NOTES.noHook
            : known
              ? NOTES.skillKnown
              : NOTES.skill,
        pending: false,
        nextKnown: known,
      };
    },
    close: () => stop.abort(),
  };
}

/** Ranks the issues of one board read and builds their queue. */
export async function readBoardQueue(input: {
  /** In the order in which the runner lists them. */
  issues: readonly {
    issue: Issue;
    roles: readonly WorkflowStatus[];
    summary: IssueSummary;
  }[];
  /** The order of the control plane, or null when the runner selects. */
  selectable: readonly number[] | null;
  openBlockers: (issue: Issue) => Promise<number | null>;
  ranker: Pick<QueueRanker, "rank">;
}): Promise<BoardQueue> {
  const { selectable } = input;
  const items = await Promise.all(
    input.issues.map(async ({ issue, roles, summary }): Promise<QueueIssue> => {
      const status = leadingStatus(roles);
      const canStart = status === "ready" || status === "inProgress";
      return {
        issue: { ...issue, status, comments: [] },
        summary,
        openBlockers:
          canStart && !summary.live ? await input.openBlockers(issue) : 0,
      };
    }),
  );
  const byNumber = new Map(items.map(({ issue }) => [issue.number, issue]));
  const ranking = await input.ranker.rank({
    eligible:
      selectable?.flatMap((number) => byNumber.get(number) ?? []) ??
      eligibleIssues(items),
    notStarted: oldestFirst(
      items
        .filter(({ summary }) => !isStarted(summary))
        .map(({ issue }) => issue),
    ),
    controlPlane: selectable !== null,
  });
  return buildBoardQueue(items, ranking);
}

/** Passes a message on only when it differs from the previous one. */
function onChange(warn: (message: string) => void) {
  let last: string | undefined;
  return (message: string | undefined) => {
    if (message !== undefined && message !== last) warn(message);
    last = message;
  };
}
