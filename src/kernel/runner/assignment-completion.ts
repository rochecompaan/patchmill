import { join, resolve } from "node:path";
import type { PatchmillConfig } from "../../config/config.ts";
import {
  ControlPlaneError,
  type ControlPlaneClient,
} from "../../control-plane/client.ts";
import type { AssignmentRow } from "../../control-plane/protocol.ts";
import { readCleanupReceipt } from "../cleanup-state.ts";
import { errorMessage } from "../errors.ts";
import { collectFacts, type Facts } from "../facts.ts";
import { LockHeldError, type acquireLock } from "../lock.ts";
import type { cleanupMergedIssue } from "../merged-cleanup.ts";
import { discoverCleanupCandidates } from "../merged-cleanup-sweep.ts";
import { parsePlanningBranch } from "../names.ts";
import type { RetroEnd } from "../retro-record.ts";
import { isReviewWait } from "../review-wait.ts";
import type { RunOnceDeps } from "../run-once.ts";
import { closesIssue } from "../verify.ts";
import { wrongTarget } from "../pull-request.ts";
import type { WorkflowState } from "../workflow-state.ts";
import type { hasIssueWork } from "./issue-work.ts";

export type CompletionResult =
  | { kind: "completed" }
  /** `done` or closed, not merged; or a cleanup that kept something. */
  | { kind: "waiting"; reason: string }
  /** Open, `ready` or `inProgress`, not merged: runnable in this pass. */
  | { kind: "open" }
  | { kind: "needs-info" }
  | { kind: "lock-held" }
  /** Closed, not merged, and no work started. */
  | { kind: "hand-back"; reason: string }
  | { kind: "failed"; error: string };

export type CompletionInput = {
  config: PatchmillConfig;
  deps: RunOnceDeps;
  workflow: WorkflowState;
  client: Pick<ControlPlaneClient, "completeAssignment">;
  assignment: AssignmentRow;
  runnerName: string;
  acquireLock: typeof acquireLock;
  cleanup: typeof cleanupMergedIssue;
  /** Issues already reported as closed without a merge, per runner start. */
  reportedClosed: Set<number>;
  hasIssueWork: typeof hasIssueWork;
  retro: (issue: number, end: RetroEnd, signal: AbortSignal) => Promise<void>;
  log: (line: string) => void;
  signal: AbortSignal;
};

export function doneWithoutProofSummary(issue: number): string {
  return `The pull request no longer proves implementation completion for issue #${issue}.`;
}

/**
 * The completion check of one assignment, under its per-issue lock. A merge
 * leads to cleanup, the Retro, and then completion. A conflict from
 * `completeAssignment` is thrown; other errors give `failed`.
 */
export async function checkAssignmentCompletion(
  input: CompletionInput,
): Promise<CompletionResult> {
  const { config, deps, assignment } = input;
  const issueDir = resolve(
    deps.repoRoot,
    config.paths.runsDir,
    `issue-${assignment.issue}`,
  );
  let lock;
  try {
    lock = await input.acquireLock(join(issueDir, "lock"), { now: deps.now });
  } catch (error) {
    if (error instanceof LockHeldError) return { kind: "lock-held" };
    return { kind: "failed", error: errorMessage(error) };
  }
  try {
    return await check(input, lock, issueDir);
  } catch (error) {
    if (error instanceof ControlPlaneError && error.kind === "conflict")
      throw error;
    return { kind: "failed", error: errorMessage(error) };
  } finally {
    try {
      await lock.release();
    } catch (error) {
      input.log(
        `issue #${assignment.issue} lock release failed: ${errorMessage(error)}`,
      );
    }
  }
}

