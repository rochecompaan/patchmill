import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type {
  Issue,
  IssueDependency,
  PullRequest,
  SyncedComment,
} from "../host/types.ts";
import { SYNC_OVERLAP_MS } from "../state/sync.ts";
import {
  createIssueDownload,
  DownloadError,
  parseDuration,
  startPolling,
  type PollClock,
} from "./issue-download.ts";
import type { ControlPlaneLog } from "./log.ts";
import { ControlPlaneStore } from "./store.ts";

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

const pull: PullRequest = {
  number: 7,
  url: "https://github.com/o/r/pull/7",
  state: "open",
  draft: true,
  body: "",
  headRepository: "o/r",
  headBranch: "b",
  baseBranch: "main",
};

class FakeRepository {
  issues: Issue[] = [issue(1), issue(2)];
  comments: SyncedComment[] = [];
  pulls: PullRequest[] = [pull];
  deps = new Map<number, IssueDependency[] | Error>();
  since: (string | undefined)[] = [];
  depCalls: number[] = [];
  fail: "issues" | "comments" | "pulls" | "view" | undefined;
  active = 0;
  overlap = false;
  delayMs = 0;

  private async enter<T>(fn: () => T): Promise<T> {
    this.active++;
    if (this.active > 1) this.overlap = true;
    try {
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
      return fn();
    } finally {
      this.active--;
    }
  }

  listIssuesSince = (since?: string) =>
    this.enter(() => {
      this.since.push(since);
      if (this.fail === "issues") throw new Error("issues down");
      return structuredClone(this.issues);
    });
  listCommentsSince = () =>
    this.enter(() => {
      if (this.fail === "comments") throw new Error("comments down");
      return structuredClone(this.comments);
    });
  listOpenPullRequests = () =>
    this.enter(() => {
      if (this.fail === "pulls") throw new Error("pulls down");
      return structuredClone(this.pulls);
    });
  viewIssue = (n: number) =>
    this.enter(() => {
      if (this.fail === "view") throw new Error("view down");
      const found = this.issues.find((i) => i.number === n);
      if (!found) throw new Error("not found");
      return structuredClone(found);
    });
  listIssueDependencies = (n: number) =>
    this.enter(() => {
      this.depCalls.push(n);
      const deps = this.deps.get(n) ?? [];
      if (deps instanceof Error) throw deps;
      return structuredClone(deps);
    });
}

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "patchmill-cp-dl-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let at = Date.parse("2026-12-04T10:00:00Z");
  const now = () => new Date(at);
  const file = join(dir, "cp.db");
  const store = ControlPlaneStore.open({
    path: file,
    repository: "github-gh:github.com/o/r",
    now,
  });
  t.after(() => store.close());
  const repo = new FakeRepository();
  const logs: Parameters<ControlPlaneLog>[0][] = [];
  const download = createIssueDownload({
    host: repo,
    store,
    now,
    log: (entry) => logs.push(entry),
  });
  return {
    store,
    repo,
    logs,
    download,
    file,
    advance: (ms: number) => {
      at += ms;
    },
  };
}

function setReady(store: ControlPlaneStore, n: number) {
  const revision = store.issue(n)!.revision;
  store.appendStatus(n, {
    ifRevision: revision,
    writeId: `ready-${n}-${revision}`,
    change: { status: "ready" },
  });
}

test("first poll is a full download", async (t) => {
  const { download, repo, store } = await setup(t);
  const result = await download.poll();
  assert.deepEqual(result, { kind: "ok", full: true, changed: [1, 2] });
  assert.deepEqual(repo.since, [undefined]);
  assert.deepEqual(
    store.issues({ state: "all" }).map((i) => i.number),
    [1, 2],
  );
  assert.deepEqual(store.pullRequests(), [pull]);
});

test("later polls are incremental with the overlap", async (t) => {
  const { download, repo, advance } = await setup(t);
  await download.poll();
  advance(180_000);
  const result = await download.poll();
  assert.equal(result.kind === "ok" && result.full, false);
  assert.equal(
    repo.since[1],
    new Date(
      Date.parse("2026-12-04T10:00:00Z") - SYNC_OVERLAP_MS,
    ).toISOString(),
  );
});

test("a damaged row makes the next poll full", async (t) => {
  const { download, repo, file } = await setup(t);
  await download.poll();
  const db = new DatabaseSync(file);
  db.exec("UPDATE issues SET labels = 'x' WHERE number = 1");
  db.close();
  await download.poll();
  assert.deepEqual(repo.since, [undefined, undefined]);
});

test("every poll reads dependency links of open ready issues only", async (t) => {
  const { download, repo, store } = await setup(t);
  repo.issues.push(issue(3, { state: "closed" }));
  await download.poll();
  assert.deepEqual(repo.depCalls, []);
  setReady(store, 1);
  setReady(store, 3);
  repo.deps.set(1, [{ repository: "o/r", number: 2, state: "open" }]);
  await download.poll();
  await download.poll();
  assert.deepEqual(repo.depCalls, [1, 1]);
  assert.deepEqual(store.issue(1)?.dependencies, [
    { repository: "o/r", number: 2, state: "open" },
  ]);
  assert.equal(store.issue(2)?.dependencies, "unknown");
});

test("a failed dependency read marks that issue unreadable and the poll succeeds", async (t) => {
  const { download, repo, store } = await setup(t);
  await download.poll();
  setReady(store, 1);
  setReady(store, 2);
  repo.deps.set(1, new Error("boom"));
  const result = await download.poll();
  assert.equal(result.kind, "ok");
  assert.equal(store.issue(1)?.dependencies, "unreadable");
  assert.deepEqual(store.issue(2)?.dependencies, []);
});

