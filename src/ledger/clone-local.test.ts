import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import { eventLedgerContract } from "../../test-support/event-ledger-contract.ts";
import { eventCatalog, type EventCatalog } from "./catalog.ts";
import { openCloneLocalLedger } from "./clone-local.ts";
import {
  EventLedgerError,
  type AppendedEvent,
  type EventLedgerErrorCode,
  type NewLedgerEvent,
} from "./types.ts";

const now = () => new Date("2026-12-12T10:00:00.000Z");

async function tempDir(t: TestContext): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-ledger-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

eventLedgerContract("clone-local", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  return {
    open: (catalog?: EventCatalog) =>
      openCloneLocalLedger({ path, now, ...(catalog ? { catalog } : {}) }),
    async corrupt() {
      const handle = await fs.open(path, "r+");
      try {
        await handle.write(Buffer.alloc(100, 0xff), 0, 100, 0);
      } finally {
        await handle.close();
      }
    },
  };
});

async function rejectsWith(
  promise: Promise<unknown>,
  code: EventLedgerErrorCode,
  path?: string,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof EventLedgerError, String(error));
    assert.equal(error.code, code, error.message);
    if (path !== undefined) assert.equal(error.path, path);
    return true;
  });
}

function sqliteFile(path: string, sql: string): void {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
}

test("clone-local: fails closed on files that are not ledgers", async (t) => {
  const dir = await tempDir(t);
  const cases: {
    name: string;
    make(path: string): Promise<void>;
    code: EventLedgerErrorCode;
    noWal: boolean;
  }[] = [
    {
      name: "text",
      make: (path) => fs.writeFile(path, "not a database\n"),
      code: "corrupt",
      noWal: true,
    },
    {
      name: "empty",
      make: (path) => fs.writeFile(path, ""),
      code: "corrupt",
      noWal: true,
    },
    {
      name: "other",
      make: async (path) =>
        sqliteFile(path, "CREATE TABLE notes (id INTEGER PRIMARY KEY)"),
      code: "corrupt",
      noWal: false,
    },
    {
      name: "newer",
      make: async (path) => {
        const ledger = await openCloneLocalLedger({ path, now });
        await ledger.close();
        sqliteFile(path, "PRAGMA user_version = 99");
      },
      code: "unsupported-ledger",
      noWal: false,
    },
  ];
  for (const item of cases) {
    const path = join(dir, `${item.name}.sqlite`);
    await item.make(path);
    const before = await fs.readFile(path);
    await rejectsWith(openCloneLocalLedger({ path, now }), item.code, path);
    assert.deepEqual(await fs.readFile(path), before, item.name);
    if (item.noWal)
      await assert.rejects(fs.stat(`${path}-wal`), { code: "ENOENT" });
  }
});

test("clone-local: a newer schema wins over missing tables", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  sqliteFile(path, "PRAGMA user_version = 99");
  await rejectsWith(
    openCloneLocalLedger({ path, now }),
    "unsupported-ledger",
    path,
  );
});

test("clone-local: creates a missing ledger once", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "nested", "ledger.sqlite");
  const created: { path: string; ledgerId: string }[] = [];
  const open = () =>
    openCloneLocalLedger({
      path,
      now,
      onCreate: (item) => created.push(item),
    });
  const [first, second] = await Promise.all([open(), open()]);
  t.after(() => Promise.all([first.close(), second.close()]));
  assert.equal(first.ledgerId, second.ledgerId);
  assert.deepEqual(created, [{ path, ledgerId: first.ledgerId }]);
  const files = await fs.readdir(join(dir, "nested"));
  assert.deepEqual(
    files.filter((name) => name.endsWith(".tmp")),
    [],
  );
  assert.equal((await fs.stat(join(dir, "nested"))).mode & 0o777, 0o700);
});

test("clone-local: ignores a leftover temporary file", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "ledger.sqlite");
  await fs.writeFile(`${path}.0b7c5d8e-1111-4222-8333-444455556666.tmp`, "x");
  const ledger = await openCloneLocalLedger({ path, now });
  t.after(() => ledger.close());
  assert.deepEqual(await ledger.readAfter(0), []);
});

