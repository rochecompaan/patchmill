import type { DatabaseSync } from "node:sqlite";

/** How long a take or a renewal keeps the triage lock: 10 minutes. */
export const TRIAGE_LEASE_MS = 600_000;

/** Set when the operation first ended a lease that had run out. */
type Expired = { expired?: { holder: string } };
/** True when the operation changed the due flag from clear to set. */
type DueSet = { dueSet: boolean };

export type TriageLockState = {
  holder: string;
  since: string;
  leaseEndsAt: string;
};
export type TakeTriageLockResult = (
  | ({ kind: "held"; retried?: true } & TriageLockState)
  | { kind: "busy"; holder: string; since: string }
  | { kind: "none" }
) &
  Expired &
  DueSet;
export type RenewTriageLockResult = (
  | { kind: "renewed"; leaseEndsAt: string }
  | { kind: "lost" }
) &
  Expired &
  DueSet;
export type ReleaseTriageLockResult = (
  | { kind: "released"; holder: string }
  | { kind: "lost" }
) &
  Expired &
  DueSet;
export type ForceReleaseTriageLockResult = (
  | { kind: "released"; holder: string }
  | { kind: "free" }
) &
  Expired &
  DueSet;

/** The store's clock and lease length for one lock operation. */
export type LockContext = { now: Date; leaseMs: number };

type LockRow = {
  due: number;
  lock_id: string | null;
  holder: string | null;
  taken_at: string | null;
  lease_ends_at: string | null;
};
type HeldRow = LockRow & {
  lock_id: string;
  holder: string;
  taken_at: string;
  lease_ends_at: string;
};

const FREE =
  "UPDATE triage_lock SET lock_id = NULL, holder = NULL, taken_at = NULL, lease_ends_at = NULL WHERE id = 1";
const SET_DUE = "UPDATE triage_lock SET due = 1 WHERE id = 1";

function readRow(db: DatabaseSync): LockRow {
  return db
    .prepare(
      "SELECT due, lock_id, holder, taken_at, lease_ends_at FROM triage_lock WHERE id = 1",
    )
    .get() as LockRow;
}

function isHeld(row: LockRow): row is HeldRow {
  return (
    row.lock_id !== null &&
    row.holder !== null &&
    row.taken_at !== null &&
    row.lease_ends_at !== null
  );
}

function leaseEnded(row: HeldRow, now: Date): boolean {
  return Date.parse(row.lease_ends_at) <= now.getTime();
}

function leaseEnd({ now, leaseMs }: LockContext): string {
  return new Date(now.getTime() + leaseMs).toISOString();
}

/**
 * Runs one lock operation: ends an expired lease first, then runs `fn`, and
 * reports whether the due flag changed from clear to set.
 */
function operate<T extends { kind: string }>(
  db: DatabaseSync,
  now: Date,
  fn: (row: LockRow) => T,
): T & Expired & DueSet {
  let row = readRow(db);
  const wasDue = row.due === 1;
  let expired: Expired["expired"];
  if (isHeld(row) && leaseEnded(row, now)) {
    expired = { holder: row.holder };
    db.exec(FREE);
    db.exec(SET_DUE);
    row = readRow(db);
  }
  const result = fn(row);
  const isDue = readRow(db).due === 1;
  return {
    ...result,
    ...(expired ? { expired } : {}),
    dueSet: !wasDue && isDue,
  };
}

export function takeTriageLock(
  db: DatabaseSync,
  context: LockContext,
  input: { lockId: string; holder: string; requireDue: boolean },
): TakeTriageLockResult {
  return operate(
    db,
    context.now,
    (
      row,
    ):
      | ({ kind: "held"; retried?: true } & TriageLockState)
      | { kind: "busy"; holder: string; since: string }
      | { kind: "none" } => {
      const leaseEndsAt = leaseEnd(context);
      if (isHeld(row)) {
        if (row.lock_id !== input.lockId)
          return { kind: "busy", holder: row.holder, since: row.taken_at };
        db.prepare("UPDATE triage_lock SET lease_ends_at = ? WHERE id = 1").run(
          leaseEndsAt,
        );
        return {
          kind: "held",
          retried: true,
          holder: row.holder,
          since: row.taken_at,
          leaseEndsAt,
        };
      }
      if (input.requireDue && row.due !== 1) return { kind: "none" };
      const since = context.now.toISOString();
      db.prepare(
        "UPDATE triage_lock SET due = 0, lock_id = ?, holder = ?, taken_at = ?, lease_ends_at = ? WHERE id = 1",
      ).run(input.lockId, input.holder, since, leaseEndsAt);
      return { kind: "held", holder: input.holder, since, leaseEndsAt };
    },
  );
}

export function renewTriageLock(
  db: DatabaseSync,
  context: LockContext,
  input: { lockId: string },
): RenewTriageLockResult {
  return operate(
    db,
    context.now,
    (row): { kind: "renewed"; leaseEndsAt: string } | { kind: "lost" } => {
      if (!isHeld(row) || row.lock_id !== input.lockId) return { kind: "lost" };
      const leaseEndsAt = leaseEnd(context);
      db.prepare("UPDATE triage_lock SET lease_ends_at = ? WHERE id = 1").run(
        leaseEndsAt,
      );
      return { kind: "renewed", leaseEndsAt };
    },
  );
}

export function releaseTriageLock(
  db: DatabaseSync,
  context: LockContext,
  input: { lockId: string; finished: boolean },
): ReleaseTriageLockResult {
  return operate(
    db,
    context.now,
    (row): { kind: "released"; holder: string } | { kind: "lost" } => {
      if (!isHeld(row) || row.lock_id !== input.lockId) return { kind: "lost" };
      db.exec(FREE);
      if (!input.finished) db.exec(SET_DUE);
      return { kind: "released", holder: row.holder };
    },
  );
}

export function forceReleaseTriageLock(
  db: DatabaseSync,
  context: LockContext,
): ForceReleaseTriageLockResult {
  return operate(
    db,
    context.now,
    (row): { kind: "released"; holder: string } | { kind: "free" } => {
      if (!isHeld(row)) return { kind: "free" };
      db.exec(FREE);
      db.exec(SET_DUE);
      return { kind: "released", holder: row.holder };
    },
  );
}

/** The current holder, or undefined when no lease is running. Reads only. */
export function readTriageLock(
  db: DatabaseSync,
  now: Date,
): TriageLockState | undefined {
  const row = readRow(db);
  if (!isHeld(row) || leaseEnded(row, now)) return undefined;
  return {
    holder: row.holder,
    since: row.taken_at,
    leaseEndsAt: row.lease_ends_at,
  };
}
