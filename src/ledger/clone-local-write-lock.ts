import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { BUSY_TIMEOUT_MS, isBusy } from "./clone-local-open.ts";

/** The total time that an append tries to get the write lock. */
export const WRITE_LOCK_DEADLINE_MS = 60_000;

/** A result that is not a promise, so `work` cannot yield in a transaction. */
type Synchronous<T> = T extends PromiseLike<unknown> ? never : T;

const FIRST_STEP_MS = 5;
const MAX_STEP_MS = 100;

/**
 * Runs `work` in one `BEGIN IMMEDIATE` transaction on `db`. While another
 * connection holds the write lock, waits with jittered backoff and tries
 * again until `deadlineMs` has passed. `work` is synchronous. It runs in the
 * same turn as the successful `BEGIN IMMEDIATE`, then the helper commits.
 *
 * The wait awaits timers, so the event loop stays free. SQLite's own busy
 * handler would block the thread for the whole wait.
 */
export async function inWriteTransaction<T>(
  db: DatabaseSync,
  input: {
    path: string;
    /** Throws when the caller can no longer use `db`, for example after close. */
    checkOpen: () => void;
    deadlineMs?: number;
  },
  work: () => Synchronous<T>,
): Promise<T> {
  const deadlineMs = input.deadlineMs ?? WRITE_LOCK_DEADLINE_MS;
  const started = performance.now();
  let step = FIRST_STEP_MS;
  input.checkOpen();
  for (;;) {
    let busy: unknown;
    try {
      beginImmediate(db);
    } catch (error) {
      if (!isBusy(error)) throw error;
      busy = error;
    }
    if (busy === undefined) return runAndCommit(db, work);
    const left = deadlineMs - (performance.now() - started);
    const wait = Math.min(step / 2 + Math.random() * (step / 2), left);
    await delay(Math.max(0, wait));
    step = Math.min(step * 2, MAX_STEP_MS);
    // A close during the wait gives its own error, also past the deadline.
    input.checkOpen();
    if (performance.now() - started >= deadlineMs)
      throw new Error(
        `The Event ledger ${input.path} stayed locked by another writer for ${String(deadlineMs / 1000)} s.`,
        { cause: busy },
      );
  }
}

/** Tries `BEGIN IMMEDIATE` once, without SQLite's blocking busy handler. */
function beginImmediate(db: DatabaseSync): void {
  db.exec("PRAGMA busy_timeout = 0");
  try {
    db.exec("BEGIN IMMEDIATE");
  } finally {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  }
}

function runAndCommit<T>(db: DatabaseSync, work: () => T): T {
  try {
    const result = work();
    // The type refuses async work; this also catches an `any` callback.
    if (typeof (result as { then?: unknown } | null)?.then === "function")
      throw new Error("The write transaction work must be synchronous.");
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
