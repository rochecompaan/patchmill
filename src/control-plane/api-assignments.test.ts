import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Issue } from "../host/types.ts";
import { startControlPlaneApi } from "./api-server.ts";
import { ControlPlaneError, createControlPlaneClient } from "./client.ts";
import { DownloadError, type FetchedIssue } from "./issue-download.ts";
import { ControlPlaneStore } from "./store.ts";

const KEY = "github-gh:github.com/o/r";
const TOKEN = "t0ken-for-assignments";
const UNKNOWN = "00000000-0000-4000-8000-000000000000";

function issue(number: number, overrides: Partial<Issue> = {}): Issue {
  return {
    number,
    title: `Issue ${number}`,
    body: "",
    labels: [],
    state: "open",
    url: `https://github.com/o/r/issues/${number}`,
    author: "alice",
    createdAt: `2026-12-01T00:00:0${number}Z`,
    comments: [],
    ...overrides,
  };
}

async function setup(t: TestContext, count = 3) {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-assign-api-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let at = Date.parse("2026-12-04T10:00:00Z");
  const store = ControlPlaneStore.open({
    path: join(dir, "cp.db"),
    repository: KEY,
    now: () => new Date((at += 1000)),
  });
  t.after(() => store.close());
  const issues = Array.from({ length: count }, (_, i) => issue(i + 1));
  store.applyDownload({
    full: true,
    startedAt: "2026-12-04T09:00:00.000Z",
    issues,
    comments: [],
    pullRequests: [],
  });
  store.storeDependencies(new Map(issues.map((i) => [i.number, []])));
  for (const { number } of issues)
    store.appendStatus(number, {
      ifRevision: store.issue(number)!.revision,
      writeId: `seed-${number}`,
      change: { status: "ready" },
    });
  const fetches: number[] = [];
  const download = {
    fetchResult: undefined as
      | ((n: number) => Promise<FetchedIssue>)
      | undefined,
    syncIssue: async (n: number) => store.replaceIssue(issue(n)),
    fetchIssue: async (n: number) => {
      fetches.push(n);
      if (download.fetchResult) return download.fetchResult(n);
      return { issue: issue(n, { title: "fresh" }), dependencies: [] };
    },
  };
  const lines: string[] = [];
  const api = await startControlPlaneApi({
    host: "127.0.0.1",
    port: 0,
    token: TOKEN,
    store,
    download,
    log: (entry) => lines.push(JSON.stringify(entry)),
  });
  t.after(() => api.close());
  const client = createControlPlaneClient({
    url: api.url,
    token: TOKEN,
    repository: KEY,
  });
  const call = (
    method: string,
    path: string,
    body?: Record<string, unknown>,
    token: string | null = TOKEN,
  ) =>
    fetch(`${api.url}${path}`, {
      method,
      headers: {
        ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined
        ? { body: JSON.stringify({ repository: KEY, ...body }) }
        : {}),
    });
  return { store, client, call, lines, fetches, download };
}

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

async function rejectsWith(promise: Promise<unknown>, expected: string) {
  await assert.rejects(
    promise,
    (error: unknown) =>
      error instanceof ControlPlaneError &&
      error.kind === (expected === "not-found" ? "not-found" : "conflict") &&
      error.code === expected,
  );
}

test("next assigns, then reports none and at-capacity", async (t) => {
  const { client, lines } = await setup(t, 4);
  const first = await client.nextAssignment({
    runner: "a",
    mode: "unattended",
  });
  assert.equal(first.result, "assigned");
  if (first.result !== "assigned") return;
  assert.equal(first.issue.number, 1);
  assert.equal(first.issue.status, "inProgress");
  assert.equal("dependencies" in first.issue, false);
  assert.equal(first.assignment.runner, "a");
  assert.equal(first.assignment.mode, "unattended");
  await client.nextAssignment({ runner: "a", mode: "interactive" });
  await client.nextAssignment({ runner: "a", mode: "unattended" });
  assert.deepEqual(
    await client.nextAssignment({ runner: "a", mode: "unattended" }),
    { result: "at-capacity" },
  );
  await client.nextAssignment({ runner: "b", mode: "unattended" });
  assert.deepEqual(
    await client.nextAssignment({ runner: "b", mode: "unattended" }),
    { result: "none" },
  );
  assert.ok(
    lines.some((l) => l.includes('"op":"assign"') && l.includes("at-capacity")),
  );
  assert.ok(
    lines.some(
      (l) => l.includes('"op":"assign"') && l.includes('"result":"none"'),
    ),
  );
  assert.equal(
    lines.some((l) => l.includes(TOKEN)),
    false,
  );
});

