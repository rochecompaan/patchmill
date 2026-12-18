import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseConfig } from "../config/config.ts";
import type { Issue } from "../host/types.ts";
import type { CommandRunner } from "../process/command.ts";
import { startControlPlaneApi } from "./api-server.ts";
import {
  connectControlPlane,
  ControlPlaneError,
  createControlPlaneClient,
  type ControlPlaneErrorKind,
} from "./client.ts";
import { DownloadError } from "./issue-download.ts";
import { ControlPlaneStore } from "./store.ts";

const KEY = "github-gh:github.com/o/r";
const TOKEN = "client-token";

function issue(number: number, overrides: Partial<Issue> = {}): Issue {
  return {
    number,
    title: `Issue ${number}`,
    body: "",
    labels: [],
    state: "open",
    url: `https://github.com/o/r/issues/${number}`,
    author: "alice",
    createdAt: "2026-12-01T00:00:00Z",
    comments: [],
    ...overrides,
  };
}

async function server(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-client-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = ControlPlaneStore.open({
    path: join(dir, "cp.db"),
    repository: KEY,
    now: () => new Date("2026-12-04T10:00:00Z"),
  });
  t.after(() => store.close());
  store.applyDownload({
    full: true,
    startedAt: "2026-12-04T09:00:00.000Z",
    issues: [issue(1), issue(2, { state: "closed" })],
    comments: [],
    pullRequests: [],
  });
  const api = await startControlPlaneApi({
    host: "127.0.0.1",
    port: 0,
    token: TOKEN,
    store,
    download: {
      syncIssue: async (n) => {
        if (n === 2) throw new DownloadError("down");
        return store.replaceIssue(issue(n, { title: "synced" }));
      },
    },
    log: () => {},
  });
  t.after(() => api.close());
  return { api, store };
}

async function kindOf(
  promise: Promise<unknown>,
): Promise<ControlPlaneErrorKind> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ControlPlaneError, String(error));
    return error.kind;
  }
  throw new Error("expected a rejection");
}

test("client reads issues, one issue, history, and writes status", async (t) => {
  const { api } = await server(t);
  const client = createControlPlaneClient({
    url: `${api.url}/`,
    token: TOKEN,
    repository: KEY,
  });
  assert.equal(client.url, `${api.url}/`);
  await client.health();
  const open = await client.issues();
  assert.deepEqual(
    open.issues.map((i) => i.number),
    [1],
  );
  assert.equal(open.syncedAt, "2026-12-04T09:00:00.000Z");
  const all = await client.issues({ state: "all" });
  assert.equal(all.issues.length, 2);
  assert.equal((await client.issue(2)).state, "closed");
  assert.equal((await client.syncIssue(1)).title, "synced");
  const written = await client.setStatus(1, {
    ifRevision: "0",
    writeId: "w",
    change: { status: "ready" },
  });
  assert.deepEqual(written, { revision: "1" });
  const history = await client.statusHistory(1);
  assert.deepEqual(
    history.map((c) => [c.status, c.revision, c.writeId]),
    [["ready", "1", "w"]],
  );
});

