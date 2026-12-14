import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Issue, IssueDependency } from "../host/types.ts";
import { ControlPlaneStore, type DependencyRead } from "./store.ts";

const KEY = "github-gh:github.com/o/r";

async function tempFile(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-assign-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "cp.db");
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
    createdAt: `2026-12-01T00:00:${String(number).padStart(2, "0")}Z`,
    comments: [],
    ...overrides,
  };
}

function open(t: TestContext, file: string, max?: number) {
  let at = Date.parse("2026-12-04T10:00:00Z");
  const store = ControlPlaneStore.open({
    path: file,
    repository: KEY,
    // Each read of the clock moves it, so creation times differ.
    now: () => new Date((at += 1000)),
    ...(max !== undefined ? { maxAssignmentsPerRunner: max } : {}),
  });
  t.after(() => store.close());
  return store;
}

let writes = 0;
function setStatus(
  store: ControlPlaneStore,
  n: number,
  status: "ready" | "inProgress" | "done" | "needsInfo",
) {
  const result = store.appendStatus(n, {
    ifRevision: store.issue(n)!.revision,
    writeId: `seed-${writes++}`,
    change: { status },
  });
  assert.equal(result.kind, "recorded");
}

/** Stores issues as `ready` with read dependency links (none by default). */
function seed(
  store: ControlPlaneStore,
  issues: Issue[],
  dependencies: Map<number, DependencyRead> = new Map(),
) {
  store.applyDownload({
    full: true,
    startedAt: "2026-12-04T09:00:00.000Z",
    issues,
    comments: [],
    pullRequests: [],
  });
  const reads = new Map<number, DependencyRead>();
  for (const { number } of issues)
    reads.set(number, dependencies.get(number) ?? []);
  store.storeDependencies(reads);
  for (const { number } of issues) setStatus(store, number, "ready");
}

async function setup(t: TestContext, count = 3, max?: number) {
  const file = await tempFile(t);
  const store = open(t, file, max);
  seed(
    store,
    Array.from({ length: count }, (_, i) => issue(i + 1)),
  );
  return { store, file };
}

function assign(store: ControlPlaneStore, runner = "a", mode = "unattended") {
  const result = store.nextAssignment({
    runner,
    mode: mode as "unattended" | "interactive",
  });
  assert.equal(result.kind, "assigned");
  return result.kind === "assigned" ? result : assert.fail();
}

test("two store instances on one file get different issues", async (t) => {
  const { store, file } = await setup(t, 2);
  const other = open(t, file);
  const first = assign(store, "a");
  const second = assign(other, "b");
  assert.notEqual(first.issue.number, second.issue.number);
  const db = new DatabaseSync(file);
  const rows = db
    .prepare("SELECT issue, runner FROM assignments ORDER BY issue")
    .all();
  db.close();
  assert.equal(rows.length, 2);
});

test("at-capacity counts unattended, interactive, and paused assignments", async (t) => {
  const { store } = await setup(t, 4, 2);
  const first = assign(store, "a", "unattended");
  assign(store, "a", "interactive");
  store.pauseAssignment({ id: first.assignment.id, requester: "op" });
  assert.deepEqual(store.nextAssignment({ runner: "a", mode: "unattended" }), {
    kind: "at-capacity",
  });
  assert.equal(assign(store, "b").issue.number, 3);
});

test("selection takes the oldest ready issue and skips ineligible issues", async (t) => {
  const file = await tempFile(t);
  const store = open(t, file);
  const dep = (
    repository: string,
    state: "open" | "closed",
  ): IssueDependency[] => [{ repository, number: 99, state }];
  seed(
    store,
    [
      issue(1),
      issue(2),
      issue(3),
      issue(4),
      issue(5),
      issue(6),
      issue(7, { createdAt: "2026-11-01T00:00:00Z" }),
      issue(8, { createdAt: "2026-11-01T00:00:00Z" }),
      issue(9),
    ],
    new Map<number, DependencyRead>([
      [2, dep("o/r", "open")],
      [3, dep("o/other", "closed")],
      [4, "unreadable"],
      [9, dep("O/R", "closed")],
    ]),
  );
  // 5: dependency state unknown.
  const db = new DatabaseSync(file);
  db.exec("UPDATE issues SET dependency_state = 'unknown' WHERE number = 5");
  db.close();
  setStatus(store, 6, "inProgress");
  // Ties by createdAt go to the lower number.
  assert.equal(assign(store).issue.number, 7);
  assert.equal(assign(store).issue.number, 8);
  // 7 is active; complete 8 so it is never chosen again.
  const eight = store.assignments({ runner: "a" }).find((a) => a.issue === 8)!;
  store.completeAssignment({ id: eight.id, runner: "a" });
  assert.equal(assign(store, "b").issue.number, 1);
  assert.equal(assign(store, "b").issue.number, 9);
  assert.deepEqual(store.nextAssignment({ runner: "c", mode: "unattended" }), {
    kind: "none",
  });
});

