import { nonEmptyString, payloadRecord } from "./catalog.ts";
import {
  MAX_STEP_NOTE,
  STEP_END_STATUSES,
  STEP_ENDED_BY,
  STEP_GUARD_RESULTS,
  type WorkflowRunStartedPayload,
  type WorkflowStepChangedPayload,
} from "./types.ts";
import { oneOf, optional } from "./usage-events.ts";

export function parseWorkflowRunStarted(
  value: unknown,
): WorkflowRunStartedPayload {
  const payload = payloadRecord(value, [
    "runId",
    "workflow",
    "commit",
    "digest",
  ]);
  return {
    runId: nonEmptyString(payload.runId, "runId"),
    workflow: nonEmptyString(payload.workflow, "workflow"),
    commit: nonEmptyString(payload.commit, "commit"),
    digest: nonEmptyString(payload.digest, "digest"),
  };
}

export function parseWorkflowStepChanged(
  value: unknown,
): WorkflowStepChangedPayload {
  const payload = payloadRecord(
    value,
    ["runId", "step", "visit", "by", "guard"],
    ["exit", "goto", "end", "note"],
  );
  const { visit, note } = payload;
  if (typeof visit !== "number" || !Number.isSafeInteger(visit) || visit < 1)
    throw new Error("visit must be a positive integer");
  if (typeof note === "string" && note.length > MAX_STEP_NOTE)
    throw new Error(`note must have at most ${MAX_STEP_NOTE} characters`);
  if ((payload.goto === undefined) === (payload.end === undefined))
    throw new Error("the payload needs exactly one of goto and end");
  return {
    runId: nonEmptyString(payload.runId, "runId"),
    step: nonEmptyString(payload.step, "step"),
    visit,
    ...optional(payload, "exit"),
    by: oneOf(payload.by, STEP_ENDED_BY, "by"),
    ...optional(payload, "note"),
    guard: oneOf(payload.guard, STEP_GUARD_RESULTS, "guard"),
    ...(payload.goto !== undefined
      ? { goto: nonEmptyString(payload.goto, "goto") }
      : { end: oneOf(payload.end, STEP_END_STATUSES, "end") }),
  };
}
