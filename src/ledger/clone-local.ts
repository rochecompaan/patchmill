import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  replayFingerprint,
  upcastStored,
  validateNewEvent,
  type EventCatalog,
} from "./catalog.ts";
import {
  createLedgerIfMissing,
  isDamage,
  openCheckedLedger,
} from "./clone-local-open.ts";
import { inWriteTransaction } from "./clone-local-write-lock.ts";
import { EVENT_CATALOG } from "./events.ts";
import {
  DEFAULT_READ_LIMIT,
  EventLedgerError,
  type AppendedEvent,
  type EventLedger,
  type LedgerEvent,
  type LedgerSummary,
  type NewLedgerEvent,
  type OpenRunAttempt,
  type RunnerSummary,
} from "./types.ts";

export type CloneLocalLedgerInput = {
  path: string;
  now: () => Date;
  /** `EVENT_CATALOG` by default. */
  catalog?: EventCatalog;
  /** Called once, only by the open that created the file. */
  onCreate?: (created: { path: string; ledgerId: string }) => void;
};

type EventRow = {
  position: number;
  event_id: string;
  idempotency_key: string;
  type: string;
  schema_version: number;
  occurred_at: string;
  recorded_at: string;
  runner_name: string;
  runner_instance_id: string;
  issue: number | null;
  run_attempt_id: string | null;
  correlation_id: string | null;
  causation_id: string | null;
  payload: string;
};

/** A validated new event and its catalog schema version. */
type ValidEvent = { event: NewLedgerEvent; version: number };

/**
 * A validated event, taken when `append` is called. The stored JSON and the
 * replay fingerprint are fixed then, so later changes by the caller cannot
 * reach the ledger. `event` keeps the catalog form for the result.
 */
type QueuedEvent = ValidEvent & { payloadJson: string; fingerprint: string };

function capture(valid: ValidEvent): QueuedEvent {
  return {
    ...valid,
    payloadJson: JSON.stringify(valid.event.payload),
    fingerprint: replayFingerprint(valid.event),
  };
}

const LIFECYCLE_TYPES = [
  "runner.started",
  "runner.stopped",
  "run-attempt.started",
  "run-attempt.finished",
];

/** Run attempt IDs are unique per issue, not across the ledger. */
function attemptKey(event: LedgerEvent): string {
  return JSON.stringify([event.issue, event.runAttemptId]);
}

/**
 * Opens the clone-local Event ledger at `path`, and creates it when the path
 * does not exist. A corrupt or unsupported file rejects the open and stays
 * unchanged.
 */
export async function openCloneLocalLedger(
  input: CloneLocalLedgerInput,
): Promise<EventLedger> {
  const createdId = await createLedgerIfMissing(input.path);
  if (createdId !== undefined)
    input.onCreate?.({ path: input.path, ledgerId: createdId });
  const { db, ledgerId } = await openCheckedLedger(input.path);
  return new CloneLocalLedger(
    db,
    ledgerId,
    input.path,
    input.now,
    input.catalog ?? EVENT_CATALOG,
  );
}

class CloneLocalLedger implements EventLedger {
  readonly ledgerId: string;
  readonly #db: DatabaseSync;
  readonly #path: string;
  readonly #now: () => Date;
  readonly #catalog: EventCatalog;
  #closed = false;
  /** Settles when the last queued append settles; holds no result. */
  #appendChain: Promise<void> = Promise.resolve();

  constructor(
    db: DatabaseSync,
    ledgerId: string,
    path: string,
    now: () => Date,
    catalog: EventCatalog,
  ) {
    this.#db = db;
    this.ledgerId = ledgerId;
    this.#path = path;
    this.#now = now;
    this.#catalog = catalog;
  }

