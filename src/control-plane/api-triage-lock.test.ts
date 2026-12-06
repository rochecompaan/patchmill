import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startControlPlaneApi } from "./api-server.ts";
import type { ControlPlaneLogEntry } from "./log.ts";
import { ControlPlaneStore } from "./store.ts";

const KEY = "github-gh:github.com/o/r";
const TOKEN = "t0ken-for-tests";
const MINUTE = 60_000;
const LOCK_A = "lock-id-a-6f1c";
const LOCK_B = "lock-id-b-93d2";

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-lock-api-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let at = Date.parse("2026-12-06T10:00:00Z");
  const store = ControlPlaneStore.open({
    path: join(dir, "cp.db"),
    repository: KEY,
    now: () => new Date(at),
  });
  t.after(() => store.close());
  const entries: ControlPlaneLogEntry[] = [];
  const api = await startControlPlaneApi({
    host: "127.0.0.1",
    port: 0,
    token: TOKEN,
    store,
    download: {
      syncIssue: () => Promise.reject(new Error("not used")),
    },
    log: (entry) => entries.push(entry),
  });
  t.after(() => api.close());
  const post = async (
    path: string,
    body: Record<string, unknown>,
    token: string | null = TOKEN,
  ) => {
    const response = await fetch(`${api.url}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ repository: KEY, ...body }),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };
  const poll = () =>
    store.applyDownload({
      full: false,
      startedAt: new Date(at).toISOString(),
      issues: [
        {
          number: 1,
          title: `Issue at ${at}`,
          body: "",
          labels: [],
          state: "open",
          url: "https://github.com/o/r/issues/1",
          author: "alice",
          createdAt: "2026-12-01T00:00:00Z",
          comments: [],
        },
      ],
      comments: [],
      pullRequests: [],
    });
  return {
    store,
    post,
    poll,
    entries,
    advance: (ms: number) => {
      at += ms;
    },
    iso: (offset = 0) => new Date(at + offset).toISOString(),
  };
}

const take = (lockId: string, holder: string, requireDue?: boolean) => ({
  lockId,
  holder,
  ...(requireDue !== undefined ? { requireDue } : {}),
});

test("two takes at once give one held and one busy", async (t) => {
  const { post, store } = await setup(t);
  const [first, second] = await Promise.all([
    post("/v1/triage/lock", take(LOCK_A, "alice", false)),
    post("/v1/triage/lock", take(LOCK_B, "bob", false)),
  ]);
  const results = [first!.body.result, second!.body.result].sort();
  assert.deepEqual(results, ["busy", "held"]);
  const winner = first!.body.result === "held" ? "alice" : "bob";
  assert.equal(store.triageLock()?.holder, winner);
  const loser = first!.body.result === "busy" ? first! : second!;
  assert.equal(loser.status, 200);
  assert.equal(loser.body.holder, winner);
});

test("a take answers none, held, and busy by the due flag", async (t) => {
  const { post, poll, iso } = await setup(t);
  assert.deepEqual(await post("/v1/triage/lock", take(LOCK_A, "alice")), {
    status: 200,
    body: { result: "none" },
  });
  poll();
  assert.deepEqual(await post("/v1/triage/lock", take(LOCK_A, "alice")), {
    status: 200,
    body: { result: "held", since: iso(), leaseEndsAt: iso(10 * MINUTE) },
  });
  assert.deepEqual(await post("/v1/triage/lock", take(LOCK_B, "bob", false)), {
    status: 200,
    body: { result: "busy", holder: "alice", since: iso() },
  });
});

test("renew extends the lease", async (t) => {
  const { post, advance, iso } = await setup(t);
  await post("/v1/triage/lock", take(LOCK_A, "alice", false));
  advance(MINUTE);
  assert.deepEqual(await post("/v1/triage/lock/renew", { lockId: LOCK_A }), {
    status: 200,
    body: { leaseEndsAt: iso(10 * MINUTE) },
  });
});

test("renew and release with an old lock ID are 409 lock-conflict", async (t) => {
  const { post } = await setup(t);
  await post("/v1/triage/lock", take(LOCK_A, "alice", false));
  const conflict = {
    status: 409,
    body: {
      error: {
        code: "lock-conflict",
        message: "The triage lock is not held by this lock ID.",
      },
    },
  };
  assert.deepEqual(
    await post("/v1/triage/lock/renew", { lockId: LOCK_B }),
    conflict,
  );
  assert.deepEqual(
    await post("/v1/triage/lock/release", { lockId: LOCK_B, finished: true }),
    conflict,
  );
  assert.deepEqual(
    await post("/v1/triage/lock/release", { lockId: LOCK_A, finished: true }),
    { status: 200, body: { result: "released" } },
  );
  assert.deepEqual(
    await post("/v1/triage/lock/release", { lockId: LOCK_A, finished: true }),
    conflict,
  );
});

test("a forced release needs a reason and answers released or free", async (t) => {
  const { post, store } = await setup(t);
  await post("/v1/triage/lock", take(LOCK_A, "alice", false));
  const blank = await post("/v1/triage/lock/release", {
    force: true,
    requester: "ops",
    reason: "  ",
  });
  assert.equal(blank.status, 400);
  assert.equal((blank.body.error as { code: string }).code, "invalid-input");
  assert.deepEqual(
    await post("/v1/triage/lock/release", {
      force: true,
      requester: "ops",
      reason: "runner crashed",
    }),
    { status: 200, body: { result: "released", holder: "alice" } },
  );
  assert.equal(store.triageDue(), true);
  assert.deepEqual(
    await post("/v1/triage/lock/release", {
      force: true,
      requester: "ops",
      reason: "again",
    }),
    { status: 200, body: { result: "free" } },
  );
});

test("a release body must have exactly one form", async (t) => {
  const { post } = await setup(t);
  await post("/v1/triage/lock", take(LOCK_A, "alice", false));
  for (const body of [
    {
      lockId: LOCK_A,
      finished: true,
      force: true,
      requester: "o",
      reason: "r",
    },
    { lockId: LOCK_A, force: true },
    { lockId: LOCK_A, finished: true, reason: "r" },
    {},
    { force: false, requester: "o", reason: "r" },
  ]) {
    const response = await post("/v1/triage/lock/release", body);
    assert.equal(response.status, 400, JSON.stringify(body));
  }
});

test("lock inputs are validated", async (t) => {
  const { post } = await setup(t);
  const cases: [string, Record<string, unknown>][] = [
    ["/v1/triage/lock", take(LOCK_A, "x".repeat(201), false)],
    ["/v1/triage/lock", take("", "alice", false)],
    ["/v1/triage/lock", { lockId: LOCK_A, holder: "a", requireDue: "yes" }],
    ["/v1/triage/lock/renew", {}],
    ["/v1/triage/lock/release", { lockId: LOCK_A, finished: "true" }],
    ["/v1/triage/lock/release", { lockId: LOCK_A }],
    [
      "/v1/triage/lock/release",
      { force: true, requester: "ops", reason: "r".repeat(1001) },
    ],
    [
      "/v1/triage/lock/release",
      { force: true, requester: "o".repeat(201), reason: "r" },
    ],
  ];
  for (const [path, body] of cases) {
    const response = await post(path, body);
    assert.equal(response.status, 400, `${path} ${JSON.stringify(body)}`);
  }
  const longest = await post("/v1/triage/lock/release", {
    force: true,
    requester: "o".repeat(200),
    reason: "r".repeat(1000),
  });
  assert.equal(longest.status, 200);
});

test("lock routes need the token and the repository key", async (t) => {
  const { post } = await setup(t);
  for (const path of [
    "/v1/triage/lock",
    "/v1/triage/lock/renew",
    "/v1/triage/lock/release",
  ]) {
    const response = await post(path, take(LOCK_A, "alice", false), null);
    assert.equal(response.status, 401, path);
  }
  const other = await post("/v1/triage/lock", {
    ...take(LOCK_A, "alice", false),
    repository: "github-gh:github.com/o/other",
  });
  assert.equal(other.status, 409);
  const unknown = await post("/v1/triage/lock/other", { lockId: LOCK_A });
  assert.equal(unknown.status, 404);
});

test("lock changes are logged without the lock ID", async (t) => {
  const { post, entries, advance } = await setup(t);
  await post("/v1/triage/lock", take(LOCK_A, "alice", false));
  await post("/v1/triage/lock", take(LOCK_A, "alice", false)); // retried
  await post("/v1/triage/lock/renew", { lockId: LOCK_A });
  advance(10 * MINUTE);
  await post("/v1/triage/lock", take(LOCK_B, "bob", false));
  await post("/v1/triage/lock/renew", { lockId: LOCK_A });
  await post("/v1/triage/lock/release", { lockId: LOCK_B, finished: false });
  await post("/v1/triage/lock", take(LOCK_A, "carol", false));
  await post("/v1/triage/lock/release", {
    force: true,
    requester: "ops",
    reason: "stuck",
  });

  const summary = entries.map((entry) =>
    [entry.op, entry.result ?? entry.code, entry.holder, entry.cause]
      .filter((part) => part !== undefined)
      .join(" "),
  );
  assert.deepEqual(summary, [
    "triage-lock taken alice",
    "triage-lock expired alice",
    "triage-lock taken bob",
    "request lock-conflict",
    "due set unfinished",
    "triage-lock released bob",
    "triage-lock taken carol",
    "due set forced",
    "triage-lock forced carol",
  ]);
  const released = entries.find((entry) => entry.result === "released");
  assert.equal(released?.finished, false);
  const forced = entries.find((entry) => entry.result === "forced");
  assert.equal(forced?.requester, "ops");
  assert.equal(forced?.reason, "stuck");
  const conflict = entries.find((entry) => entry.op === "request");
  assert.equal(conflict?.level, "warn");
  const text = JSON.stringify(entries);
  assert.equal(text.includes(LOCK_A), false);
  assert.equal(text.includes(LOCK_B), false);
});

test("an ended lease seen by a renewal logs expired and the due flag", async (t) => {
  const { post, entries, advance, store } = await setup(t);
  await post("/v1/triage/lock", take(LOCK_A, "alice", false));
  advance(10 * MINUTE);
  const response = await post("/v1/triage/lock/renew", { lockId: LOCK_A });
  assert.equal(response.status, 409);
  assert.equal(store.triageDue(), true);
  assert.deepEqual(
    entries.slice(1).map((entry) => [entry.op, entry.result ?? entry.code]),
    [
      ["triage-lock", "expired"],
      ["due", "set"],
      ["request", "lock-conflict"],
    ],
  );
});
