import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Issue, PullRequest, SyncedComment } from "../host/types.ts";
import {
  ControlPlaneStore,
  ControlPlaneStoreError,
  type DownloadBatch,
} from "./store.ts";

const KEY = "github-gh:github.com/o/r";

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-store-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function clock(start = Date.parse("2026-12-04T10:00:00Z")) {
  let at = start;
  return {
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
  };
}

async function openStore(t: TestContext, path?: string) {
  const file = path ?? join(await tempDir(t), "state", "cp.db");
  const time = clock();
  const store = ControlPlaneStore.open({
    path: file,
    repository: KEY,
    now: time.now,
  });
  t.after(() => store.close());
  return { store, file, time };
}

function issue(number: number, overrides: Partial<Issue> = {}): Issue {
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
    ...overrides,
  };
}

function comment(
  n: number,
  id: number,
  overrides: Partial<SyncedComment> = {},
): SyncedComment {
  return {
    issue: n,
    url: `https://github.com/o/r/issues/${n}#issuecomment-${id}`,
    author: "bob",
    body: `Comment ${id}`,
    createdAt: `2026-12-02T00:00:0${id}Z`,
    ...overrides,
  };
}

const pull: PullRequest = {
  number: 9,
  url: "https://github.com/o/r/pull/9",
  state: "open",
  draft: false,
  body: "Closes #1",
  headRepository: "o/r",
  headBranch: "agent/issue-1-x",
  baseBranch: "main",
};

function batch(overrides: Partial<DownloadBatch> = {}): DownloadBatch {
  return {
    full: true,
    startedAt: "2026-12-04T10:00:00.000Z",
    issues: [issue(1), issue(2)],
    comments: [comment(1, 1)],
    pullRequests: [pull],
    ...overrides,
  };
}

function clearDue(file: string) {
  const db = new DatabaseSync(file);
  db.exec("UPDATE triage_lock SET due = 0");
  db.close();
}

test("opens a new database with WAL and schema version 3", async (t) => {
  const { store, file } = await openStore(t);
  assert.equal(store.schemaVersion, 3);
  assert.equal(store.repository, KEY);
  assert.equal(store.triageDue(), false);
  assert.equal(store.healthy(), true);
  const db = new DatabaseSync(file);
  const mode = db.prepare("PRAGMA journal_mode").get() as {
    journal_mode: string;
  };
  db.close();
  assert.equal(mode.journal_mode, "wal");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(join(file, ".."))).mode & 0o777, 0o700);
});

test("a version 2 database migrates to 3 and keeps its status history", async (t) => {
  const { store, file } = await openStore(t);
  store.applyDownload(batch());
  store.appendStatus(1, {
    ifRevision: "0",
    writeId: "w1",
    change: { status: "ready" },
  });
  store.close();
  const db = new DatabaseSync(file);
  db.exec("DROP TABLE assignments");
  db.exec("UPDATE schema_version SET version = 2");
  db.close();
  const reopened = ControlPlaneStore.open({
    path: file,
    repository: KEY,
    now: () => new Date(),
  });
  t.after(() => reopened.close());
  assert.equal(reopened.schemaVersion, 3);
  assert.deepEqual(
    reopened.statusHistory(1)?.map((change) => change.status),
    ["ready"],
  );
  assert.deepEqual(reopened.assignments(), []);
});

test("refuses a database made for another repository", async (t) => {
  const { store, file } = await openStore(t);
  store.close();
  assert.throws(
    () =>
      ControlPlaneStore.open({
        path: file,
        repository: "github-gh:github.com/o/other",
        now: () => new Date(),
      }),
    (error: unknown) =>
      error instanceof ControlPlaneStoreError &&
      error.code === "other-repository",
  );
});

test("refuses an unknown schema version", async (t) => {
  const { store, file } = await openStore(t);
  store.close();
  const db = new DatabaseSync(file);
  db.exec("UPDATE schema_version SET version = 99");
  db.close();
  assert.throws(
    () =>
      ControlPlaneStore.open({
        path: file,
        repository: KEY,
        now: () => new Date(),
      }),
    (error: unknown) =>
      error instanceof ControlPlaneStoreError &&
      error.code === "unknown-schema",
  );
});

test("applyDownload stores issues, comments, and pull requests", async (t) => {
  const { store } = await openStore(t);
  const noUrl = { ...comment(1, 2), url: "" };
  store.applyDownload(batch({ comments: [comment(1, 1), noUrl] }));
  const stored = store.issue(1);
  assert.ok(stored);
  assert.deepEqual(
    stored.comments.map((c) => c.url),
    [comment(1, 1).url],
  );
  assert.deepEqual(store.pullRequests(), [pull]);
  assert.equal(store.syncedAt(), "2026-12-04T10:00:00.000Z");
  assert.deepEqual(store.cursor(), {
    fullSyncAt: "2026-12-04T10:00:00.000Z",
    syncedUpTo: "2026-12-04T10:00:00.000Z",
  });
});