test("clone-local: rejects calls after close", async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-ledger-"));
  try {
    const ledger = await openCloneLocalLedger({
      path: join(dir, "ledger.sqlite"),
      now,
    });
    await ledger.close();
    await rejectsWith(ledger.append([]), "closed");
    await rejectsWith(ledger.readAfter(0), "closed");
    await rejectsWith(ledger.summary(), "closed");
    await ledger.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("clone-local: fails closed on a version 1 file with another schema", async (t) => {
  const dir = await tempDir(t);
  const meta =
    "CREATE TABLE meta (id INTEGER PRIMARY KEY, ledger_id TEXT NOT NULL);";
  const events = (position: string, tail = "") =>
    `${meta} CREATE TABLE events (position INTEGER ${position},
        event_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
        type TEXT NOT NULL, schema_version INTEGER NOT NULL,
        occurred_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
        runner_name TEXT NOT NULL, runner_instance_id TEXT NOT NULL,
        issue INTEGER, run_attempt_id TEXT, correlation_id TEXT,
        causation_id TEXT, payload TEXT NOT NULL${tail});`;
  const schemas = {
    columns: `${meta} CREATE TABLE events (position INTEGER PRIMARY KEY);`,
    unique: events("PRIMARY KEY"),
    "composite key": events(
      "NOT NULL",
      ", UNIQUE (event_id), UNIQUE (idempotency_key), PRIMARY KEY (position, event_id)",
    ),
    "partial unique": `${events("PRIMARY KEY", ", UNIQUE (event_id)")}
      CREATE UNIQUE INDEX events_key ON events (idempotency_key)
        WHERE type <> 'x';`,
  };
  for (const [name, schema] of Object.entries(schemas)) {
    const path = join(dir, `${name}.sqlite`);
    sqliteFile(
      path,
      `${schema} INSERT INTO meta (id, ledger_id) VALUES (1, 'x');
       PRAGMA user_version = 1;`,
    );
    const before = await fs.readFile(path);
    await rejectsWith(openCloneLocalLedger({ path, now }), "corrupt", path);
    assert.deepEqual(await fs.readFile(path), before, name);
  }
});

test("clone-local: a new ledger is complete when it is published", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "ledger.sqlite");
  const copy = join(dir, "copy.sqlite");
  let published: { header: Buffer; wal: boolean } | undefined;
  const ledger = await openCloneLocalLedger({
    path,
    now,
    // Runs after the link and before the checked open touches the file.
    onCreate() {
      copyFileSync(path, copy);
      published = {
        header: readFileSync(path).subarray(0, 100),
        wal: existsSync(`${path}-wal`),
      };
    },
  });
  await ledger.close();
  assert.ok(published);
  // Bytes 18 and 19 are 2 in a WAL-mode database.
  assert.deepEqual([published.header[18], published.header[19]], [2, 2]);
  assert.equal(published.wal, false);
  // The main file alone holds the schema, the version, and the ledger ID.
  const alone = await openCloneLocalLedger({ path: copy, now });
  t.after(() => alone.close());
  assert.equal(alone.ledgerId, ledger.ledgerId);
  assert.deepEqual(await alone.readAfter(0), []);
});

test("clone-local: a rollback-mode ledger switches to WAL after its checks", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  await (await openCloneLocalLedger({ path, now })).close();
  sqliteFile(path, "PRAGMA journal_mode = DELETE");
  const ledger = await openCloneLocalLedger({ path, now });
  await ledger.close();
  const header = await fs.readFile(path);
  assert.deepEqual([header[18], header[19]], [2, 2]);
});

test(
  "clone-local: an unreadable ledger is not called corrupt",
  { skip: process.getuid?.() === 0 ? "root can read any file" : false },
  async (t) => {
    const path = join(await tempDir(t), "ledger.sqlite");
    await (await openCloneLocalLedger({ path, now })).close();
    await fs.chmod(path, 0o000);
    await assert.rejects(
      openCloneLocalLedger({ path, now }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.ok(!(error instanceof EventLedgerError), error.message);
        assert.ok(error.message.includes(path), error.message);
        return true;
      },
    );
  },
);

test("clone-local: a dangling link is not followed into a new file", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "ledger.sqlite");
  const target = join(dir, "elsewhere.sqlite");
  await fs.symlink(target, path);
  await assert.rejects(
    openCloneLocalLedger({ path, now }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!(error instanceof EventLedgerError), error.message);
      return true;
    },
  );
  await assert.rejects(fs.lstat(target), { code: "ENOENT" });
});