test("two next requests at once get different issues", async (t) => {
  const { client } = await setup(t, 2);
  let release: () => void = () => {};
  const barrier = new Promise<void>((resolve) => (release = resolve));
  const ask = async (runner: string) => {
    await barrier;
    return client.nextAssignment({ runner, mode: "unattended" });
  };
  const both = Promise.all([ask("a"), ask("b")]);
  release();
  const [a, b] = await both;
  assert.ok(a.result === "assigned" && b.result === "assigned");
  if (a.result === "assigned" && b.result === "assigned")
    assert.notEqual(a.issue.number, b.issue.number);
});

test("list returns active rows ordered by runner, with issue fields", async (t) => {
  const { client } = await setup(t, 3);
  await client.nextAssignment({ runner: "b", mode: "unattended" });
  await client.nextAssignment({ runner: "a", mode: "unattended" });
  await client.nextAssignment({ runner: "a", mode: "unattended" });
  const rows = await client.assignments({});
  assert.deepEqual(
    rows.map((r) => [r.runner, r.issue]),
    [
      ["a", 2],
      ["a", 3],
      ["b", 1],
    ],
  );
  assert.equal(rows[0]!.title, "Issue 2");
  assert.equal(rows[0]!.status, "inProgress");
  assert.equal(rows[0]!.issueState, "open");
  assert.deepEqual(
    (await client.assignments({ runner: "b" })).map((r) => r.issue),
    [1],
  );
});

test("complete, abandon, pause, and resume are idempotent", async (t) => {
  const { client, store } = await setup(t, 2);
  const next = await client.nextAssignment({ runner: "a", mode: "unattended" });
  if (next.result !== "assigned") return assert.fail();
  const id = next.assignment.id;
  const paused = await client.pauseAssignment(id, { requester: "op" });
  assert.equal(paused.paused, true);
  assert.deepEqual(
    await client.pauseAssignment(id, { requester: "op" }),
    paused,
  );
  const resumed = await client.resumeAssignment(id, { requester: "op" });
  assert.equal(resumed.paused, false);
  assert.deepEqual(
    await client.resumeAssignment(id, { requester: "op" }),
    resumed,
  );
  const done = await client.completeAssignment(id, { runner: "a" });
  assert.equal(done.state, "completed");
  assert.deepEqual(await client.completeAssignment(id, { runner: "a" }), done);
  const other = await client.nextAssignment({
    runner: "a",
    mode: "unattended",
  });
  if (other.result !== "assigned") return assert.fail();
  const abandoned = await client.abandonAssignment(other.assignment.id, {
    requester: "op",
    reason: "Wrong issue",
  });
  assert.equal(abandoned.state, "abandoned");
  assert.deepEqual(
    await client.abandonAssignment(other.assignment.id, {
      requester: "op",
      reason: "Again",
    }),
    abandoned,
  );
  assert.equal(store.issue(2)!.status, "ready");
});

test("conflicts and unknown IDs answer 409 and 404 with the error shape", async (t) => {
  const { client, call } = await setup(t, 2);
  const next = await client.nextAssignment({ runner: "a", mode: "unattended" });
  if (next.result !== "assigned") return assert.fail();
  const id = next.assignment.id;
  await rejectsWith(
    client.completeAssignment(id, { runner: "b" }),
    "ownership-conflict",
  );
  await rejectsWith(
    client.abandonAssignment(id, { requester: "b", reason: "x", runner: "b" }),
    "ownership-conflict",
  );
  await client.completeAssignment(id, { runner: "a" });
  await rejectsWith(
    client.abandonAssignment(id, { requester: "op", reason: "x" }),
    "lifecycle-conflict",
  );
  await rejectsWith(
    client.pauseAssignment(id, { requester: "op" }),
    "lifecycle-conflict",
  );
  await rejectsWith(
    client.completeAssignment(UNKNOWN, { runner: "a" }),
    "not-found",
  );
  const response = await call("POST", `/v1/assignments/${UNKNOWN}/pause`, {
    requester: "op",
  });
  assert.equal(response.status, 404);
  const body = (await response.json()) as {
    error: { code: string; message: string };
  };
  assert.equal(body.error.code, "not-found");
  assert.equal(typeof body.error.message, "string");
});