  /**
   * Appends run one at a time per handle, in call order. Each starts after
   * the previous one settles, also when the previous one failed.
   */
  append(events: readonly NewLedgerEvent[]): Promise<AppendedEvent[]> {
    // A closed handle reads no input.
    if (this.#closed) return this.#guardAsync(async () => []);
    // Take the queue slot before the input is read: a getter or a catalog
    // parser can call `append` again, and that call must go after this one.
    const previous = this.#appendChain;
    let settle!: () => void;
    this.#appendChain = new Promise<void>((resolve) => (settle = resolve));
    // Capture the batch now: the caller can reuse its objects while the
    // append waits. A validation error waits for its turn, too.
    let batch: QueuedEvent[] | undefined;
    let invalid: unknown;
    try {
      batch = events.map((event) =>
        capture(validateNewEvent(this.#catalog, event)),
      );
    } catch (error) {
      invalid = error;
    }
    const result = previous.then(() =>
      this.#guardAsync(() => {
        if (batch === undefined) throw invalid;
        return this.#appendNow(batch);
      }),
    );
    void result.then(settle, settle);
    return result;
  }

  async #appendNow(batch: QueuedEvent[]): Promise<AppendedEvent[]> {
    if (batch.length === 0) return [];
    const checkOpen = () => this.#checkOpen();
    return inWriteTransaction(this.#db, { path: this.#path, checkOpen }, () =>
      this.#appendInTransaction(batch),
    );
  }

