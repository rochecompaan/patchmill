import {
  blockerNote,
  type TrackedIssue,
  type WorkflowState,
} from "./workflow-state.ts";
import type { Host, PullRequest } from "../host/types.ts";
import type { FactsResult } from "./facts.ts";
import type { RankedIssue } from "./issue-order.ts";
import { errorMessage } from "./errors.ts";
import { derivedStop } from "./interactive-loop.ts";
import { derivePhase } from "./phase.ts";
import { linkedPullRequests } from "./pull-request.ts";

export type RunIssueSelection =
  | { kind: "selected"; issue: TrackedIssue; reason: string }
  | { kind: "none" }
  | { kind: "refused"; issue: number; reason: string };

export const EXPLICIT_REASON = "requested with --issue";
export const OLDEST_REASON = "oldest eligible issue";
export const ONLY_REASON = "only eligible issue";
export const CONFLICT_REASON = "conflict resolution";

type SelectionInput = {
  host: Host;
  workflow: WorkflowState;
  issue?: number;
  readFacts: (issue: TrackedIssue) => Promise<FactsResult>;
  warn: (issue: number, message: string) => void;
  /** Warns about the whole selection pass, not one issue. */
  warnPass?: (message: string) => void;
  /**
   * Orders two or more eligible issues, oldest first in, for a Selection hook
   * or a Selection skill. Without it, selection takes the oldest eligible
   * issue.
   */
  rank?: (eligible: TrackedIssue[]) => Promise<RankedIssue[] | "aborted">;
  /** Whether another Run attempt holds the issue lock. Used only with `rank`. */
  lockHeld?: (issue: number) => Promise<boolean>;
  /** Progress of the eligibility checks. Used only with `rank`. */
  progress?: EligibilityProgress;
};

/** Reports the eligibility checks that come before an Issue ranking. */
export type EligibilityProgress = {
  checking(candidates: number): void;
  checked(eligible: number, candidates: number): void;
};

/**
 * The issue that runs next. Automatic selection takes the oldest open Ready or
 * In Progress issue that has no open dependency and does not wait on an open
 * Planning pull request. With `rank`, it finds every eligible issue that no
 * other Run attempt holds and takes the first issue of the ranking. A winner
 * whose listed blocker count skipped the dependency read gets the read before
 * it wins; an open dependency passes the turn to the next issue.
 * `readFacts` must be read-only; selection calls it only in automatic
 * selection, after the dependency check passes.
 */
export async function selectRunIssue(
  input: SelectionInput,
): Promise<RunIssueSelection> {
  if (input.issue !== undefined) return selectExplicit(input, input.issue);
  const pass: PassInput = {
    ...input,
    hasOpenPullRequest: openPullRequestCheck(input.host, input.warnPass),
  };
  const candidates = (await input.workflow.openIssues())
    .filter(
      (issue) =>
        issue.state === "open" &&
        (issue.status === "ready" || issue.status === "inProgress"),
    )
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const { rank } = input;
  if (!rank) {
    for (const issue of candidates)
      if ((await canStart(pass, issue)) && (await confirmed(pass, issue)))
        return { kind: "selected", issue, reason: OLDEST_REASON };
    return { kind: "none" };
  }
  const eligible: TrackedIssue[] = [];
  input.progress?.checking(candidates.length);
  for (const issue of candidates)
    if ((await canStart(pass, issue)) && !(await locked(input, issue)))
      eligible.push(issue);
  input.progress?.checked(eligible.length, candidates.length);
  if (!eligible.length) return { kind: "none" };
  if (eligible.length === 1)
    return (await confirmed(pass, eligible[0]!))
      ? { kind: "selected", issue: eligible[0]!, reason: ONLY_REASON }
      : { kind: "none" };
  const ranked = await rank(eligible);
  if (ranked === "aborted") return { kind: "none" };
  for (const entry of ranked)
    if (await confirmed(pass, entry.issue))
      return { kind: "selected", ...entry };
  return { kind: "none" };
}

/**
 * Reads the dependencies of a winner whose listed count skipped the read. The
 * listing is older than the pass, and a blocker can reopen in between.
 */
async function confirmed(
  input: PassInput,
  issue: TrackedIssue,
): Promise<boolean> {
  return issue.openBlockerCount !== 0 || unblocked(input, issue);
}

/**
 * The automatic checks: no open dependency and no Planning pull request wait.
 * A listing that reports no open blocker saves the dependency read.
 */
async function canStart(
  input: PassInput,
  issue: TrackedIssue,
): Promise<boolean> {
  if (issue.openBlockerCount !== 0 && !(await unblocked(input, issue)))
    return false;
  // Only an open pull request can wait for review: skip the facts read.
  if (!(await input.hasOpenPullRequest(issue.number))) return true;
  const pullRequest = await waitingPullRequest(
    input.host,
    input.readFacts,
    issue,
  );
  if (pullRequest === undefined) return true;
  input.warn(
    issue.number,
    `planning pull request #${pullRequest} is waiting for review; skipping it.`,
  );
  return false;
}