test("a closed issue is not selected", async (t) => {
  const file = await tempFile(t);
  const store = open(t, file);
  seed(store, [issue(1)]);
  store.replaceIssue(issue(1, { state: "closed" }));
  assert.deepEqual(store.nextAssignment({ runner: "a", mode: "unattended" }), {
    kind: "none",
  });
});

test("the assignment has the requested mode and next appends inProgress with the runner", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment, issue: assigned } = assign(store, "r1", "interactive");
  assert.equal(assignment.mode, "interactive");
  assert.equal(assignment.state, "active");
  assert.equal(assignment.paused, false);
  assert.equal(assigned.status, "inProgress");
  const last = store.statusHistory(1)!.at(-1)!;
  assert.equal(last.status, "inProgress");
  assert.equal(last.runner, "r1");
});

test("two active assignments for one issue are impossible", async (t) => {
  const { store, file } = await setup(t, 1);
  assign(store);
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  assert.throws(() =>
    db.exec(
      "INSERT INTO assignments (id, issue, runner, state, mode, created_at, updated_at) VALUES ('x', 1, 'b', 'active', 'unattended', 'x', 'x')",
    ),
  );
});

test("complete is idempotent for the owner and checks owner and state", async (t) => {
  const { store } = await setup(t, 2);
  const { assignment } = assign(store, "a");
  const first = store.completeAssignment({ id: assignment.id, runner: "a" });
  assert.equal(first.kind === "ok" && first.changed, true);
  assert.equal(first.kind === "ok" && first.assignment.state, "completed");
  const again = store.completeAssignment({ id: assignment.id, runner: "a" });
  assert.equal(again.kind === "ok" && again.changed, false);
  assert.deepEqual(
    again.kind === "ok" && again.assignment,
    first.kind === "ok" && first.assignment,
  );
  assert.deepEqual(
    store.completeAssignment({ id: assignment.id, runner: "b" }),
    {
      kind: "ownership-conflict",
      runner: "a",
    },
  );
  const other = assign(store, "a").assignment;
  store.abandonAssignment({ id: other.id, requester: "op", reason: "no" });
  assert.deepEqual(store.completeAssignment({ id: other.id, runner: "a" }), {
    kind: "lifecycle-conflict",
    state: "abandoned",
  });
  assert.deepEqual(
    store.completeAssignment({
      id: "00000000-0000-4000-8000-000000000000",
      runner: "a",
    }),
    { kind: "not-found" },
  );
});

test("abandon appends ready with the reason and frees the issue for another runner", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  const result = store.abandonAssignment({
    id: assignment.id,
    requester: "op",
    reason: "Wrong runner",
  });
  assert.equal(result.kind, "ok");
  const abandoned = result.kind === "ok" ? result.assignment : assert.fail();
  assert.equal(abandoned.state, "abandoned");
  assert.equal(abandoned.abandonedBy, "op");
  assert.equal(abandoned.abandonReason, "Wrong runner");
  const last = store.statusHistory(1)!.at(-1)!;
  assert.equal(last.status, "ready");
  assert.equal(last.summary, "Wrong runner");
  assert.equal(last.runner, undefined);
  assert.equal(assign(store, "b").issue.number, 1);
  // A second abandon returns the stored record; the reason does not change.
  const again = store.abandonAssignment({
    id: assignment.id,
    requester: "op2",
    reason: "Other",
  });
  assert.equal(again.kind === "ok" && again.changed, false);
  assert.equal(
    again.kind === "ok" && again.assignment.abandonReason,
    "Wrong runner",
  );
  assert.equal(
    store.statusHistory(1)!.filter((c) => c.status === "ready").length,
    2,
  );
});

