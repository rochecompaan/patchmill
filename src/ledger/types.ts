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

/** The payload of each event type, at its current version. */
export type LedgerPayloads = {
  "runner.started": RunnerStartedPayload;
  "runner.stopped": RunnerStoppedPayload;
  "run-attempt.started": RunAttemptStartedPayload;
  "run-attempt.finished": RunAttemptFinishedPayload;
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