test("applyDownload reports only new or different issues and comments", async (t) => {
  const { store } = await openStore(t);
  assert.deepEqual(store.applyDownload(batch()).changed, [1, 2]);
  assert.deepEqual(store.applyDownload(batch({ full: false })).changed, []);
  assert.deepEqual(
    store.applyDownload(
      batch({
        full: false,
        issues: [],
        comments: [comment(1, 1, { body: "edited" })],
      }),
    ).changed,
    [1],
  );
  assert.deepEqual(
    store.applyDownload(
      batch({
        full: false,
        issues: [issue(2, { title: "New" })],
        comments: [],
      }),
    ).changed,
    [2],
  );
});

test("due flag is set only by a changing download", async (t) => {
  const { store, file } = await openStore(t);
  store.applyDownload(batch());
  assert.equal(store.triageDue(), true);
  clearDue(file);
  store.applyDownload(batch({ full: false }));
  assert.equal(store.triageDue(), false);
  store.applyDownload(batch({ full: false, issues: [issue(3)], comments: [] }));
  assert.equal(store.triageDue(), true);
  clearDue(file);
  store.setTriageDue();
  assert.equal(store.triageDue(), true);
});

test('issue without status is untriaged with revision "0"', async (t) => {
  const { store } = await openStore(t);
  store.applyDownload(batch());
  const stored = store.issue(1);
  assert.equal(stored?.status, "untriaged");
  assert.equal(stored?.revision, "0");
  assert.equal(stored?.statusSince, undefined);
  assert.deepEqual(stored?.questionUrls, []);
  assert.deepEqual(store.statusHistory(1), []);
});

test("appendStatus records and returns a new revision; statusSince is the store time", async (t) => {
  const { store, time, file } = await openStore(t);
  store.applyDownload(batch());
  // A write with a runner needs that runner's active assignment.
  const db = new DatabaseSync(file);
  db.exec(
    "INSERT INTO assignments (id, issue, runner, state, mode, created_at, updated_at) VALUES ('a1', 1, 'local-0', 'active', 'unattended', 'x', 'x')",
  );
  db.close();
  time.advance(60_000);
  const result = store.appendStatus(1, {
    ifRevision: "0",
    writeId: "w1",
    runner: "local-0",
    change: { status: "ready", summary: "Ready", warnings: ["w"] },
  });
  assert.equal(result.kind, "recorded");
  assert.ok(result.kind === "recorded" && result.revision !== "0");
  const stored = store.issue(1);
  assert.equal(stored?.status, "ready");
  assert.equal(stored?.statusSince, "2026-12-04T10:01:00.000Z");
  assert.equal(stored?.revision, (result as { revision: string }).revision);
  assert.deepEqual(store.statusHistory(1), [
    {
      at: "2026-12-04T10:01:00.000Z",
      status: "ready",
      summary: "Ready",
      warnings: ["w"],
      revision: stored?.revision,
      writeId: "w1",
      runner: "local-0",
    },
  ]);
});

test("appendStatus with a stale revision writes nothing", async (t) => {
  const { store } = await openStore(t);
  store.applyDownload(batch());
  const write = (
    ifRevision: string,
    writeId: string,
    status: "ready" | "needsInfo",
  ) => store.appendStatus(1, { ifRevision, writeId, change: { status } });
  const first = write("0", "a", "needsInfo");
  assert.equal(first.kind, "recorded");
  const readByOldWriter = (first as { revision: string }).revision;
  const second = write(readByOldWriter, "b", "ready");
  const third = write(
    (second as { revision: string }).revision,
    "c",
    "needsInfo",
  );
  assert.equal(third.kind, "recorded");
  assert.equal(store.issue(1)?.status, "needsInfo");
  const stale = write(readByOldWriter, "d", "ready");
  assert.deepEqual(stale, {
    kind: "stale",
    revision: (third as { revision: string }).revision,
  });
  assert.equal(store.statusHistory(1)?.length, 3);
  assert.equal(store.issue(1)?.status, "needsInfo");
});

test("appendStatus repeats the latest write ID", async (t) => {
  const { store } = await openStore(t);
  store.applyDownload(batch());
  const write = {
    ifRevision: "0",
    writeId: "w1",
    change: { status: "ready" as const },
  };
  const first = store.appendStatus(1, write);
  const again = store.appendStatus(1, write);
  assert.equal(first.kind, "recorded");
  assert.deepEqual(again, {
    kind: "repeated",
    revision: (first as { revision: string }).revision,
  });
  assert.equal(store.statusHistory(1)?.length, 1);
});

test("appendStatus for an unknown issue is not-found", async (t) => {
  const { store } = await openStore(t);
  assert.deepEqual(
    store.appendStatus(5, {
      ifRevision: "0",
      writeId: "w",
      change: { status: "ready" },
    }),
    { kind: "not-found" },
  );
  assert.equal(store.statusHistory(5), undefined);
});

test("questionUrls lists every recorded question URL", async (t) => {
  const { store } = await openStore(t);
  store.applyDownload(batch());
  const a = store.appendStatus(1, {
    ifRevision: "0",
    writeId: "a",
    change: { status: "needsInfo", questionUrl: "https://q/1" },
  });
  const b = store.appendStatus(1, {
    ifRevision: (a as { revision: string }).revision,
    writeId: "b",
    change: { status: "ready" },
  });
  store.appendStatus(1, {
    ifRevision: (b as { revision: string }).revision,
    writeId: "c",
    change: { status: "needsInfo", questionUrl: "https://q/2" },
  });
  assert.deepEqual(store.issue(1)?.questionUrls, [
    "https://q/1",
    "https://q/2",
  ]);
});