test("abandon of a completed record is lifecycle-conflict", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  store.completeAssignment({ id: assignment.id, runner: "a" });
  assert.deepEqual(
    store.abandonAssignment({
      id: assignment.id,
      requester: "op",
      reason: "x",
    }),
    { kind: "lifecycle-conflict", state: "completed" },
  );
});

test("hand-back by another runner is ownership-conflict and changes nothing", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  const before = store.statusHistory(1);
  assert.deepEqual(
    store.handBack({
      id: assignment.id,
      runner: "b",
      reason: "x",
      issue: issue(1, { title: "Changed" }),
    }),
    { kind: "ownership-conflict", runner: "a" },
  );
  assert.deepEqual(store.statusHistory(1), before);
  assert.equal(store.issue(1)?.title, "Issue 1");
  assert.equal(store.assignment(assignment.id)?.state, "active");
});

test("hand-back stores the fresh issue copy in the same transaction and records the runner", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  const result = store.handBack({
    id: assignment.id,
    runner: "a",
    reason: "Issue #1 closed before work started.",
    issue: issue(1, { title: "New title", state: "closed" }),
  });
  assert.equal(result.kind === "ok" && result.assignment.state, "abandoned");
  const stored = store.issue(1)!;
  assert.equal(stored.title, "New title");
  assert.equal(stored.state, "closed");
  const last = store.statusHistory(1)!.at(-1)!;
  assert.equal(last.status, "ready");
  assert.equal(last.runner, "a");
  assert.equal(last.summary, "Issue #1 closed before work started.");
  // A closed issue is not assigned again.
  assert.deepEqual(store.nextAssignment({ runner: "b", mode: "unattended" }), {
    kind: "none",
  });
  // A retry returns the stored record without a second status change.
  const count = store.statusHistory(1)!.length;
  const again = store.handBack({
    id: assignment.id,
    runner: "a",
    reason: "again",
    issue: issue(1),
  });
  assert.equal(again.kind === "ok" && again.changed, false);
  assert.equal(store.statusHistory(1)!.length, count);
  assert.equal(store.issue(1)!.title, "New title");
});

test("hand-back of a completed assignment is lifecycle-conflict and stores nothing", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  store.completeAssignment({ id: assignment.id, runner: "a" });
  const before = store.statusHistory(1);
  assert.deepEqual(
    store.handBack({
      id: assignment.id,
      runner: "a",
      reason: "x",
      issue: issue(1, { title: "Changed" }),
    }),
    { kind: "lifecycle-conflict", state: "completed" },
  );
  assert.equal(store.issue(1)?.title, "Issue 1");
  assert.deepEqual(store.statusHistory(1), before);
});

test("pause and resume are idempotent and keep ownership", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  const paused = store.pauseAssignment({ id: assignment.id, requester: "op" });
  assert.equal(paused.kind === "ok" && paused.changed, true);
  assert.equal(paused.kind === "ok" && paused.assignment.paused, true);
  const again = store.pauseAssignment({ id: assignment.id, requester: "op" });
  assert.equal(again.kind === "ok" && again.changed, false);
  const resumed = store.resumeAssignment({
    id: assignment.id,
    requester: "op",
  });
  assert.equal(resumed.kind === "ok" && resumed.assignment.paused, false);
  assert.equal(resumed.kind === "ok" && resumed.assignment.runner, "a");
  const twice = store.resumeAssignment({ id: assignment.id, requester: "op" });
  assert.equal(twice.kind === "ok" && twice.changed, false);
  store.completeAssignment({ id: assignment.id, runner: "a" });
  assert.deepEqual(
    store.pauseAssignment({ id: assignment.id, requester: "op" }),
    {
      kind: "lifecycle-conflict",
      state: "completed",
    },
  );
  assert.deepEqual(
    store.resumeAssignment({ id: assignment.id, requester: "op" }),
    { kind: "lifecycle-conflict", state: "completed" },
  );
});

test("a status write from a non-owning runner fails without change", async (t) => {
  const { store } = await setup(t, 1);
  assign(store, "a");
  const before = store.statusHistory(1);
  const revision = store.issue(1)!.revision;
  assert.deepEqual(
    store.appendStatus(1, {
      ifRevision: revision,
      writeId: "w-b",
      runner: "b",
      change: { status: "done" },
    }),
    { kind: "ownership-conflict", runner: "a" },
  );
  assert.deepEqual(store.statusHistory(1), before);
  // A write without a runner, as from triage, is not checked.
  assert.equal(
    store.appendStatus(1, {
      ifRevision: revision,
      writeId: "w-triage",
      change: { status: "needsInfo" },
    }).kind,
    "recorded",
  );
});