test("client maps 409, 404, 400, 401, 502, 503, and 500 to kinds", async (t) => {
  const { api, store } = await server(t);
  const client = createControlPlaneClient({
    url: api.url,
    token: TOKEN,
    repository: KEY,
  });
  await client.setStatus(1, {
    ifRevision: "0",
    writeId: "a",
    change: { status: "ready" },
  });
  const conflict = client.setStatus(1, {
    ifRevision: "0",
    writeId: "b",
    change: { status: "done" },
  });
  await assert.rejects(conflict, (error: unknown) => {
    assert.ok(error instanceof ControlPlaneError);
    assert.equal(error.kind, "conflict");
    assert.equal(error.code, "revision-conflict");
    return true;
  });
  assert.equal(await kindOf(client.issue(99)), "not-found");
  assert.equal(
    await kindOf(
      client.setStatus(1, {
        ifRevision: "1",
        writeId: "c",
        change: { status: "nope" as "ready" },
      }),
    ),
    "invalid",
  );
  assert.equal(
    await kindOf(
      createControlPlaneClient({
        url: api.url,
        token: "bad",
        repository: KEY,
      }).issues(),
    ),
    "unauthorized",
  );
  assert.equal(
    await kindOf(
      createControlPlaneClient({
        url: api.url,
        token: TOKEN,
        repository: "x",
      }).issues(),
    ),
    "conflict",
  );
  assert.equal(await kindOf(client.syncIssue(2)), "download-failed");
  const fakeStatus = (status: number) =>
    createControlPlaneClient({
      url: "http://127.0.0.1:1",
      token: TOKEN,
      repository: KEY,
      fetch: async () =>
        new Response(JSON.stringify({ error: { code: "x", message: "m" } }), {
          status,
        }),
    });
  assert.equal(await kindOf(fakeStatus(500).issues()), "internal");
  assert.equal(await kindOf(fakeStatus(413).issues()), "invalid");
  store.close();
  assert.equal(await kindOf(client.health()), "unavailable");
});

test("a rejected fetch is a transport error", async () => {
  const client = createControlPlaneClient({
    url: "http://127.0.0.1:1",
    token: TOKEN,
    repository: KEY,
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  assert.equal(await kindOf(client.issues()), "transport");
});

const waitForAbort: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(init.signal?.reason ?? new Error("aborted")),
    );
  });

test("a request that takes longer than timeoutMs is a transport error", async () => {
  const client = createControlPlaneClient({
    url: "http://127.0.0.1:1",
    token: TOKEN,
    repository: KEY,
    fetch: waitForAbort,
    timeoutMs: 20,
  });
  assert.equal(await kindOf(client.issues()), "transport");
});

test("an aborted signal cancels the request in flight as a transport error", async () => {
  const client = createControlPlaneClient({
    url: "http://127.0.0.1:1",
    token: TOKEN,
    repository: KEY,
    fetch: waitForAbort,
  });
  const controller = new AbortController();
  const pending = client.issue(1, { signal: controller.signal });
  controller.abort(new Error("stop"));
  assert.equal(await kindOf(pending), "transport");
});

test("GET requests carry ?repository= and POST bodies carry repository", async () => {
  const seen: { url: string; method: string; body?: unknown; auth?: string }[] =
    [];
  const client = createControlPlaneClient({
    url: "http://cp.example:4281",
    token: TOKEN,
    repository: KEY,
    fetch: async (input, init) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        auth: new Headers(init?.headers).get("authorization") ?? "",
      });
      return new Response(JSON.stringify({ revision: "1", changes: [] }));
    },
  });
  await client.statusHistory(3);
  await client.setStatus(3, {
    ifRevision: "0",
    writeId: "w",
    change: { status: "ready" },
  });
  assert.equal(
    seen[0]!.url,
    `http://cp.example:4281/v1/status/3?repository=${encodeURIComponent(KEY)}`,
  );
  assert.equal(seen[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(seen[1]!.method, "POST");
  assert.deepEqual(seen[1]!.body, {
    repository: KEY,
    ifRevision: "0",
    writeId: "w",
    change: { status: "ready" },
  });
});

test("connectControlPlane resolves URL, token, and key once", async (t) => {
  const { api } = await server(t);
  let gitCalls = 0;
  let repositoryCalls = 0;
  const runner: CommandRunner = async () => {
    gitCalls++;
    return { code: 0, stdout: "git@github.com:o/r.git\n", stderr: "" };
  };
  const client = connectControlPlane({
    config: parseConfig({ workflow: { stateTracking: "control-plane" } }),
    env: {
      PATCHMILL_CONTROL_PLANE_URL: api.url,
      PATCHMILL_CONTROL_PLANE_TOKEN: TOKEN,
    },
    host: {
      repository: async () => {
        repositoryCalls++;
        return { owner: "o", repo: "r", defaultBranch: "main" };
      },
    },
    runner,
    repoRoot: "/repo",
  });
  assert.equal(gitCalls, 0);
  assert.equal(client.url, api.url);
  await client.issues();
  await client.issue(1);
  assert.equal(gitCalls, 1);
  assert.equal(repositoryCalls, 1);
});

