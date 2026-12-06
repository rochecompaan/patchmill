import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Issue } from "../host/types.ts";
import { MIGRATIONS } from "./schema.ts";
import { ControlPlaneStore } from "./store.ts";

const KEY = "github-gh:github.com/o/r";
const MINUTE = 60_000;
const START = Date.parse("2026-12-06T10:00:00Z");

async function tempFile(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-lock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "cp.db");
}

async function openStore(t: TestContext, file?: string) {
  const path = file ?? (await tempFile(t));
  let at = START;
  const store = ControlPlaneStore.open({
    path,
    repository: KEY,
    now: () => new Date(at),
  });
  t.after(() => store.close());
  return {
    store,
    path,
    advance: (ms: number) => {
      at += ms;
    },
    iso: (offset = 0) => new Date(at + offset).toISOString(),
  };
}

function issue(number: number): Issue {
  return {
    number,
    title: `Issue ${number}`,
    body: "Body",
    labels: [],
    state: "open",
    url: `https://github.com/o/r/issues/${number}`,
    author: "alice",
    createdAt: "2026-12-01T00:00:00Z",
    comments: [],
  };
}

function poll(store: ControlPlaneStore, numbers: number[]) {
  return store.applyDownload({
    full: false,
    startedAt: new Date(START).toISOString(),
    issues: numbers.map(issue),
    comments: [],
    pullRequests: [],
  });
}

test("a take without the due flag and requireDue true is none", async (t) => {
  const { store } = await openStore(t);
  const result = store.takeTriageLock({
    lockId: "a",
    holder: "alice",
    requireDue: true,
  });
  assert.equal(result.kind, "none");
  assert.equal(result.dueSet, false);
  assert.equal(store.triageLock(), undefined);

  const held = store.takeTriageLock({
    lockId: "a",
    holder: "alice",
    requireDue: false,
  });
  assert.equal(held.kind, "held");
  assert.equal(store.triageDue(), false);
});

test("a poll with changes makes triage due, and a take clears it", async (t) => {
  const { store, iso } = await openStore(t);
  assert.equal(store.triageDue(), false);
  poll(store, [1]);
  assert.equal(store.triageDue(), true);
  const result = store.takeTriageLock({
    lockId: "a",
    holder: "runner-1",
    requireDue: true,
  });
  assert.deepEqual(result, {
    kind: "held",
    holder: "runner-1",
    since: iso(),
    leaseEndsAt: iso(10 * MINUTE),
    dueSet: false,
  });
  assert.equal(store.triageDue(), false);
  assert.deepEqual(store.triageLock(), {
    holder: "runner-1",
    since: iso(),
    leaseEndsAt: iso(10 * MINUTE),
  });
});

test("a second lock ID is busy with the first holder", async (t) => {
  const { store, iso, advance } = await openStore(t);
  const since = iso();
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  advance(MINUTE);
  const result = store.takeTriageLock({
    lockId: "b",
    holder: "bob",
    requireDue: false,
  });
  assert.deepEqual(result, {
    kind: "busy",
    holder: "alice",
    since,
    dueSet: false,
  });
  assert.equal(store.triageLock()?.holder, "alice");
});

test("a retried take with the same lock ID extends the lease", async (t) => {
  const { store, iso, advance } = await openStore(t);
  const since = iso();
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  advance(5 * MINUTE);
  const result = store.takeTriageLock({
    lockId: "a",
    holder: "alice",
    requireDue: false,
  });
  assert.equal(result.kind, "held");
  assert.equal(result.kind === "held" && result.retried, true);
  assert.equal(result.kind === "held" && result.since, since);
  assert.equal(result.kind === "held" && result.leaseEndsAt, iso(10 * MINUTE));
});

test("renew extends the lease; another lock ID is lost", async (t) => {
  const { store, iso, advance } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  advance(9 * MINUTE);
  assert.deepEqual(store.renewTriageLock({ lockId: "a" }), {
    kind: "renewed",
    leaseEndsAt: iso(10 * MINUTE),
    dueSet: false,
  });
  advance(9 * MINUTE);
  assert.equal(store.triageLock()?.holder, "alice");
  assert.equal(store.renewTriageLock({ lockId: "b" }).kind, "lost");
  assert.equal(store.triageLock()?.holder, "alice");
});

test("an ended lease frees the lock and sets the due flag", async (t) => {
  const { store, advance } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  advance(10 * MINUTE);
  assert.equal(store.triageLock(), undefined);
  assert.equal(store.triageDue(), false, "a read changes nothing");
  const taken = store.takeTriageLock({
    lockId: "b",
    holder: "bob",
    requireDue: true,
  });
  assert.equal(taken.kind, "held");
  assert.deepEqual(taken.expired, { holder: "alice" });
  assert.equal(store.triageDue(), false, "the new take clears the flag");
  const renewed = store.renewTriageLock({ lockId: "a" });
  assert.equal(renewed.kind, "lost");
  assert.equal(renewed.expired, undefined);
  assert.equal(store.triageLock()?.holder, "bob");
});

