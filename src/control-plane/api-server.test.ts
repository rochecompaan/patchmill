import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Issue } from "../host/types.ts";
import { startControlPlaneApi } from "./api-server.ts";
import { DownloadError } from "./issue-download.ts";
import { ControlPlaneStore } from "./store.ts";

const KEY = "github-gh:github.com/o/r";
const TOKEN = "t0ken-for-tests";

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

async function setup(
  t: TestContext,
  options: {
    store?: Parameters<typeof startControlPlaneApi>[0]["store"];
    sync?: (n: number) => Promise<never>;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-api-"));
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
    issues: [issue(1), issue(2, { state: "closed" }), issue(3)],
    comments: [],
    pullRequests: [],
  });
  const lines: string[] = [];
  const api = await startControlPlaneApi({
    host: "127.0.0.1",
    port: 0,
    token: TOKEN,
    store: options.store ?? store,
    download: {
      syncIssue:
        options.sync ??
        (async (n: number) =>
          store.replaceIssue(issue(n, { title: "synced" }))),
    },
    log: (entry) => lines.push(JSON.stringify(entry)),
  });
  t.after(() => api.close());
  const call = (
    method: string,
    path: string,
    body?: unknown,
    token: string | null = TOKEN,
  ) =>
    fetch(`${api.url}${path}`, {
      method,
      headers: {
        ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined
        ? { body: typeof body === "string" ? body : JSON.stringify(body) }
        : {}),
    });
  return { api, store, call, lines };
}

const q = `repository=${encodeURIComponent(KEY)}`;

test("health needs no token and returns {ok:true}", async (t) => {
  const { call } = await setup(t);
  const response = await call("GET", "/health", undefined, null);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test("health returns 503 after the store is closed", async (t) => {
  const { call, store } = await setup(t);
  store.close();
  const response = await call("GET", "/health", undefined, null);
  assert.equal(response.status, 503);
  assert.equal(
    ((await response.json()) as { error: { code: string } }).error.code,
    "unavailable",
  );
});

test("every route except health answers 401 without or with a wrong token", async (t) => {
  const { call } = await setup(t);
  const routes: [string, string, unknown?][] = [
    ["GET", `/v1/issues?${q}`],
    ["GET", `/v1/issues/1?${q}`],
    ["POST", "/v1/issues/1/sync", { repository: KEY }],
    ["GET", `/v1/status/1?${q}`],
    [
      "POST",
      "/v1/status/1",
      {
        repository: KEY,
        ifRevision: "0",
        writeId: "w",
        change: { status: "ready" },
      },
    ],
  ];
  for (const [method, path, body] of routes)
    for (const token of [null, "wrong", ""]) {
      const response = await call(method, path, body, token);
      assert.equal(response.status, 401, `${method} ${path} ${token}`);
      assert.deepEqual(await response.json(), {
        error: { code: "unauthorized", message: "Unauthorized." },
      });
    }
});

test("a missing repository key is 400 and another key is 409 repository-conflict", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("GET", "/v1/issues")).status, 400);
  const other = await call(
    "GET",
    `/v1/issues?repository=${encodeURIComponent("github-gh:github.com/o/x")}`,
  );
  assert.equal(other.status, 409);
  assert.equal(
    ((await other.json()) as { error: { code: string } }).error.code,
    "repository-conflict",
  );
  assert.equal(
    (await call("POST", "/v1/issues/1/sync", { repository: "x" })).status,
    409,
  );
  assert.equal((await call("POST", "/v1/issues/1/sync", {})).status, 400);
});

test("GET /v1/issues returns open issues with status, revision, and questionUrls", async (t) => {
  const { call, store } = await setup(t);
  store.appendStatus(1, {
    ifRevision: "0",
    writeId: "w",
    change: { status: "needsInfo", questionUrl: "https://q/1" },
  });
  const response = await call("GET", `/v1/issues?${q}`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    issues: Record<string, unknown>[];
    syncedAt: string;
  };
  assert.equal(body.syncedAt, "2026-12-04T09:00:00.000Z");
  assert.deepEqual(
    body.issues.map((i) => i.number),
    [1, 3],
  );
  assert.equal(body.issues[0]!.status, "needsInfo");
  assert.equal(body.issues[0]!.revision, "1");
  assert.equal(body.issues[0]!.statusSince, "2026-12-04T10:00:00.000Z");
  assert.deepEqual(body.issues[0]!.questionUrls, ["https://q/1"]);
  assert.equal(body.issues[1]!.status, "untriaged");
  assert.equal("dependencies" in body.issues[0]!, false);
});