/** One automatic selection pass. */
type PassInput = SelectionInput & {
  hasOpenPullRequest: (issue: number) => Promise<boolean>;
};

/**
 * Whether an issue has an open pull request from one of its branches in the
 * push repository. The pass lists open pull requests once. A failed listing
 * answers true, so every candidate gets the full check, and warns once.
 */
function openPullRequestCheck(
  host: Host,
  warn: ((message: string) => void) | undefined,
): (issue: number) => Promise<boolean> {
  let listing:
    | Promise<{ pullRequests: PullRequest[]; repository: string } | undefined>
    | undefined;
  return async (issue) => {
    listing ??= (async () => {
      try {
        const [pullRequests, repository] = await Promise.all([
          host.listOpenPullRequests(),
          host.pushRepository(),
        ]);
        return { pullRequests, repository };
      } catch (error) {
        warn?.(
          `could not list open pull requests (${errorMessage(error)}); ` +
            "checking each candidate's progress instead.",
        );
        return undefined;
      }
    })();
    const found = await listing;
    return (
      !found ||
      linkedPullRequests(issue, found.pullRequests, found.repository).length > 0
    );
  };
}

/** Reads the dependencies: false for an open one, or for a read error. */
async function unblocked(
  input: SelectionInput,
  issue: TrackedIssue,
): Promise<boolean> {
  try {
    const dependencies = await input.host.listIssueDependencies(issue.number);
    return !dependencies.some((dependency) => dependency.state === "open");
  } catch (error) {
    input.warn(
      issue.number,
      `Cannot read dependencies for issue #${issue.number}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/** A held issue lock excludes the issue; a probe error does not. */
async function locked(
  input: SelectionInput,
  issue: TrackedIssue,
): Promise<boolean> {
  let held = false;
  try {
    held = (await input.lockHeld?.(issue.number)) ?? false;
  } catch {
    // The claim still refuses a held lock later.
  }
  if (held)
    input.warn(issue.number, "another Run attempt is active; skipping it.");
  return held;
}

async function selectExplicit(
  input: SelectionInput,
  explicit: number,
): Promise<RunIssueSelection> {
  const { host, workflow } = input;
  let issue: TrackedIssue;
  try {
    issue = await workflow.issue(explicit);
  } catch (error) {
    return { kind: "refused", issue: explicit, reason: String(error) };
  }
  if (issue.state !== "open" || issue.number !== explicit)
    return {
      kind: "refused",
      issue: explicit,
      reason: "Issue is missing or closed.",
    };
  let reason: string;
  try {
    const open = (await host.listIssueDependencies(issue.number)).filter(
      (dependency) => dependency.state === "open",
    );
    if (!open.length)
      return { kind: "selected", issue, reason: EXPLICIT_REASON };
    let repository: string | undefined;
    try {
      const { owner, repo } = await host.repository();
      repository = `${owner}/${repo}`.toLowerCase();
    } catch {
      // Repository lookup is best effort; still refuse blocked work.
    }
    const blockers = await Promise.all(
      open.map(async (dependency) => {
        let note = "";
        if (repository === dependency.repository.toLowerCase()) {
          try {
            note = blockerNote(
              (await workflow.issue(dependency.number)).status,
            );
          } catch {
            // Status lookup must not hide the blocker or prevent refusal.
          }
        }
        return `${dependency.repository}#${dependency.number}${note}`;
      }),
    );
    reason = `Issue #${issue.number} is blocked by: ${blockers.join(", ")}.`;
  } catch (error) {
    reason = `Cannot read dependencies for issue #${issue.number}: ${error instanceof Error ? error.message : String(error)}`;
    input.warn(issue.number, reason);
  }
  return { kind: "refused", issue: explicit, reason };
}

/**
 * The number of the open Planning pull request that the issue waits on, from
 * the run's own decision. Unreadable facts are not a wait, so the run reports
 * them.
 */
async function waitingPullRequest(
  host: Host,
  readFacts: (issue: TrackedIssue) => Promise<FactsResult>,
  issue: TrackedIssue,
): Promise<number | undefined> {
  try {
    const result = await readFacts(issue);
    if (result.kind !== "facts") return undefined;
    const { facts } = result;
    const derived = derivePhase(facts);
    if (derived.kind !== "stop" || derived.label !== "inProgress")
      return undefined;
    if (facts.pullRequest?.state !== "open") return undefined;
    const stop = derivedStop(
      facts,
      issue.number,
      await host.repository(),
      "inProgress",
    );
    return stop.label === "inProgress" ? facts.pullRequest.number : undefined;
  } catch {
    return undefined;
  }
}