  #appendInTransaction(batch: QueuedEvent[]): AppendedEvent[] {
    const db = this.#db;
    const find = db.prepare("SELECT * FROM events WHERE idempotency_key = ?");
    const insert = db.prepare(
      `INSERT INTO events (position, event_id, idempotency_key, type,
        schema_version, occurred_at, recorded_at, runner_name,
        runner_instance_id, issue, run_attempt_id, correlation_id,
        causation_id, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let head = this.#head();
    const recordedAt = this.#now().toISOString();
    return batch.map(({ event, version, payloadJson, fingerprint }) => {
      const key = event.idempotencyKey;
      // The lookup also sees rows that this transaction inserted, so a key
      // repeated inside the batch replays the same way as across batches.
      const row = find.get(key) as EventRow | undefined;
      if (row) {
        const stored = this.#toEvent(row);
        if (replayFingerprint(stored) !== fingerprint)
          throw new EventLedgerError(
            "idempotency-conflict",
            `The idempotency key ${key} already holds other content (position ${stored.position}).`,
          );
        return { event: stored, replayed: true };
      }
      head += 1;
      const appended = {
        ...event,
        eventId: randomUUID(),
        position: head,
        schemaVersion: version,
        recordedAt,
        ledgerId: this.ledgerId,
      } as LedgerEvent;
      const values: SQLInputValue[] = [
        appended.position,
        appended.eventId,
        key,
        appended.type,
        version,
        appended.occurredAt,
        recordedAt,
        appended.runner.name,
        appended.runner.instanceId,
        appended.issue ?? null,
        appended.runAttemptId ?? null,
        appended.correlationId ?? null,
        appended.causationId ?? null,
        payloadJson,
      ];
      insert.run(...values);
      return { event: appended, replayed: false };
    });
  }

  async readAfter(
    position: number,
    options: { limit?: number } = {},
  ): Promise<LedgerEvent[]> {
    const limit = options.limit ?? DEFAULT_READ_LIMIT;
    if (!Number.isSafeInteger(position) || position < 0)
      throw new RangeError("The position must be a non-negative integer.");
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("The limit must be a positive integer.");
    return this.#guard(() =>
      (
        this.#db
          .prepare(
            "SELECT * FROM events WHERE position > ? ORDER BY position LIMIT ?",
          )
          .all(position, limit) as EventRow[]
      ).map((row) => this.#toEvent(row)),
    );
  }

  async summary(): Promise<LedgerSummary> {
    return this.#guard(() => {
      // Read the head first and stay at or below it. Positions commit in
      // order, so the rows up to the head are complete even when another
      // handle appends between the two statements.
      const head = this.#head();
      const rows = this.#db
        .prepare(
          `SELECT * FROM events
           WHERE position <= ? AND type IN (${LIFECYCLE_TYPES.map(() => "?").join(", ")})
           ORDER BY position`,
        )
        .all(head, ...LIFECYCLE_TYPES) as EventRow[];
      const runners = new Map<string, RunnerSummary>();
      const attempts = new Map<string, OpenRunAttempt>();
      for (const row of rows) {
        const event = this.#toEvent(row);
        const runnerKey = JSON.stringify([
          event.runner.name,
          event.runner.instanceId,
        ]);
        switch (event.type) {
          case "runner.started":
            runners.delete(runnerKey);
            runners.set(runnerKey, {
              name: event.runner.name,
              instanceId: event.runner.instanceId,
              startedAt: event.occurredAt,
            });
            break;
          case "runner.stopped": {
            const runner = runners.get(runnerKey);
            if (runner)
              runner.stopped = {
                at: event.occurredAt,
                result: event.payload.result,
              };
            break;
          }
          case "run-attempt.started":
            attempts.set(attemptKey(event), {
              issue: event.issue!,
              runAttemptId: event.runAttemptId!,
              runner: event.runner,
              startedAt: event.occurredAt,
              position: event.position,
            });
            break;
          case "run-attempt.finished":
            attempts.delete(attemptKey(event));
            break;
        }
      }
      return {
        ledgerId: this.ledgerId,
        position: head,
        runners: [...runners.values()],
        openRunAttempts: [...attempts.values()],
      };
    });
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
  }

  #head(): number {
    const row = this.#db
      .prepare("SELECT COALESCE(MAX(position), 0) AS head FROM events")
      .get();
    return Number(row?.head);
  }

  #toEvent(row: EventRow): LedgerEvent {
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload);
    } catch (error) {
      throw new EventLedgerError(
        "corrupt",
        `The payload at position ${row.position} is not JSON.`,
        { path: this.#path, cause: error },
      );
    }
    const current = upcastStored(
      this.#catalog,
      row.type,
      row.schema_version,
      payload,
    );
    const event = {
      type: row.type,
      payload: current.payload,
      idempotencyKey: row.idempotency_key,
      occurredAt: row.occurred_at,
      runner: { name: row.runner_name, instanceId: row.runner_instance_id },
      ...(row.issue !== null ? { issue: row.issue } : {}),
      ...(row.run_attempt_id !== null
        ? { runAttemptId: row.run_attempt_id }
        : {}),
      ...(row.correlation_id !== null
        ? { correlationId: row.correlation_id }
        : {}),
      ...(row.causation_id !== null ? { causationId: row.causation_id } : {}),
      eventId: row.event_id,
      position: row.position,
      schemaVersion: current.version,
      recordedAt: row.recorded_at,
      ledgerId: this.ledgerId,
    };
    // The catalog decides the type set; test catalogs add types of their own.
    return event as LedgerEvent;
  }

  /** Runs `work` on an open handle and maps SQLite damage to `corrupt`. */
  #guard<T>(work: () => T): T {
    this.#checkOpen();
    try {
      return work();
    } catch (error) {
      throw this.#mapDamage(error);
    }
  }

  /** `#guard` for async work; awaits inside the `try`. */
  async #guardAsync<T>(work: () => Promise<T>): Promise<T> {
    this.#checkOpen();
    try {
      return await work();
    } catch (error) {
      throw this.#mapDamage(error);
    }
  }

  #checkOpen(): void {
    if (this.#closed)
      throw new EventLedgerError("closed", "The Event ledger is closed.");
  }

  /** SQLite damage becomes `corrupt`; other errors stay unchanged. */
  #mapDamage(error: unknown): unknown {
    if (!(error instanceof EventLedgerError) && isDamage(error))
      return new EventLedgerError(
        "corrupt",
        `SQLite reports damage in the Event ledger: ${(error as Error).message}`,
        { path: this.#path, cause: error },
      );
    return error;
  }
}
