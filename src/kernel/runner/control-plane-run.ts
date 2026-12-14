import { join, resolve } from "node:path";
import type { Assignment } from "../../control-plane/protocol.ts";
import { errorMessage } from "../errors.ts";
import { LockHeldError, type IssueLock } from "../lock.ts";
import type { RunOnceOutcome } from "../run-once.ts";
import {
  fatalConflict,
  handBack,
  startable,
  STOPPING,
  type PassContext,
} from "./control-plane-pass.ts";
import type { PassResult } from "./shell.ts";

/**
 * Starting a run: takes the per-issue lock, confirms the assignment under
 * it, runs one Run attempt with a new backend, and releases the lock.
 */
export async function startAssignment(
  ctx: PassContext,
  assignment: Pick<Assignment, "id" | "issue">,
): Promise<PassResult> {
  const { config, deps } = ctx.input;
  const n = assignment.issue;
  const lockPath = join(
    resolve(deps.repoRoot, config.paths.runsDir, `issue-${n}`),
    "lock",
  );
  if (ctx.signal.aborted) return STOPPING;
  let lock: IssueLock;
  try {
    lock = await ctx.input.acquireLock(lockPath, { now: deps.now });
  } catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    const ms = ctx.schedule.later(assignment.id);
    ctx.log(
      `issue #${n} is locked by another Run attempt; checking again in ${Math.round(ms / 1000)} s`,
    );
    return { kind: "idle", reason: `issue #${n} is locked` };
  }
  try {
    const rows = await ctx.input.client.assignments(
      { runner: ctx.input.runnerName },
      { signal: ctx.signal },
    );
    const row = rows.find((candidate) => candidate.id === assignment.id);
    // The same rule as the first list: the status can change in between.
    if (!row || !startable(row))
      return {
        kind: "idle",
        reason: `the assignment of issue #${n} can no longer start here`,
      };
    if (ctx.signal.aborted) return STOPPING;
    ctx.log(`starting issue #${n}`);
    let outcome: RunOnceOutcome;
    try {
      outcome = await ctx.input.runOneIssue(
        config,
        { ...deps, workflow: ctx.backend("wait") },
        { issue: n, heldLock: lock, signal: ctx.signal },
      );
    } catch (error) {
      if (ctx.signal.aborted) return STOPPING;
      const fatal = fatalConflict(ctx.conflicts, error);
      if (fatal) return fatal;
      throw error;
    }
    return await afterRun(ctx, assignment, outcome);
  } finally {
    try {
      await lock.release();
    } catch (error) {
      ctx.log(`issue #${n} lock release failed: ${errorMessage(error)}`);
    }
  }
}

async function afterRun(
  ctx: PassContext,
  assignment: Pick<Assignment, "id" | "issue">,
  outcome: RunOnceOutcome,
): Promise<PassResult> {
  const n = assignment.issue;
  if (ctx.signal.aborted) return STOPPING;
  const fatal = fatalConflict(ctx.conflicts);
  if (fatal) return fatal;
  switch (outcome.status) {
    case "completed":
    case "stopped": {
      if (outcome.publicationErrors?.length)
        throw new Error(
          `publication failed for issue #${n}: ${outcome.publicationErrors.join("; ")}`,
        );
      if (outcome.status === "stopped" && outcome.label === "inProgress") {
        const ms = ctx.schedule.later(assignment.id);
        ctx.log(
          `issue #${n} stopped In Progress; checking again in ${Math.round(ms / 1000)} s`,
        );
      } else ctx.schedule.reset(assignment.id);
      return { kind: "worked" };
    }
    case "refused":
    case "no-work": {
      const reason =
        outcome.status === "refused"
          ? `Issue #${n}: ${outcome.reason}`
          : `Issue #${n}: the run found no work.`;
      const work = await ctx.input.hasIssueWork({
        git: ctx.input.deps.git,
        runner: ctx.input.deps.runner,
        repoRoot: ctx.input.deps.repoRoot,
        issue: n,
        report: ctx.log,
      });
      if (ctx.signal.aborted) return STOPPING;
      if (!work) {
        await handBack(ctx, assignment, reason);
        return { kind: "idle", reason: `handed back issue #${n}` };
      }
      const ms = ctx.schedule.later(assignment.id);
      ctx.log(
        `${reason} Work on it exists, so the assignment stays; checking again in ${Math.round(ms / 1000)} s`,
      );
      return { kind: "idle", reason: `issue #${n} did not run` };
    }
    case "claimed-elsewhere":
      return {
        kind: "fatal",
        reason: `issue #${n} is claimed elsewhere; the assignment stays`,
      };
    case "paused":
      return { kind: "fatal", reason: "run paused without a stop request" };
    case "dry-run":
      return { kind: "fatal", reason: "unexpected dry-run outcome" };
    default: {
      const unknown: never = outcome;
      throw new Error(`Unknown run outcome: ${JSON.stringify(unknown)}`);
    }
  }
}