test("state=all also returns closed issues; an unknown state is 400", async (t) => {
  const { call } = await setup(t);
  const all = (await (
    await call("GET", `/v1/issues?${q}&state=all`)
  ).json()) as {
    issues: { number: number }[];
  };
  assert.deepEqual(
    all.issues.map((i) => i.number),
    [1, 2, 3],
  );
  assert.equal((await call("GET", `/v1/issues?${q}&state=closed`)).status, 400);
});

test("GET /v1/issues/{n} returns a closed issue; unknown is 404; bad n is 400", async (t) => {
  const { call } = await setup(t);
  const closed = await call("GET", `/v1/issues/2?${q}`);
  assert.equal(closed.status, 200);
  assert.equal(((await closed.json()) as { state: string }).state, "closed");
  const missing = await call("GET", `/v1/issues/99?${q}`);
  assert.equal(missing.status, 404);
  assert.equal(
    ((await missing.json()) as { error: { code: string } }).error.code,
    "not-found",
  );
  for (const bad of ["0", "-1", "abc", "1.5", "99999999999999999"])
    assert.equal(
      (await call("GET", `/v1/issues/${bad}?${q}`)).status,
      400,
      bad,
    );
});

test("POST /v1/issues/{n}/sync returns the stored issue", async (t) => {
  const { call } = await setup(t);
  const response = await call("POST", "/v1/issues/3/sync", { repository: KEY });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { title: string }).title, "synced");
});

test("a DownloadError is 502 download-failed", async (t) => {
  const { call } = await setup(t, {
    sync: async () => {
      throw new DownloadError("Cannot download issue #3: down");
    },
  });
  const response = await call("POST", "/v1/issues/3/sync", { repository: KEY });
  assert.equal(response.status, 502);
  assert.equal(
    ((await response.json()) as { error: { code: string } }).error.code,
    "download-failed",
  );
});

test("GET /v1/status/{n} returns the history oldest first", async (t) => {
  const { call, store } = await setup(t);
  store.appendStatus(1, {
    ifRevision: "0",
    writeId: "a",
    change: { status: "needsInfo" },
  });
  store.appendStatus(1, {
    ifRevision: "1",
    writeId: "b",
    change: { status: "ready" },
  });
  const response = await call("GET", `/v1/status/1?${q}`);
  const body = (await response.json()) as {
    changes: { status: string; revision: string }[];
  };
  assert.deepEqual(
    body.changes.map((c) => [c.status, c.revision]),
    [
      ["needsInfo", "1"],
      ["ready", "2"],
    ],
  );
  assert.equal((await call("GET", `/v1/status/99?${q}`)).status, 404);
});

test("POST /v1/status/{n} records, conflicts, repeats, and validates", async (t) => {
  const { call, store, lines } = await setup(t);
  const write = (body: Record<string, unknown>) =>
    call("POST", "/v1/status/1", { repository: KEY, ...body });
  const first = await write({
    ifRevision: "0",
    writeId: "w1",
    runner: "local-0",
    change: { status: "ready", summary: "s", warnings: ["x"] },
  });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { revision: "1" });
  const repeated = await write({
    ifRevision: "0",
    writeId: "w1",
    change: { status: "ready" },
  });
  assert.deepEqual(await repeated.json(), { revision: "1" });
  const stale = await write({
    ifRevision: "0",
    writeId: "w2",
    change: { status: "done" },
  });
  assert.equal(stale.status, 409);
  assert.equal(
    ((await stale.json()) as { error: { code: string } }).error.code,
    "revision-conflict",
  );
  assert.equal(store.statusHistory(1)?.length, 1);
  assert.equal(
    (
      await call("POST", "/v1/status/99", {
        repository: KEY,
        ifRevision: "0",
        writeId: "w",
        change: { status: "ready" },
      })
    ).status,
    404,
  );
  const invalid: Record<string, unknown>[] = [
    { writeId: "w", change: { status: "ready" } },
    { ifRevision: "1", change: { status: "ready" } },
    { ifRevision: " ", writeId: "w", change: { status: "ready" } },
    { ifRevision: "1", writeId: "x".repeat(201), change: { status: "ready" } },
    { ifRevision: "1", writeId: "w", change: { status: "blocked" } },
    { ifRevision: "1", writeId: "w", change: { status: "ready", summary: 4 } },
    {
      ifRevision: "1",
      writeId: "w",
      change: { status: "ready", warnings: "x" },
    },
    {
      ifRevision: "1",
      writeId: "w",
      change: { status: "ready", warnings: [1] },
    },
    { ifRevision: "1", writeId: "w", runner: " ", change: { status: "ready" } },
    { ifRevision: "1", writeId: "w" },
  ];
  for (const body of invalid) {
    const response = await write(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      "invalid-input",
    );
  }
  assert.equal(store.statusHistory(1)?.length, 1);
  assert.ok(
    lines.some(
      (line) => line.includes('"op":"status"') && line.includes("recorded"),
    ),
  );
  assert.ok(lines.some((line) => line.includes("revision-conflict")));
  assert.equal(
    lines.some((line) => line.includes(TOKEN)),
    false,
  );
});