test("an ended lease seen by a renewal sets the due flag", async (t) => {
  const { store, advance } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  advance(11 * MINUTE);
  const result = store.renewTriageLock({ lockId: "a" });
  assert.deepEqual(result, {
    kind: "lost",
    expired: { holder: "alice" },
    dueSet: true,
  });
  assert.equal(store.triageDue(), true);
  assert.equal(
    store.releaseTriageLock({ lockId: "a", finished: true }).kind,
    "lost",
  );
});

test("dueSet is true only when the flag changes from clear to set", async (t) => {
  const { store } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  assert.deepEqual(store.releaseTriageLock({ lockId: "a", finished: false }), {
    kind: "released",
    holder: "alice",
    dueSet: true,
  });
  store.takeTriageLock({ lockId: "b", holder: "bob", requireDue: false });
  poll(store, [1]);
  assert.equal(store.triageDue(), true);
  assert.deepEqual(store.releaseTriageLock({ lockId: "b", finished: false }), {
    kind: "released",
    holder: "bob",
    dueSet: false,
  });
});

test("a release with finished false sets the due flag", async (t) => {
  const { store } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  store.releaseTriageLock({ lockId: "a", finished: false });
  assert.equal(store.triageDue(), true);
  assert.equal(store.triageLock(), undefined);
});

test("a finished release keeps a due flag that a poll set during the hold", async (t) => {
  const { store } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  poll(store, [1]);
  const result = store.releaseTriageLock({ lockId: "a", finished: true });
  assert.equal(result.kind, "released");
  assert.equal(store.triageDue(), true);

  store.takeTriageLock({ lockId: "b", holder: "bob", requireDue: true });
  store.releaseTriageLock({ lockId: "b", finished: true });
  assert.equal(store.triageDue(), false);
});

test("a release with an old lock ID is lost", async (t) => {
  const { store } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  store.releaseTriageLock({ lockId: "a", finished: true });
  store.takeTriageLock({ lockId: "b", holder: "bob", requireDue: false });
  assert.equal(
    store.releaseTriageLock({ lockId: "a", finished: true }).kind,
    "lost",
  );
  assert.equal(store.triageLock()?.holder, "bob");
});

test("a forced release sets the due flag and reports the holder", async (t) => {
  const { store } = await openStore(t);
  store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: false });
  assert.deepEqual(store.forceReleaseTriageLock(), {
    kind: "released",
    holder: "alice",
    dueSet: true,
  });
  assert.equal(store.triageDue(), true);
  assert.equal(store.triageLock(), undefined);
  assert.equal(store.renewTriageLock({ lockId: "a" }).kind, "lost");
});

test("a forced release of a free lock is free and keeps the due flag", async (t) => {
  const { store } = await openStore(t);
  assert.deepEqual(store.forceReleaseTriageLock(), {
    kind: "free",
    dueSet: false,
  });
  assert.equal(store.triageDue(), false);
});

test("the lock survives closing and reopening the database", async (t) => {
  const first = await openStore(t);
  first.store.takeTriageLock({
    lockId: "a",
    holder: "alice",
    requireDue: false,
  });
  const before = first.store.triageLock();
  first.store.close();
  const second = await openStore(t, first.path);
  assert.deepEqual(second.store.triageLock(), before);
  assert.equal(second.store.renewTriageLock({ lockId: "a" }).kind, "renewed");
});

test("a version 1 database migrates to version 2 with the lock free", async (t) => {
  const path = await tempFile(t);
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  db.exec("INSERT INTO schema_version (version) VALUES (1)");
  db.exec(MIGRATIONS[0]!);
  db.prepare("INSERT INTO meta (key, value) VALUES ('repository', ?)").run(KEY);
  db.exec("UPDATE triage_lock SET due = 1");
  db.close();

  const { store } = await openStore(t, path);
  assert.equal(store.schemaVersion, 2);
  assert.equal(store.triageDue(), true);
  assert.equal(store.triageLock(), undefined);
  assert.equal(
    store.takeTriageLock({ lockId: "a", holder: "alice", requireDue: true })
      .kind,
    "held",
  );
});

test("the lease length can be set when the store opens", async (t) => {
  const path = await tempFile(t);
  const store = ControlPlaneStore.open({
    path,
    repository: KEY,
    now: () => new Date(START),
    triageLeaseMs: 1_000,
  });
  t.after(() => store.close());
  const result = store.takeTriageLock({
    lockId: "a",
    holder: "alice",
    requireDue: false,
  });
  assert.equal(
    result.kind === "held" && result.leaseEndsAt,
    new Date(START + 1_000).toISOString(),
  );
});
