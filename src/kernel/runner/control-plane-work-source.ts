import type { AssignmentRow } from "../../control-plane/protocol.ts";
import { ControlPlaneWorkflowState } from "../control-plane-workflow.ts";
import { errorMessage } from "../errors.ts";
import { acquireLock as defaultAcquireLock } from "../lock.ts";
import { cleanupMergedIssue } from "../merged-cleanup.ts";
import { runUnattendedRetro } from "../retro-session.ts";
import { checkAssignmentCompletion } from "./assignment-completion.ts";
import { assignmentSchedule } from "./assignment-schedule.ts";
import {
  fatalConflict,
  handBack,
  STOPPING,
  type ControlPlaneWorkSourceInput,
  type PassContext,
} from "./control-plane-pass.ts";
import { startAssignment } from "./control-plane-run.ts";
import { hasIssueWork as defaultHasIssueWork } from "./issue-work.ts";
import type { PassResult, WorkSource } from "./shell.ts";

export type { ControlPlaneWorkSourceInput };

function later(ctx: PassContext, row: AssignmentRow, why: string): void {
  const ms = ctx.schedule.later(row.id);
  ctx.log(
    `issue #${row.issue} ${why}; checking again in ${Math.round(ms / 1000)} s`,
  );
}

const needsCheck = (row: AssignmentRow) =>
  row.status === "done" ||
  row.issueState === "closed" ||
  row.status === "inProgress";

const runnable = (row: AssignmentRow) =>
  row.mode === "unattended" && !row.paused;

/**
 * Step 2: the completion check of each due assignment. Returns the IDs that
 * step 3 must not start, whether one completed, or a fatal result.
 */
async function checkCompletions(
  ctx: PassContext,
  rows: AssignmentRow[],
): Promise<
  | { kind: "fatal"; result: PassResult }
  | { kind: "ok"; done: Set<string>; completed: boolean }
> {
  const done = new Set<string>();
  let completed = false;
  for (const row of rows) {
    if (ctx.signal.aborted) break;
    if (!needsCheck(row) || !ctx.schedule.due(row.id)) continue;
    let result;
    try {
      result = await checkAssignmentCompletion({
        config: ctx.input.config,
        deps: ctx.input.deps,
        workflow: ctx.backend("fail"),
        client: ctx.input.client,
        assignment: row,
        runnerName: ctx.input.runnerName,
        acquireLock: ctx.input.acquireLock,
        cleanup: ctx.input.cleanup,
        reportedClosed: ctx.reportedClosed,
        hasIssueWork: ctx.input.hasIssueWork,
        retro: ctx.input.retro,
        log: ctx.log,
        signal: ctx.signal,
      });
    } catch (error) {
      const fatal = fatalConflict(ctx.conflicts, error);
      if (fatal) return { kind: "fatal", result: fatal };
      throw error;
    }
    const fatal = fatalConflict(ctx.conflicts);
    if (fatal) return { kind: "fatal", result: fatal };
    switch (result.kind) {
      case "completed":
        completed = true;
        done.add(row.id);
        ctx.schedule.reset(row.id);
        ctx.log(`completed the assignment of issue #${row.issue}`);
        break;
      case "needs-info":
        done.add(row.id);
        ctx.schedule.reset(row.id);
        ctx.log(
          `issue #${row.issue} is Needs Info: the pull request no longer proves completion`,
        );
        break;
      case "open":
        if (!runnable(row)) later(ctx, row, "is open but cannot start here");
        break;
      case "waiting":
        later(ctx, row, `is waiting: ${result.reason}`);
        break;
      case "lock-held":
        later(ctx, row, "is locked by another Run attempt");
        break;
      case "failed":
        later(ctx, row, `check failed: ${result.error}`);
        break;
      case "hand-back":
        if (ctx.signal.aborted) break;
        done.add(row.id);
        try {
          await handBack(ctx, row, result.reason);
        } catch (error) {
          const fatal = fatalConflict(ctx.conflicts, error);
          if (fatal) return { kind: "fatal", result: fatal };
          later(ctx, row, `hand-back failed: ${errorMessage(error)}`);
        }
        break;
    }
  }
  return { kind: "ok", done, completed };
}

/**
 * The Work source of control-plane mode. One pass is Loop steps 2 to 5:
 * completion checks, own work first, then the next issue. It keeps no file.
 */
export function controlPlaneWorkSource(
  source: ControlPlaneWorkSourceInput,
): WorkSource {
  const input: PassContext["input"] = {
    acquireLock: defaultAcquireLock,
    cleanup: cleanupMergedIssue,
    hasIssueWork: defaultHasIssueWork,
    retro: (issue, end, signal) =>
      runUnattendedRetro(source.config, source.deps, { issue, end, signal }),
    ...source,
  };
  const schedule = assignmentSchedule({
    delay: source.backoff,
    now: source.deps.now,
    random: source.random,
  });
  const reportedClosed = new Set<number>();
  const log = (line: string) =>
    source.deps.output.stderr(`patchmill run: ${line}`);
  return {
    async pass(signal) {
      const conflicts = new Set<string>();
      const ctx: PassContext = {
        input,
        schedule,
        reportedClosed,
        conflicts,
        signal,
        log,
        backend: (outages) =>
          new ControlPlaneWorkflowState({
            client: source.client,
            host: source.deps.host,
            runner: source.runnerName,
            onConflict: (error) => {
              if (error.code !== undefined) conflicts.add(error.code);
            },
            outages:
              outages === "fail"
                ? { kind: "fail" }
                : {
                    kind: "wait",
                    signal,
                    sleep: source.sleep,
                    random: source.random,
                  },
          }),
      };
      try {
        return await pass(ctx);
      } catch (error) {
        const fatal = fatalConflict(conflicts, error);
        if (fatal) return fatal;
        throw error;
      }
    },
  };
}

async function pass(ctx: PassContext): Promise<PassResult> {
  const { client, runnerName } = ctx.input;
  const rows = await client.assignments({ runner: runnerName });
  ctx.schedule.observe(rows);
  const checked = await checkCompletions(ctx, rows);
  if (checked.kind === "fatal") return checked.result;
  if (ctx.signal.aborted) return STOPPING;
  const own = rows.find(
    (row) =>
      runnable(row) &&
      row.issueState === "open" &&
      (row.status === "ready" || row.status === "inProgress") &&
      !checked.done.has(row.id) &&
      ctx.schedule.due(row.id),
  );
  if (own) return startAssignment(ctx, own);
  const next = await client.nextAssignment({
    runner: runnerName,
    mode: "unattended",
  });
  if (next.result === "assigned") {
    ctx.log(`assigned issue #${next.assignment.issue}`);
    return startAssignment(ctx, next.assignment);
  }
  if (checked.completed) return { kind: "worked" };
  return {
    kind: "idle",
    reason: next.result === "none" ? "no eligible issue" : "at capacity",
  };
}