test("a body over 1 MiB is 413 too-large", async (t) => {
  const { api } = await setup(t);
  const url = new URL(`${api.url}/v1/status/1`);
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "content-length": String(2 * 1_048_576),
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.write("{");
  });
  assert.equal(status, 413);
});

test("a streamed body over the limit is 413 and invalid JSON is 400", async (t) => {
  const { call } = await setup(t);
  const big = await call("POST", "/v1/status/1", `"${"x".repeat(1_048_577)}"`);
  assert.equal(big.status, 413);
  const bad = await call("POST", "/v1/status/1", "{nope");
  assert.equal(bad.status, 400);
  const notObject = await call("POST", "/v1/status/1", "[]");
  assert.equal(notObject.status, 400);
});

test("an unknown route or method is 404 not-found", async (t) => {
  const { call } = await setup(t);
  for (const [method, path] of [
    ["GET", "/v1/nope"],
    ["DELETE", `/v1/issues/1?${q}`],
    ["POST", "/v1/issues"],
    ["GET", "/"],
  ] as const) {
    const response = await call(method, path);
    assert.equal(response.status, 404, `${method} ${path}`);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      "not-found",
    );
  }
});

function failingStore(error: Error) {
  const fail = () => {
    throw error;
  };
  return {
    repository: KEY,
    healthy: () => true,
    issue: fail,
    issues: fail,
    syncedAt: fail,
    statusHistory: fail,
    appendStatus: fail,
    takeTriageLock: fail,
    renewTriageLock: fail,
    releaseTriageLock: fail,
    forceReleaseTriageLock: fail,
    triageLock: fail,
  };
}

for (const code of ["ERR_SQLITE_ERROR", "ERR_INVALID_STATE"]) {
  test(`a store error ${code} gives 503 unavailable and no stack trace`, async (t) => {
    const error = Object.assign(new Error("database is locked at /secret"), {
      code,
    });
    const { call } = await setup(t, { store: failingStore(error) });
    const response = await call("GET", `/v1/issues?${q}`);
    assert.equal(response.status, 503);
    const text = await response.text();
    assert.equal(text.includes("at "), false);
    assert.equal(text.includes("/secret"), false);
    assert.equal(JSON.parse(text).error.code, "unavailable");
  });
}

test("any other throw gives 500 internal", async (t) => {
  const { call } = await setup(t, {
    store: failingStore(new TypeError("boom")),
  });
  const response = await call("GET", `/v1/issues/1?${q}`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: { code: "internal", message: "Unexpected error." },
  });
});

test("the API reports whether it is exposed to the network", async (t) => {
  const { api } = await setup(t);
  assert.equal(api.networkExposed, false);
  assert.match(api.url, /^http:\/\/127\.0\.0\.1:\d+$/);
});

test("a request path that is not a valid URL is 400 and the server keeps running", async (t) => {
  const { api, call } = await setup(t);
  const { port } = new URL(api.url);
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = connect(Number(port), "127.0.0.1", () =>
      socket.write("GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"),
    );
    let text = "";
    socket.on("data", (chunk) => (text += chunk.toString("utf8")));
    socket.on("end", () => resolve(text));
    socket.on("error", reject);
  });
  assert.match(answer, /^HTTP\/1\.1 400 /);
  assert.match(answer, /"code":"invalid-input"/);
  const health = await call("GET", "/health", undefined, null);
  assert.equal(health.status, 200);
});