test("clone-local: concurrent writers keep positions and summaries consistent", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const reader = await openCloneLocalLedger({ path, now });
  t.after(() => reader.close());
  const workers = ["w1", "w2"].map(
    (prefix) =>
      new Worker(
        new URL("../../test-support/ledger-append-worker.ts", import.meta.url),
        { workerData: { path, prefix, count: 100 } },
      ),
  );
  const done = Promise.all(
    workers.map(
      (worker) =>
        new Promise<void>((resolve, reject) => {
          worker.once("error", reject);
          worker.once("exit", (code) =>
            code === 0 ? resolve() : reject(new Error(`exit ${code}`)),
          );
        }),
    ),
  );
  let running = true;
  void done.finally(() => (running = false)).catch(() => {});
  const summaries: { position: number; open: string[] }[] = [];
  while (running) {
    const summary = await reader.summary();
    summaries.push({
      position: summary.position,
      open: summary.openRunAttempts.map((open) => open.runAttemptId).sort(),
    });
    await new Promise((resolve) => setImmediate(resolve));
  }
  await done;
  const events = await reader.readAfter(0, { limit: 1000 });
  assert.deepEqual(
    events.map((event) => event.position),
    Array.from({ length: 400 }, (_, i) => i + 1),
  );
  for (const summary of summaries) {
    const open = new Set<string>();
    for (const event of events.slice(0, summary.position))
      if (event.type === "run-attempt.started") open.add(event.runAttemptId!);
      else open.delete(event.runAttemptId!);
    assert.deepEqual(summary.open, [...open].sort(), `at ${summary.position}`);
  }
});

test("clone-local: concurrent first opens all succeed", async (t) => {
  const dir = await tempDir(t);
  const workers = Array.from(
    { length: 4 },
    () =>
      new Worker(
        new URL("../../test-support/ledger-open-worker.ts", import.meta.url),
        { workerData: { dir, count: 100 } },
      ),
  );
  await Promise.all(
    workers.map(
      (worker) =>
        new Promise<void>((resolve, reject) => {
          worker.once("error", reject);
          worker.once("exit", (code) =>
            code === 0 ? resolve() : reject(new Error(`exit ${code}`)),
          );
        }),
    ),
  );
});

/** A plain connection on `path` that holds the SQLite write lock. */
function holdWriteLock(t: TestContext, path: string): DatabaseSync {
  const holder = new DatabaseSync(path);
  holder.exec("BEGIN IMMEDIATE");
  t.after(() => {
    if (holder.isOpen) holder.close();
  });
  return holder;
}

function startedEvent(key: string): NewLedgerEvent {
  return {
    type: "run-attempt.started",
    occurredAt: now().toISOString(),
    runner: { name: "test", instanceId: "test" },
    issue: 1,
    runAttemptId: key,
    payload: {},
    idempotencyKey: key,
  };
}

test("clone-local: append waits for a write lock held past the old busy timeout", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const ledger = await openCloneLocalLedger({ path, now });
  t.after(() => ledger.close());
  const holder = holdWriteLock(t, path);
  const release = setTimeout(() => holder.exec("COMMIT"), 5500);
  t.after(() => clearTimeout(release));
  const started = performance.now();
  const [appended] = await ledger.append([startedEvent("a")]);
  assert.equal(appended?.event.position, 1);
  assert.ok(performance.now() - started >= 5400);
});

test("clone-local: appends on one handle keep call order while they wait", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const ledger = await openCloneLocalLedger({ path, now });
  t.after(() => ledger.close());
  const holder = holdWriteLock(t, path);
  const a = ledger.append([startedEvent("a")]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const b = rejectsWith(
    ledger.append([{ ...startedEvent("b"), type: "no-such-type" }]),
    "invalid-event",
  );
  // In one turn: `a` cannot resume here, so without the queue `c` wins.
  holder.exec("COMMIT");
  const c = ledger.append([startedEvent("c")]);
  const [[first], , [last]] = await Promise.all([a, b, c]);
  assert.equal(first?.event.position, 1);
  assert.equal(last?.event.position, 2);
});

