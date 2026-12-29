import type { OutcomeLabel } from "../kernel/verify.ts";
import {
  eventCatalog,
  nonEmptyString,
  payloadRecord,
  type EventCatalog,
} from "./catalog.ts";
import type {
  RunAttemptFinishedPayload,
  RunAttemptStartedPayload,
  RunnerStartedPayload,
  RunnerStoppedPayload,
} from "./types.ts";
import {
  parseUsageFaultCleared,
  parseUsageFaulted,
  parseUsageRecorded,
} from "./usage-events.ts";

import {
  parseWorkflowRunStarted,
  parseWorkflowStepChanged,
} from "./workflow-events.ts";

const OUTCOME_LABELS: readonly OutcomeLabel[] = [
  "done",
  "needsInfo",
  "inProgress",
];

function parseRunnerStarted(value: unknown): RunnerStartedPayload {
  const payload = payloadRecord(value, ["pid", "host"]);
  const pid = payload.pid;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1)
    throw new Error("pid must be a positive integer");
  return { pid, host: nonEmptyString(payload.host, "host") };
}

function parseRunnerStopped(value: unknown): RunnerStoppedPayload {
  const result = payloadRecord(value, ["result"], ["reason"]).result;
  if (result === "stopped") {
    payloadRecord(value, ["result"]);
    return { result };
  }
  if (result === "fatal") {
    const payload = payloadRecord(value, ["result", "reason"]);
    return { result, reason: nonEmptyString(payload.reason, "reason") };
  }
  throw new Error('result must be "stopped" or "fatal"');
}

function parseRunAttemptStarted(value: unknown): RunAttemptStartedPayload {
  payloadRecord(value, []);
  return {};
}

function parseRunAttemptFinished(value: unknown): RunAttemptFinishedPayload {
  const status = payloadRecord(value, ["status"], ["label"]).status;
  if (status === "completed" || status === "paused") {
    payloadRecord(value, ["status"]);
    return { status };
  }
  if (status === "stopped") {
    const label = payloadRecord(value, ["status", "label"]).label;
    if (!OUTCOME_LABELS.includes(label as OutcomeLabel))
      throw new Error(`label must be one of ${OUTCOME_LABELS.join(", ")}`);
    return { status, label: label as OutcomeLabel };
  }
  throw new Error('status must be "completed", "paused", or "stopped"');
}

const NO_ENVELOPE = { issue: false, runAttemptId: false };
const RUN_ATTEMPT_ENVELOPE = { issue: true, runAttemptId: true };

/** The production event types. Every type is at version 1. */
export const EVENT_CATALOG: EventCatalog = eventCatalog([
  {
    type: "runner.started",
    version: 1,
    oldestVersion: 1,
    envelope: NO_ENVELOPE,
    parse: parseRunnerStarted,
    upcast: {},
  },
  {
    type: "runner.stopped",
    version: 1,
    oldestVersion: 1,
    envelope: NO_ENVELOPE,
    parse: parseRunnerStopped,
    upcast: {},
  },
  {
    type: "run-attempt.started",
    version: 1,
    oldestVersion: 1,
    envelope: RUN_ATTEMPT_ENVELOPE,
    parse: parseRunAttemptStarted,
    upcast: {},
  },
  {
    type: "run-attempt.finished",
    version: 1,
    oldestVersion: 1,
    envelope: RUN_ATTEMPT_ENVELOPE,
    parse: parseRunAttemptFinished,
    upcast: {},
  },
  // Triage and Issue ranking have no Run attempt, so usage needs neither field.
  {
    type: "usage.recorded",
    version: 1,
    oldestVersion: 1,
    envelope: NO_ENVELOPE,
    parse: parseUsageRecorded,
    upcast: {},
  },
  {
    type: "usage.faulted",
    version: 1,
    oldestVersion: 1,
    envelope: NO_ENVELOPE,
    parse: parseUsageFaulted,
    upcast: {},
  },
  {
    type: "usage.fault-cleared",
    version: 1,
    oldestVersion: 1,
    envelope: NO_ENVELOPE,
    parse: parseUsageFaultCleared,
    upcast: {},
  },
  // A workflow can run without an issue.
  {
    type: "workflow-run.started",
    version: 1,
    oldestVersion: 1,
    envelope: NO_ENVELOPE,
    parse: parseWorkflowRunStarted,
    upcast: {},
  },
  {
    type: "workflow-step.changed",
    version: 1,
    oldestVersion: 1,
    envelope: NO_ENVELOPE,
    parse: parseWorkflowStepChanged,
    upcast: {},
  },
]);