for (const fail of ["issues", "comments", "pulls"] as const) {
  test(`a failed ${fail} listing keeps the last good copy`, async (t) => {
    const { download, repo, store, logs, advance } = await setup(t);
    await download.poll();
    const before = {
      issues: store.issues({ state: "all" }),
      pulls: store.pullRequests(),
      cursor: store.cursor(),
    };
    repo.issues = [issue(1, { title: "changed" })];
    repo.pulls = [];
    repo.fail = fail;
    advance(60_000);
    const result = await download.poll();
    assert.equal(result.kind, "failed");
    assert.deepEqual(
      {
        issues: store.issues({ state: "all" }),
        pulls: store.pullRequests(),
        cursor: store.cursor(),
      },
      before,
    );
    assert.ok(
      logs.some(
        (entry) =>
          entry.op === "poll" &&
          entry.level === "warn" &&
          entry.code === "download-failed",
      ),
    );
  });
}

test("the due flag is set only when a poll changes something", async (t) => {
  const { download, repo, store, file, logs } = await setup(t);
  await download.poll();
  assert.equal(store.triageDue(), true);
  assert.ok(logs.some((entry) => entry.op === "due"));
  const db = new DatabaseSync(file);
  db.exec("UPDATE triage_lock SET due = 0");
  db.close();
  await download.poll();
  assert.equal(store.triageDue(), false);
  repo.comments = [
    {
      issue: 2,
      url: "https://github.com/o/r/issues/2#c1",
      author: "bob",
      body: "reply",
      createdAt: "2026-12-04T09:00:00Z",
    },
  ];
  await download.poll();
  assert.equal(store.triageDue(), true);
});

test("syncIssue stores the issue and its links and does not set the due flag", async (t) => {
  const { download, repo, store } = await setup(t);
  repo.issues = [
    issue(5, {
      comments: [
        {
          author: "bob",
          body: "hi",
          createdAt: "2026-12-04T09:00:00Z",
          url: "https://c/5",
        },
      ],
    }),
  ];
  repo.deps.set(5, [{ repository: "o/r", number: 1, state: "closed" }]);
  const stored = await download.syncIssue(5);
  assert.equal(stored.number, 5);
  assert.equal(stored.comments.length, 1);
  assert.deepEqual(stored.dependencies, [
    { repository: "o/r", number: 1, state: "closed" },
  ]);
  assert.equal(store.triageDue(), false);
  repo.issues = [issue(6, { state: "closed" })];
  await download.syncIssue(6);
  assert.deepEqual(repo.depCalls, [5]);
});

test("fetchIssue stores nothing", async (t) => {
  const { download, repo, store } = await setup(t);
  repo.issues = [issue(5)];
  repo.deps.set(5, [{ repository: "o/r", number: 1, state: "closed" }]);
  const fetched = await download.fetchIssue(5);
  assert.equal(fetched.issue.number, 5);
  assert.deepEqual(fetched.dependencies, [
    { repository: "o/r", number: 1, state: "closed" },
  ]);
  assert.equal(store.issue(5), undefined);
  repo.fail = "view";
  await assert.rejects(download.fetchIssue(5), DownloadError);
});

test("a download that answers with another issue is a DownloadError", async (t) => {
  const { download, repo } = await setup(t);
  repo.issues = [issue(2)];
  repo.viewIssue = async () => structuredClone(issue(2));
  await assert.rejects(download.fetchIssue(1), DownloadError);
});

test("syncIssue throws DownloadError when viewIssue fails", async (t) => {
  const { download, repo } = await setup(t);
  repo.fail = "view";
  await assert.rejects(download.syncIssue(1), DownloadError);
});

test("downloads run one at a time", async (t) => {
  const { download, repo } = await setup(t);
  repo.delayMs = 5;
  await Promise.all([download.poll(), download.syncIssue(1), download.poll()]);
  assert.equal(repo.overlap, false);
});

function fakeClock() {
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  const clock: PollClock = {
    after(ms, fn) {
      const timer = { ms, fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  return { clock, timers };
}

test("startPolling polls at once and then after each interval", async (t) => {
  const { clock, timers } = fakeClock();
  let polls = 0;
  let release: () => void = () => {};
  const download = {
    poll: async () => {
      polls++;
      if (polls === 2) await new Promise<void>((r) => (release = r));
      return { kind: "ok" as const, full: false, changed: [] };
    },
    syncIssue: async () => {
      throw new Error("unused");
    },
  };
  const polling = startPolling({
    download,
    intervalMs: 180_000,
    clock,
    log: () => {},
  });
  assert.equal(polls, 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(timers.length, 1);
  assert.equal(timers[0]!.ms, 180_000);
  timers[0]!.fn();
  assert.equal(polls, 2);
  let stopped = false;
  const stopping = polling.stop().then(() => {
    stopped = true;
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(stopped, false);
  release();
  await stopping;
  assert.equal(timers.length, 1);
  t.diagnostic("stop waited for the running poll");
});

test("parseDuration accepts s, m, and h from 10s to 24h", () => {
  assert.equal(parseDuration("10s"), 10_000);
  assert.equal(parseDuration("3m"), 180_000);
  assert.equal(parseDuration("1h"), 3_600_000);
  assert.equal(parseDuration("24h"), 86_400_000);
  for (const bad of ["9s", "0m", "3", "1d", "25h", "600h", "", "-1m"])
    assert.throws(() => parseDuration(bad), /duration/, bad);
});