test("clone-local: close during the wait rejects the append", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const ledger = await openCloneLocalLedger({ path, now });
  const holder = holdWriteLock(t, path);
  const rejected = rejectsWith(ledger.append([startedEvent("a")]), "closed");
  await new Promise((resolve) => setTimeout(resolve, 50));
  await ledger.close();
  holder.exec("COMMIT");
  await rejected;
  const reopened = await openCloneLocalLedger({ path, now });
  t.after(() => reopened.close());
  assert.equal((await reopened.summary()).position, 0);
});

test("clone-local: append takes the batch when it is called", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const ledger = await openCloneLocalLedger({ path, now });
  t.after(() => ledger.close());
  const holder = holdWriteLock(t, path);
  const event = startedEvent("a");
  const batch = [event];
  const appended = ledger.append(batch);
  // The caller reuses its array and event while the append waits.
  batch.length = 0;
  event.idempotencyKey = "changed";
  event.runner.name = "changed";
  holder.exec("COMMIT");
  const [result] = await appended;
  assert.equal(result?.event.position, 1);
  assert.equal(result?.event.idempotencyKey, "a");
  assert.equal(result?.event.runner.name, "test");
  const [stored] = await ledger.readAfter(0);
  assert.equal(stored?.idempotencyKey, "a");
  assert.equal(stored?.runner.name, "test");
});

test("clone-local: an append made while an append reads its input goes after it", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const ledger = await openCloneLocalLedger({ path, now });
  t.after(() => ledger.close());
  let inner: Promise<AppendedEvent[]> | undefined;
  const event = startedEvent("outer");
  Object.defineProperty(event, "idempotencyKey", {
    get() {
      inner ??= ledger.append([startedEvent("inner")]);
      return "outer";
    },
  });
  const [outer] = await ledger.append([event]);
  assert.ok(inner);
  const [nested] = await inner;
  assert.equal(outer?.event.position, 1);
  assert.equal(nested?.event.position, 2);
});

test("clone-local: a payload that is JSON but cannot be cloned is stored", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const catalog = eventCatalog([
    {
      type: "test.proxy",
      version: 1,
      oldestVersion: 1,
      envelope: { issue: false, runAttemptId: false },
      parse: (payload) => new Proxy({ ...(payload as object) }, {}),
      upcast: {},
    },
  ]);
  const ledger = await openCloneLocalLedger({ path, now, catalog });
  t.after(() => ledger.close());
  const [appended] = await ledger.append([
    { ...startedEvent("proxy"), type: "test.proxy", payload: { a: 1 } },
  ]);
  assert.equal(appended?.event.position, 1);
  const [stored] = await ledger.readAfter(0);
  assert.deepEqual(stored?.payload, { a: 1 });
});

/** A payload class whose stored JSON form differs from its own fields. */
class Point {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
  toJSON(): { wireValue: number } {
    return { wireValue: this.value };
  }
}

test("clone-local: a payload whose JSON form differs keeps its catalog form and replays", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const catalog = eventCatalog([
    {
      type: "test.point",
      version: 1,
      oldestVersion: 1,
      envelope: { issue: false, runAttemptId: false },
      parse: (payload) => {
        const record = payload as { value?: number; wireValue?: number };
        return new Point(record.value ?? record.wireValue ?? 0);
      },
      upcast: {},
    },
  ]);
  const ledger = await openCloneLocalLedger({ path, now, catalog });
  t.after(() => ledger.close());
  const event = {
    ...startedEvent("point"),
    type: "test.point",
    payload: { value: 3 },
  };
  const [first] = await ledger.append([event]);
  assert.ok(first?.event.payload instanceof Point);
  const [stored] = await ledger.readAfter(0);
  assert.ok(stored?.payload instanceof Point);
  assert.equal(stored.payload.value, 3);
  const [again] = await ledger.append([event]);
  assert.equal(again?.replayed, true);
  assert.equal(again?.event.position, 1);
});

test("clone-local: an append on a closed ledger does not read its input", async (t) => {
  const path = join(await tempDir(t), "ledger.sqlite");
  const ledger = await openCloneLocalLedger({ path, now });
  await ledger.close();
  let reads = 0;
  const event = startedEvent("closed");
  Object.defineProperty(event, "payload", {
    get() {
      reads += 1;
      return {};
    },
  });
  await rejectsWith(ledger.append([event]), "closed");
  assert.equal(reads, 0);
});
