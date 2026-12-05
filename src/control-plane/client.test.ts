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
