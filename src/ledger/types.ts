import type { OutcomeLabel } from "../kernel/verify.ts";

/** The Runner process that records an event. */
export type RunnerIdentity = { name: string; instanceId: string };

export type RunnerStartedPayload = { pid: number; host: string };
export type RunnerStoppedPayload =
  | { result: "stopped" }
  | { result: "fatal"; reason: string };
export type RunAttemptStartedPayload = Record<string, never>;
export type RunAttemptFinishedPayload =
  | { status: "completed" }
  | { status: "paused" }
  | { status: "stopped"; label: OutcomeLabel };

/** The phase of the session that made a usage row. */
export type UsagePhase =
  | "planning"
  | "implementation"
  | "triage"
  | "selection"
  | "retro";

/** One Pi usage row, recorded once. */
export type UsageRecordedPayload = {
  /** The source key, relative to `paths.runsDir`. */
  source: string;
  /** The session file, relative to the source directory. */
  file: string;
  phase: UsagePhase;
  provider?: string;
  model?: string;
  /** Without cache tokens. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Pi's estimate. */
  costUsd: number;
  /** True exactly when `costUsd` is 0. */
  unpriced: boolean;
};

export type UsageFaultReason =
  /** A file or folder cannot be read, or a line is not JSON. */
  | "unreadable"
  /** A usage row, its tokens, cost, or time is not valid. */
  | "invalid-usage"
  /** A usage row has tokens but no cost. */
  | "missing-cost"
  /** An idempotency key exists with other content. */
  | "conflict";

/** A Usage-data fault. */
export type UsageFaultedPayload = {
  source: string;
  reason: UsageFaultReason;
  /** Relative to the source directory. */
  file?: string;
  /** 1-based. */
  line?: number;
  /** A fixed text for the reason; never log content. */
  detail: string;
};

export type UsageFaultClearedPayload = { source: string; faultKey: string };

export const STEP_ENDED_BY = [
  "agent",
  "maintainer",
  "script",
  "unattended",
] as const;
export const STEP_GUARD_RESULTS = ["passed", "none", "skipped"] as const;
export const STEP_END_STATUSES = ["done", "needsInfo", "unsuitable"] as const;
/** The longest note of a `workflow-step.changed` event, in characters. */
export const MAX_STEP_NOTE = 2000;

export type WorkflowRunStartedPayload = {
  runId: string;
  workflow: string;
  /** The base commit that the workflow files come from. */
  commit: string;
  digest: string;
};

/** One Workflow step visit ended, or a maintainer moved the run. */
export type WorkflowStepChangedPayload = {
  runId: string;
  step: string;
  visit: number;
  /** Absent for `patchmill step set`. */
  exit?: string;
  by: (typeof STEP_ENDED_BY)[number];
  note?: string;
  guard: (typeof STEP_GUARD_RESULTS)[number];
} & ({ goto: string } | { end: (typeof STEP_END_STATUSES)[number] });

/** The payload of each event type, at its current version. */
export type LedgerPayloads = {
  "runner.started": RunnerStartedPayload;
  "runner.stopped": RunnerStoppedPayload;
  "run-attempt.started": RunAttemptStartedPayload;
  "run-attempt.finished": RunAttemptFinishedPayload;
  "usage.recorded": UsageRecordedPayload;
  "usage.faulted": UsageFaultedPayload;
  "usage.fault-cleared": UsageFaultClearedPayload;
  "workflow-run.started": WorkflowRunStartedPayload;
  "workflow-step.changed": WorkflowStepChangedPayload;
};

export type LedgerEventType = keyof LedgerPayloads;

type Envelope = {
  idempotencyKey: string;
  /** ISO 8601, as made by `Date.prototype.toISOString`. */
  occurredAt: string;
  runner: RunnerIdentity;
  issue?: number;
  runAttemptId?: string;
  correlationId?: string;
  causationId?: string;
};

/** An event as the caller appends it. The backend assigns the rest. */
export type NewLedgerEvent = {
  [T in LedgerEventType]: Envelope & { type: T; payload: LedgerPayloads[T] };
}[LedgerEventType];

type Recorded = {
  eventId: string;
  position: number;
  schemaVersion: number;
  recordedAt: string;
  ledgerId: string;
};

/** A stored event, read at the current version of its type. */
export type LedgerEvent = {
  [T in LedgerEventType]: Envelope &
    Recorded & { type: T; payload: LedgerPayloads[T] };
}[LedgerEventType];

export type AppendedEvent = { event: LedgerEvent; replayed: boolean };

export type RunnerSummary = {
  name: string;
  instanceId: string;
  /** The `occurredAt` of its latest `runner.started`. */
  startedAt: string;
  /** Present when its latest lifecycle event is `runner.stopped`. */
  stopped?: { at: string; result: "stopped" | "fatal" };
};

export type OpenRunAttempt = {
  issue: number;
  runAttemptId: string;
  runner: RunnerIdentity;
  /** The `occurredAt` of its `run-attempt.started`. */
  startedAt: string;
  position: number;
};

export type LedgerSummary = {
  ledgerId: string;
  /** The head position; 0 when the ledger is empty. */
  position: number;
  /** The latest lifecycle of each runner instance. */
  runners: RunnerSummary[];
  /** Run attempts that started and did not finish. */
  openRunAttempts: OpenRunAttempt[];
};

/**
 * The Event ledger. Positions start at 1 and have no gaps; the backend assigns
 * them. Every failure that callers handle is an `EventLedgerError`.
 */
export interface EventLedger {
  readonly ledgerId: string;
  /** Appends all events in one transaction, or none. One result per input. */
  append(events: readonly NewLedgerEvent[]): Promise<AppendedEvent[]>;
  /** Events after `position`, ascending. The default limit is 500. */
  readAfter(
    position: number,
    options?: { limit?: number },
  ): Promise<LedgerEvent[]>;
  summary(): Promise<LedgerSummary>;
  /** A repeated close resolves and does nothing. */
  close(): Promise<void>;
}

export type EventLedgerErrorCode =
  | "corrupt"
  | "unsupported-ledger"
  | "unsupported-event"
  | "invalid-event"
  | "idempotency-conflict"
  | "closed";

export class EventLedgerError extends Error {
  readonly code: EventLedgerErrorCode;
  /** The ledger file, for errors from a clone-local open. */
  readonly path: string | undefined;

  constructor(
    code: EventLedgerErrorCode,
    message: string,
    options: { path?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? {} : { cause: options.cause });
    this.name = "EventLedgerError";
    this.code = code;
    this.path = options.path;
  }
}

export const DEFAULT_READ_LIMIT = 500;