async function check(
  input: CompletionInput,
  lock: Awaited<ReturnType<typeof acquireLock>>,
  issueDir: string,
): Promise<CompletionResult> {
  const { config, deps, signal } = input;
  const n = input.assignment.issue;
  const issue = await input.workflow.issue(n);
  const result = await collectFacts({ ...deps, config }, issue);
  if (result.kind === "ambiguous-branches")
    return {
      kind: "failed",
      error: `several implementation branches exist for issue #${n}: ${result.branches.join(", ")}`,
    };
  let { facts } = result;
  const repository = await deps.host.repository();
  const proven = (f: Facts) =>
    f.pullRequest?.state === "merged" &&
    !wrongTarget(f.pullRequest, f.baseBranch) &&
    closesIssue(f.pullRequest.body, n, repository)
      ? f.branch
      : undefined;
  let branch = proven(facts);
  if (
    branch === undefined &&
    (issue.state === "closed" || issue.status === "done")
  ) {
    // A forge can delete the head on merge, and the facts then guess the head
    // from the current title. The local implementation branch names the head.
    const local = (
      await discoverCleanupCandidates({
        config,
        runner: deps.runner,
        repoRoot: deps.repoRoot,
        report: () => {},
      })
    ).find(
      (candidate) =>
        candidate.issue === n &&
        candidate.branch !== facts.branch &&
        parsePlanningBranch(n, candidate.branch) === undefined,
    );
    if (local) {
      const observed = await collectFacts({ ...deps, config }, issue, {
        stage: "implementation",
        branch: local.branch,
      });
      if (observed.kind === "facts" && proven(observed.facts)) {
        facts = observed.facts;
        branch = facts.branch;
      }
    }
  }
  if (branch === undefined && issue.state === "closed") {
    // A sweep may have cleaned the issue already; its receipt names the branch.
    const receipt = await readCleanupReceipt(issueDir);
    if (receipt?.identity.issue === n) branch = receipt.identity.branch;
  }
  // The issue copy can lag behind the host. Cleanup checks the closure on
  // the host, so a merge proof of a `done` issue goes to cleanup also when
  // the copy still says open.
  if (
    branch !== undefined &&
    (issue.state === "closed" || issue.status === "done")
  ) {
    const cleanup = await input.cleanup({
      config,
      host: deps.host,
      git: deps.git,
      runner: deps.runner,
      repoRoot: deps.repoRoot,
      now: deps.now,
      report: input.log,
      signal,
      issue: n,
      branch,
      lock,
    });
    if (cleanup.status !== "cleaned") {
      for (const warning of cleanup.warnings) input.log(warning);
      return {
        kind: "waiting",
        reason: `cleanup of issue #${n} was ${cleanup.status}`,
      };
    }
    if (signal.aborted) return { kind: "waiting", reason: "stopping" };
    if (cleanup.merged) {
      try {
        await input.retro(
          n,
          { kind: "merged", pullRequest: cleanup.merged.pullRequest },
          signal,
        );
      } catch (error) {
        input.log(`issue #${n} Retro failed: ${errorMessage(error)}`);
      }
    }
    if (signal.aborted) return { kind: "waiting", reason: "stopping" };
    await input.client.completeAssignment(
      input.assignment.id,
      { runner: input.runnerName },
      { signal },
    );
    return { kind: "completed" };
  }
  if (issue.state === "closed") {
    if (signal.aborted) return { kind: "waiting", reason: "stopping" };
    const work = await input.hasIssueWork({
      git: deps.git,
      runner: deps.runner,
      repoRoot: deps.repoRoot,
      issue: n,
      report: input.log,
    });
    if (!work)
      return {
        kind: "hand-back",
        reason: `Issue #${n} closed before work started.`,
      };
    if (!input.reportedClosed.has(n)) {
      input.reportedClosed.add(n);
      input.log(
        `issue #${n} is closed without a merge, and work on it exists. Abandon the assignment, or reopen the issue.`,
      );
    }
    return { kind: "waiting", reason: `issue #${n} is closed without a merge` };
  }
  if (issue.status === "ready" || issue.status === "inProgress")
    return { kind: "open" };
  if (issue.status === "done") {
    if (isReviewWait(facts, n, repository))
      return { kind: "waiting", reason: `issue #${n} waits for review` };
    if (signal.aborted) return { kind: "waiting", reason: "stopping" };
    await input.workflow.setStatus(n, {
      status: "needsInfo",
      summary: doneWithoutProofSummary(n),
    });
    return { kind: "needs-info" };
  }
  return { kind: "waiting", reason: `issue #${n} is ${issue.status}` };
}