test("connectControlPlane does not keep a failed resolution", async () => {
  let fail = true;
  const client = connectControlPlane({
    config: parseConfig({ workflow: { stateTracking: "control-plane" } }),
    env: { PATCHMILL_CONTROL_PLANE_TOKEN: TOKEN },
    host: {
      repository: async () => {
        if (fail) throw new Error("no repo");
        return { owner: "o", repo: "r", defaultBranch: "main" };
      },
    },
    runner: async () => ({
      code: 0,
      stdout: "git@github.com:o/r.git\n",
      stderr: "",
    }),
    repoRoot: "/repo",
    fetch: async () => new Response(JSON.stringify({ ok: true })),
  });
  await assert.rejects(client.health(), /no repo/);
  fail = false;
  await client.health();
});

test("the triage lock calls post to their routes with the repository key", async () => {
  const seen: { url: string; body: unknown }[] = [];
  const answers = [
    { result: "held", since: "s", leaseEndsAt: "e" },
    { leaseEndsAt: "e2" },
    { result: "released" },
    { result: "free" },
  ];
  const client = createControlPlaneClient({
    url: "http://cp.example:4281",
    token: TOKEN,
    repository: KEY,
    fetch: async (input, init) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(answers[seen.length - 1]));
    },
  });
  assert.deepEqual(
    await client.takeTriageLock({
      lockId: "l",
      holder: "alice",
      requireDue: false,
    }),
    answers[0],
  );
  assert.deepEqual(await client.renewTriageLock({ lockId: "l" }), answers[1]);
  assert.deepEqual(
    await client.releaseTriageLock({ lockId: "l", finished: true }),
    answers[2],
  );
  assert.deepEqual(
    await client.forceReleaseTriageLock({ requester: "ops", reason: "r" }),
    answers[3],
  );
  const base = "http://cp.example:4281/v1/triage/lock";
  assert.deepEqual(seen, [
    {
      url: base,
      body: {
        repository: KEY,
        lockId: "l",
        holder: "alice",
        requireDue: false,
      },
    },
    { url: `${base}/renew`, body: { repository: KEY, lockId: "l" } },
    {
      url: `${base}/release`,
      body: { repository: KEY, lockId: "l", finished: true },
    },
    {
      url: `${base}/release`,
      body: { repository: KEY, force: true, requester: "ops", reason: "r" },
    },
  ]);
});

test("a lock-conflict answer is a conflict error with its code", async (t) => {
  const { api } = await server(t);
  const client = createControlPlaneClient({
    url: api.url,
    token: TOKEN,
    repository: KEY,
  });
  await client.takeTriageLock({ lockId: "a", holder: "x", requireDue: false });
  for (const call of [
    () => client.renewTriageLock({ lockId: "b" }),
    () => client.releaseTriageLock({ lockId: "b", finished: true }),
  ]) {
    await assert.rejects(
      call(),
      (error: unknown) =>
        error instanceof ControlPlaneError &&
        error.kind === "conflict" &&
        error.code === "lock-conflict",
    );
  }
  assert.deepEqual(
    await client.forceReleaseTriageLock({ requester: "ops", reason: "r" }),
    { result: "released", holder: "x" },
  );
});