test("after an abandonment, the old runner's write with its old revision is ownership-conflict, not stale", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  const revision = store.issue(1)!.revision;
  store.abandonAssignment({ id: assignment.id, requester: "op", reason: "x" });
  assert.deepEqual(
    store.appendStatus(1, {
      ifRevision: revision,
      writeId: "w-old",
      runner: "a",
      change: { status: "done" },
    }),
    { kind: "ownership-conflict" },
  );
});

test("assignment(id) reads an abandoned record", async (t) => {
  const { store } = await setup(t, 1);
  const { assignment } = assign(store, "a");
  store.abandonAssignment({ id: assignment.id, requester: "op", reason: "x" });
  assert.equal(store.assignment(assignment.id)?.state, "abandoned");
  assert.equal(store.assignment("missing"), undefined);
});

test("assignments are ordered by runner and creation time, with issue fields", async (t) => {
  const { store } = await setup(t, 4);
  const b1 = assign(store, "b").assignment;
  const a1 = assign(store, "a").assignment;
  const b2 = assign(store, "b").assignment;
  const a2 = assign(store, "a").assignment;
  assert.deepEqual(
    store.assignments().map((row) => row.id),
    [a1.id, a2.id, b1.id, b2.id],
  );
  assert.deepEqual(
    store.assignments({ runner: "b" }).map((row) => row.id),
    [b1.id, b2.id],
  );
  const row = store.assignments({ runner: "b" })[0]!;
  assert.equal(row.title, "Issue 1");
  assert.equal(row.status, "inProgress");
  assert.equal(row.issueState, "open");
});

test("a damaged issue copy keeps its stored state in the assignment list", async (t) => {
  const { store, file } = await setup(t, 1);
  assign(store, "a");
  const db = new DatabaseSync(file);
  db.prepare(
    "UPDATE issues SET state = 'closed', labels = 'not json' WHERE number = 1",
  ).run();
  db.close();
  const [row] = store.assignments();
  assert.equal(row?.issueState, "closed");
  assert.equal(row?.title, "Issue 1");
  assert.equal(row?.status, "inProgress");
});

test("everything survives close and reopen", async (t) => {
  const { store, file } = await setup(t, 3);
  const a = assign(store, "a").assignment;
  const b = assign(store, "b").assignment;
  store.pauseAssignment({ id: b.id, requester: "op" });
  const c = assign(store, "a").assignment;
  store.abandonAssignment({ id: c.id, requester: "op", reason: "x" });
  const rows = store.assignments();
  const history = [1, 2, 3].map((n) => store.statusHistory(n));
  store.close();
  const reopened = open(t, file);
  assert.deepEqual(reopened.assignments(), rows);
  assert.deepEqual(
    [1, 2, 3].map((n) => reopened.statusHistory(n)),
    history,
  );
  assert.equal(reopened.assignment(c.id)?.state, "abandoned");
  assert.equal(reopened.assignment(a.id)?.state, "active");
});

test("issue selection finds earlier assignments with an index, not a scan", async (t) => {
  const { file } = await setup(t, 1);
  const db = new DatabaseSync(file);
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT 1 FROM issues i WHERE NOT EXISTS
         (SELECT 1 FROM assignments a WHERE a.issue = i.number
          AND a.state IN ('active', 'completed'))`,
    )
    .all() as { detail: string }[];
  db.close();
  const details = plan.map((row) => row.detail);
  assert.ok(
    details.some((detail) => /SEARCH a USING .*INDEX/.test(detail)),
    details.join("\n"),
  );
});

test("a hand-back with the copy of another issue changes nothing", async (t) => {
  const { store } = await setup(t, 2);
  const { assignment } = assign(store, "a");
  const before = store.statusHistory(assignment.issue);
  assert.throws(() =>
    store.handBack({
      id: assignment.id,
      runner: "a",
      reason: "x",
      issue: issue(assignment.issue + 1),
    }),
  );
  assert.equal(store.assignment(assignment.id)?.state, "active");
  assert.deepEqual(store.statusHistory(assignment.issue), before);
});