test("dependencies record read, unreadable, and unknown", async (t) => {
  const { store } = await openStore(t);
  store.applyDownload(batch({ issues: [issue(1), issue(2), issue(3)] }));
  store.storeDependencies(
    new Map([
      [1, [{ repository: "o/r", number: 2, state: "open" as const }]],
      [2, "unreadable" as const],
    ]),
  );
  assert.deepEqual(store.issue(1)?.dependencies, [
    { repository: "o/r", number: 2, state: "open" },
  ]);
  assert.equal(store.issue(2)?.dependencies, "unreadable");
  assert.equal(store.issue(3)?.dependencies, "unknown");
  store.storeDependencies(new Map([[1, []]]));
  assert.deepEqual(store.issue(1)?.dependencies, []);
});

test("replaceIssue stores the issue and its links without the due flag", async (t) => {
  const { store } = await openStore(t);
  const stored = store.replaceIssue(
    issue(4, {
      comments: [
        {
          author: "x",
          body: "hi",
          createdAt: "2026-12-02T00:00:00Z",
          url: "https://c/1",
        },
        { author: "x", body: "no url", createdAt: "2026-12-02T00:00:01Z" },
      ],
    }),
    [{ repository: "o/r", number: 1, state: "closed" }],
  );
  assert.equal(stored.number, 4);
  assert.equal(stored.comments.length, 1);
  assert.deepEqual(stored.dependencies, [
    { repository: "o/r", number: 1, state: "closed" },
  ]);
  assert.equal(store.triageDue(), false);
});

test("issues() lists open issues by default and closed ones with all", async (t) => {
  const { store } = await openStore(t);
  store.applyDownload(
    batch({ issues: [issue(2), issue(1, { state: "closed" })], comments: [] }),
  );
  assert.deepEqual(
    store.issues({ state: "open" }).map((i) => i.number),
    [2],
  );
  assert.deepEqual(
    store.issues({ state: "all" }).map((i) => i.number),
    [1, 2],
  );
});

test("a damaged row is skipped and listed", async (t) => {
  const { store, file } = await openStore(t);
  store.applyDownload(batch());
  const db = new DatabaseSync(file);
  db.exec("UPDATE issues SET labels = '{bad' WHERE number = 2");
  db.close();
  assert.deepEqual(
    store.issues({ state: "all" }).map((i) => i.number),
    [1],
  );
  assert.equal(store.issue(2), undefined);
  assert.deepEqual(store.damaged(), [2]);
});

test("full download removes damaged rows the repository did not return", async (t) => {
  const { store, file } = await openStore(t);
  store.applyDownload(batch({ issues: [issue(1), issue(2), issue(3)] }));
  store.appendStatus(3, {
    ifRevision: "0",
    writeId: "w",
    change: { status: "ready" },
  });
  const db = new DatabaseSync(file);
  db.exec("UPDATE issues SET state = 'gone' WHERE number IN (2, 3)");
  db.close();
  assert.deepEqual(store.damaged(), [2, 3]);
  store.applyDownload(batch({ issues: [issue(1), issue(2)] }));
  assert.deepEqual(store.damaged(), []);
  assert.deepEqual(
    store.issues({ state: "all" }).map((i) => i.number),
    [1, 2],
  );
  assert.equal(store.statusHistory(3), undefined);
  const raw = new DatabaseSync(file);
  const rows = raw
    .prepare("SELECT COUNT(*) AS n FROM status_changes WHERE issue = 3")
    .get() as { n: number };
  raw.close();
  assert.equal(rows.n, 1);
});

test("everything survives close and reopen", async (t) => {
  const { store, file } = await openStore(t);
  store.applyDownload(batch());
  store.storeDependencies(new Map([[1, "unreadable" as const]]));
  const write = store.appendStatus(1, {
    ifRevision: "0",
    writeId: "w",
    change: { status: "ready", questionUrl: "https://q" },
  });
  const before = {
    issues: store.issues({ state: "all" }),
    pulls: store.pullRequests(),
    history: store.statusHistory(1),
    cursor: store.cursor(),
    due: store.triageDue(),
  };
  store.close();
  const reopened = ControlPlaneStore.open({
    path: file,
    repository: KEY,
    now: () => new Date(),
  });
  t.after(() => reopened.close());
  assert.deepEqual(
    {
      issues: reopened.issues({ state: "all" }),
      pulls: reopened.pullRequests(),
      history: reopened.statusHistory(1),
      cursor: reopened.cursor(),
      due: reopened.triageDue(),
    },
    before,
  );
  assert.equal(
    reopened.issue(1)?.revision,
    (write as { revision: string }).revision,
  );
});

test("healthy is false after close", async (t) => {
  const { store } = await openStore(t);
  store.close();
  assert.equal(store.healthy(), false);
});
