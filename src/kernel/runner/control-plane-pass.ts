import type { PatchmillConfig } from "../../config/config.ts";
import {
  ControlPlaneError,
  type ControlPlaneClient,
} from "../../control-plane/client.ts";
import {
  MAX_REASON_LENGTH,
  type Assignment,
  type AssignmentRow,
} from "../../control-plane/protocol.ts";
import type { ControlPlaneWorkflowState } from "../control-plane-workflow.ts";
import type { acquireLock } from "../lock.ts";
import type { cleanupMergedIssue } from "../merged-cleanup.ts";
import type { RetroEnd } from "../retro-record.ts";
import type { RunOnceDeps, runOneIssue } from "../run-once.ts";
import type { AssignmentSchedule } from "./assignment-schedule.ts";
import type { BackoffDelay } from "./backoff.ts";
import type { hasIssueWork } from "./issue-work.ts";
import type { PassResult } from "./shell.ts";

export type ControlPlaneWorkSourceInput = {
  config: PatchmillConfig;
  deps: RunOnceDeps;
  runOneIssue: typeof runOneIssue;
  client: ControlPlaneClient;
  runnerName: string;
  /** `run.waitBackoff`. */
  backoff: BackoffDelay;
  random(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  acquireLock?: typeof acquireLock;
  cleanup?: typeof cleanupMergedIssue;
  hasIssueWork?: typeof hasIssueWork;
  retro?: (issue: number, end: RetroEnd, signal: AbortSignal) => Promise<void>;
};

/** Codes that stop the runner for operator action. */
export const FATAL_CONFLICTS = new Set([
  "ownership-conflict",
  "repository-conflict",
]);

export const STOPPING: PassResult = { kind: "idle", reason: "stopping" };

/** An open unattended assignment, not paused, whose issue is Ready or In Progress. */
export function startable(row: AssignmentRow): boolean {
  return (
    row.mode === "unattended" &&
    !row.paused &&
    row.issueState === "open" &&
    (row.status === "ready" || row.status === "inProgress")
  );
}

/** A fatal result for a recorded or thrown fatal conflict, else undefined. */
export function fatalConflict(
  codes: Set<string>,
  error?: unknown,
): PassResult | undefined {
  if (
    error instanceof ControlPlaneError &&
    error.kind === "conflict" &&
    error.code !== undefined
  )
    codes.add(error.code);
  for (const code of FATAL_CONFLICTS)
    if (codes.has(code))
      return { kind: "fatal", reason: `the control plane answered ${code}` };
  return undefined;
}

/** A shared context of one pass. */
export type PassContext = {
  input: Required<
    Pick<
      ControlPlaneWorkSourceInput,
      "acquireLock" | "cleanup" | "hasIssueWork" | "retro"
    >
  > &
    ControlPlaneWorkSourceInput;
  schedule: AssignmentSchedule;
  /** Issues reported as closed without a merge, per runner start. */
  reportedClosed: Set<number>;
  conflicts: Set<string>;
  signal: AbortSignal;
  log(line: string): void;
  /** A workflow backend that sends the runner name and records conflicts. */
  backend(outages: "fail" | "wait"): ControlPlaneWorkflowState;
};

/** Hands an assignment back with the runner's name. */
export async function handBack(
  ctx: PassContext,
  assignment: Pick<Assignment, "id" | "issue">,
  reason: string,
): Promise<void> {
  const { client, runnerName } = ctx.input;
  await client.abandonAssignment(
    assignment.id,
    {
      requester: runnerName,
      runner: runnerName,
      reason: reason.slice(0, MAX_REASON_LENGTH),
    },
    { signal: ctx.signal },
  );
  ctx.schedule.reset(assignment.id);
  ctx.log(`handed back issue #${assignment.issue}: ${reason}`);
}
