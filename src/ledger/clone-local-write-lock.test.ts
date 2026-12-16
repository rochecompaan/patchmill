import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { BUSY_TIMEOUT_MS } from "./clone-local-open.ts";
import { inWriteTransaction } from "./clone-local-write-lock.ts";
import { openCloneLocalLedger } from "./clone-local.ts";
import { EventLedgerError } from "./types.ts";

/**
 * A ledger file with two plain handles: `db` to test, `holder` to lock. The
 * close of `holder` rolls back a transaction that a test left open.
 */
async function setup(t: TestContext): Promise<{
  path: string;
  db: DatabaseSync;
  holder: DatabaseSync;
}> {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-write-lock-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const path = join(dir, "ledger.sqlite");
  await (await openCloneLocalLedger({ path, now: () => new Date() })).close();
  const open = () => {
    const handle = new DatabaseSync(path);
    handle.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    t.after(() => {
      if (handle.isOpen) handle.close();
    });
    return handle;
  };
  return { path, db: open(), holder: open() };
}

function busyTimeout(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA busy_timeout").get()?.timeout);
}

function lockTimeoutMessage(path: string, seconds: string): string {
  return `The Event ledger ${path} stayed locked by another writer for ${seconds} s.`;
}

test("inWriteTransaction: gives up at the deadline", async (t) => {
  const { path, db, holder } = await setup(t);
  holder.exec("BEGIN IMMEDIATE");
  let calls = 0;
  const started = performance.now();
  await assert.rejects(
    inWriteTransaction(
      db,
      { path, checkOpen: () => {}, deadlineMs: 300 },
      () => (calls += 1),
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!(error instanceof EventLedgerError));
      assert.equal(error.message, lockTimeoutMessage(path, "0.3"));
      const cause = error.cause as { errcode?: number };
      assert.equal((cause.errcode ?? 0) & 0xff, 5);
      return true;
    },
  );
  assert.ok(performance.now() - started >= 300);
  assert.equal(calls, 0);
  assert.equal(db.isTransaction, false);
  assert.equal(busyTimeout(db), BUSY_TIMEOUT_MS);
});

test("inWriteTransaction: runs the work after a released lock", async (t) => {
  const { path, db, holder } = await setup(t);
  holder.exec("BEGIN IMMEDIATE");
  const release = setTimeout(() => holder.exec("COMMIT"), 300);
  t.after(() => clearTimeout(release));
  const result = await inWriteTransaction(
    db,
    { path, checkOpen: () => {} },
    () => db.isTransaction,
  );
  assert.equal(result, true);
  assert.equal(db.isTransaction, false);
  assert.equal(busyTimeout(db), BUSY_TIMEOUT_MS);
});

test("inWriteTransaction: a failed work rolls back", async (t) => {
  const { path, db } = await setup(t);
  const boom = new Error("boom");
  await assert.rejects(
    inWriteTransaction(db, { path, checkOpen: () => {} }, () => {
      db.exec("DELETE FROM meta");
      throw boom;
    }),
    (error: unknown) => error === boom,
  );
  assert.equal(db.isTransaction, false);
  assert.equal(busyTimeout(db), BUSY_TIMEOUT_MS);
  assert.equal(
    Number(db.prepare("SELECT COUNT(*) AS n FROM meta").get()?.n),
    1,
  );
});

test("inWriteTransaction: checkOpen stops the wait", async (t) => {
  const { path, db, holder } = await setup(t);
  holder.exec("BEGIN IMMEDIATE");
  const stop = new Error("stop");
  let checks = 0;
  let calls = 0;
  await assert.rejects(
    inWriteTransaction(
      db,
      {
        path,
        checkOpen: () => {
          checks += 1;
          if (checks === 2) throw stop;
        },
      },
      () => (calls += 1),
    ),
    (error: unknown) => error === stop,
  );
  assert.equal(calls, 0);
});

test("inWriteTransaction: close wins over the deadline", async (t) => {
  const { path, db, holder } = await setup(t);
  holder.exec("BEGIN IMMEDIATE");
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  let closed = false;
  const closedError = new Error("closed");
  let calls = 0;
  const call = inWriteTransaction(
    db,
    {
      path,
      checkOpen: () => {
        if (closed) throw closedError;
      },
      deadlineMs: 1000,
    },
    () => (calls += 1),
  );
  // The first try failed; the backoff timer has not fired yet.
  clock = 5000;
  closed = true;
  await assert.rejects(call, (error: unknown) => error === closedError);
  assert.equal(calls, 0);
});

test("inWriteTransaction: no try starts after the deadline", async (t) => {
  const { path, db, holder } = await setup(t);
  holder.exec("BEGIN IMMEDIATE");
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  let calls = 0;
  const call = inWriteTransaction(
    db,
    { path, checkOpen: () => {}, deadlineMs: 1000 },
    () => (calls += 1),
  );
  // The first try failed; the lock is free before the backoff timer fires.
  clock = 5000;
  holder.exec("COMMIT");
  await assert.rejects(call, {
    message: lockTimeoutMessage(path, "1"),
  });
  assert.equal(calls, 0);
  assert.equal(db.isTransaction, false);
});

test("inWriteTransaction: async work is refused and rolled back", async (t) => {
  const { path, db } = await setup(t);
  const asyncWork = async () => {
    db.exec("DELETE FROM meta");
    return 1;
  };
  await assert.rejects(
    // @ts-expect-error -- `work` must be synchronous.
    inWriteTransaction(db, { path, checkOpen: () => {} }, asyncWork),
    /synchronous/,
  );
  assert.equal(db.isTransaction, false);
  assert.equal(
    Number(db.prepare("SELECT COUNT(*) AS n FROM meta").get()?.n),
    1,
  );
});
