import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { eventLedgerContract } from "../../test-support/event-ledger-contract.ts";
import type { EventCatalog } from "./catalog.ts";
import { openCloneLocalLedger } from "./clone-local.ts";
import { EventLedgerError, type EventLedgerErrorCode } from "./types.ts";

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