test("invalid input is 400", async (t) => {
  const { call, client } = await setup(t, 1);
  const next = await client.nextAssignment({ runner: "a", mode: "unattended" });
  if (next.result !== "assigned") return assert.fail();
  const id = next.assignment.id;
  const cases: [string, string, Record<string, unknown> | undefined][] = [
    ["POST", "/v1/assignments/next", { mode: "unattended" }],
    ["POST", "/v1/assignments/next", { runner: "a", mode: "later" }],
    ["POST", `/v1/assignments/${id}/abandon`, { requester: "op", reason: " " }],
    ["POST", `/v1/assignments/${id}/abandon`, { requester: "op" }],
    [
      "POST",
      `/v1/assignments/${id}/abandon`,
      { requester: "op", reason: "x".repeat(1001) },
    ],
    ["POST", "/v1/assignments/not-a-uuid/complete", { runner: "a" }],
    ["POST", `/v1/assignments/${id}/complete`, {}],
    ["POST", `/v1/assignments/${id}/pause`, {}],
    [
      "GET",
      `/v1/assignments?repository=${encodeURIComponent(KEY)}&state=completed`,
      undefined,
    ],
  ];
  for (const [method, path, body] of cases) {
    const response = await call(method, path, body);
    assert.equal(
      response.status,
      400,
      `${method} ${path} ${JSON.stringify(body)}`,
    );
    assert.equal(await code(response), "invalid-input");
  }
});

test("every assignment route needs a token", async (t) => {
  const { call } = await setup(t, 1);
  const routes: [string, string][] = [
    ["POST", "/v1/assignments/next"],
    ["GET", `/v1/assignments?repository=${encodeURIComponent(KEY)}`],
    ["POST", `/v1/assignments/${UNKNOWN}/complete`],
    ["POST", `/v1/assignments/${UNKNOWN}/abandon`],
    ["POST", `/v1/assignments/${UNKNOWN}/pause`],
    ["POST", `/v1/assignments/${UNKNOWN}/resume`],
  ];
  for (const [method, path] of routes) {
    const response = await call(
      method,
      path,
      method === "POST" ? { runner: "a" } : undefined,
      null,
    );
    assert.equal(response.status, 401, path);
    assert.equal(await code(response), "unauthorized");
  }
});

test("next with another repository key is repository-conflict", async (t) => {
  const { call } = await setup(t, 1);
  const response = await call("POST", "/v1/assignments/next", {
    repository: "github-gh:github.com/o/other",
    runner: "a",
    mode: "unattended",
  });
  assert.equal(response.status, 409);
  assert.equal(await code(response), "repository-conflict");
});

test("hand-back fetches first and stores the fresh copy", async (t) => {
  const { client, store, fetches, lines } = await setup(t, 1);
  const next = await client.nextAssignment({ runner: "a", mode: "unattended" });
  if (next.result !== "assigned") return assert.fail();
  const handed = await client.abandonAssignment(next.assignment.id, {
    requester: "a",
    reason: "Nothing to do",
    runner: "a",
  });
  assert.equal(handed.state, "abandoned");
  assert.deepEqual(fetches, [1]);
  assert.equal(store.issue(1)!.title, "fresh");
  const last = store.statusHistory(1)!.at(-1)!;
  assert.deepEqual([last.status, last.runner], ["ready", "a"]);
  assert.ok(lines.some((l) => l.includes('"op":"hand-back"')));
  // A retry after a lost response does not fetch again.
  assert.deepEqual(
    await client.abandonAssignment(next.assignment.id, {
      requester: "a",
      reason: "Nothing to do",
      runner: "a",
    }),
    handed,
  );
  assert.deepEqual(fetches, [1]);
});

test("a failed hand-back fetch is 502 and changes nothing", async (t) => {
  const { client, store, download } = await setup(t, 1);
  const next = await client.nextAssignment({ runner: "a", mode: "unattended" });
  if (next.result !== "assigned") return assert.fail();
  download.fetchResult = async () => {
    throw new DownloadError("host down");
  };
  const before = store.statusHistory(1);
  await assert.rejects(
    client.abandonAssignment(next.assignment.id, {
      requester: "a",
      reason: "x",
      runner: "a",
    }),
    (error: unknown) =>
      error instanceof ControlPlaneError &&
      error.kind === "download-failed" &&
      error.code === "download-failed",
  );
  assert.deepEqual(store.statusHistory(1), before);
  assert.equal(store.assignment(next.assignment.id)!.state, "active");
});

test("a status write from another runner is 409 ownership-conflict", async (t) => {
  const { client, store } = await setup(t, 1);
  const next = await client.nextAssignment({ runner: "a", mode: "unattended" });
  if (next.result !== "assigned") return assert.fail();
  const revision = store.issue(1)!.revision;
  await rejectsWith(
    client.setStatus(1, {
      ifRevision: revision,
      writeId: "w-b",
      runner: "b",
      change: { status: "done" },
    }),
    "ownership-conflict",
  );
  // After an operator abandonment, the old runner's stale write is
  // ownership-conflict, not revision-conflict.
  await client.abandonAssignment(next.assignment.id, {
    requester: "op",
    reason: "stop",
  });
  await rejectsWith(
    client.setStatus(1, {
      ifRevision: revision,
      writeId: "w-a",
      runner: "a",
      change: { status: "done" },
    }),
    "ownership-conflict",
  );
});