test("connectControlPlane delegates the triage lock calls", async (t) => {
  const { api } = await server(t);
  const client = connectControlPlane({
    config: parseConfig({ workflow: { stateTracking: "control-plane" } }),
    env: {
      PATCHMILL_CONTROL_PLANE_URL: api.url,
      PATCHMILL_CONTROL_PLANE_TOKEN: TOKEN,
    },
    host: {
      repository: async () => ({
        owner: "o",
        repo: "r",
        defaultBranch: "main",
      }),
    },
    runner: async () => ({
      code: 0,
      stdout: "git@github.com:o/r.git\n",
      stderr: "",
    }),
    repoRoot: "/repo",
  });
  const held = await client.takeTriageLock({
    lockId: "a",
    holder: "alice",
    requireDue: false,
  });
  assert.equal(held.result, "held");
  assert.ok((await client.renewTriageLock({ lockId: "a" })).leaseEndsAt);
  assert.deepEqual(
    await client.releaseTriageLock({ lockId: "a", finished: true }),
    { result: "released" },
  );
  assert.deepEqual(
    await client.forceReleaseTriageLock({ requester: "ops", reason: "r" }),
    { result: "free" },
  );
});

test("assignment methods send their method, path, and body and return typed results", async () => {
  const requests: { method: string; url: string; body?: unknown }[] = [];
  const assignment = {
    id: "00000000-0000-4000-8000-000000000001",
    issue: 1,
    runner: "a",
    state: "active",
    mode: "unattended",
    paused: false,
    createdAt: "x",
    updatedAt: "x",
  };
  const answers: unknown[] = [
    { result: "none" },
    {
      assignments: [
        { ...assignment, title: "T", status: "ready", issueState: "open" },
      ],
    },
    { assignment },
    { assignment },
    { assignment },
    { assignment },
  ];
  const client = createControlPlaneClient({
    url: "http://cp.test/",
    token: TOKEN,
    repository: KEY,
    fetch: async (target, init) => {
      requests.push({
        method: init?.method ?? "GET",
        url: String(target),
        ...(init?.body
          ? { body: JSON.parse(String(init.body)) as unknown }
          : {}),
      });
      return new Response(JSON.stringify(answers.shift()), { status: 200 });
    },
  });
  const id = assignment.id;
  assert.deepEqual(
    await client.nextAssignment({ runner: "a", mode: "unattended" }),
    { result: "none" },
  );
  assert.equal((await client.assignments({ runner: "a" }))[0]!.title, "T");
  assert.equal((await client.completeAssignment(id, { runner: "a" })).id, id);
  await client.abandonAssignment(id, {
    requester: "op",
    reason: "r",
    runner: "a",
  });
  await client.pauseAssignment(id, { requester: "op" });
  await client.resumeAssignment(id, { requester: "op" });
  const repository = KEY;
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "http://cp.test/v1/assignments/next",
      body: { repository, runner: "a", mode: "unattended" },
    },
    {
      method: "GET",
      url: `http://cp.test/v1/assignments?repository=${encodeURIComponent(KEY)}&state=active&runner=a`,
    },
    {
      method: "POST",
      url: `http://cp.test/v1/assignments/${id}/complete`,
      body: { repository, runner: "a" },
    },
    {
      method: "POST",
      url: `http://cp.test/v1/assignments/${id}/abandon`,
      body: { repository, requester: "op", reason: "r", runner: "a" },
    },
    {
      method: "POST",
      url: `http://cp.test/v1/assignments/${id}/pause`,
      body: { repository, requester: "op" },
    },
    {
      method: "POST",
      url: `http://cp.test/v1/assignments/${id}/resume`,
      body: { repository, requester: "op" },
    },
  ]);
});

test("an assignment conflict keeps its code", async () => {
  const client = createControlPlaneClient({
    url: "http://cp.test",
    token: TOKEN,
    repository: KEY,
    fetch: async () =>
      new Response(
        JSON.stringify({
          error: { code: "lifecycle-conflict", message: "completed" },
        }),
        { status: 409 },
      ),
  });
  await assert.rejects(
    client.pauseAssignment("x", { requester: "op" }),
    (error: unknown) =>
      error instanceof ControlPlaneError &&
      error.kind === "conflict" &&
      error.code === "lifecycle-conflict",
  );
});
