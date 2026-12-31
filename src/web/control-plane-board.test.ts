import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createGitFixture } from "../../test-support/git-fixture.ts";
import { feedClock } from "../../test-support/feed-clock.ts";
import { parseConfig } from "../config/config.ts";
import { ControlPlaneStore } from "../control-plane/store.ts";
import type { Issue, PullRequest } from "../host/types.ts";
import { runCommand } from "../process/command.ts";
import type { IssueUpdate } from "./api-types.ts";
import { createControlPlaneBoardState } from "./control-plane-board.ts";
import { createFileRunDataSource } from "./file-run-data.ts";

function issue(number: number): Issue {
  return {
    number,
    title: `Issue ${number}`,
    body: `Body ${number}`,
    labels: [],
    state: "open",
    url: `https://github.com/owner/repo/issues/${number}`,
    author: "alice",
    createdAt: "2026-12-01T00:00:00Z",
    comments: [],
  };
}

const pull: PullRequest = {
  number: 30,
  url: "https://github.com/owner/repo/pull/30",
  state: "open",
  draft: false,
  body: "Closes #1",
  headRepository: "owner/repo",
  headBranch: "agent/issue-1-x",
  baseBranch: "main",
};

async function setup(t: TestContext) {
  const git = await createGitFixture();
  t.after(() => rm(git.dir, { recursive: true, force: true }));
  const store = ControlPlaneStore.open({
    path: join(git.dir, "cp.db"),
    repository: "github-gh:github.com/owner/repo",
    now: () => new Date("2026-12-04T10:00:00Z"),
  });
  t.after(() => store.close());
  store.applyDownload({
    full: true,
    startedAt: "2026-12-04T09:00:00.000Z",
    issues: [issue(1), issue(2), issue(3)],
    comments: [],
    pullRequests: [pull],
  });
  const write = (n: number, status: "ready" | "unsuitable") =>
    store.appendStatus(n, {
      ifRevision: store.issue(n)!.revision,
      writeId: `${n}-${status}-${store.issue(n)!.revision}`,
      change: { status },
    });
  const clock = feedClock();
  const warnings: string[] = [];
  const config = parseConfig({ workflow: { stateTracking: "control-plane" } });
  const source = createFileRunDataSource({
    repoRoot: git.repoRoot,
    config,
    host: {
      listOpenIssues: async () => {
        throw new Error("the board must not read the host");
      },
      listOpenPullRequests: async () => {
        throw new Error("the board must not read the host");
      },
    },
    metadata: {
      repository: { name: "owner/repo", url: "https://github.com/owner/repo" },
      baseBranch: "main",
      pushRepository: {
        slug: "owner/repo",
        url: "https://github.com/owner/repo",
      },
    },
    runner: (command, args, options) =>
      runCommand(command, args, { ...options, env: git.env }),
    now: () => new Date("2026-12-04T10:00:00Z"),
    warn: (message) => warnings.push(message),
    clock,
    epoch: () => "e",
    board: createControlPlaneBoardState({ store }),
  });
  return { git, store, write, clock, source, warnings };
}

test("snapshot shows open issues, pull requests, and status from the store", async (t) => {
  const { source, write } = await setup(t);
  write(1, "ready");
  write(2, "unsuitable");
  const snapshot = await source.snapshot();
  assert.deepEqual(
    snapshot.issues.map((i) => i.number),
    [1, 3],
  );
  const first = snapshot.issues[0]!;
  assert.deepEqual(
    first.pullRequests.map((p) => p.number),
    [30],
  );
  const untriaged = snapshot.issues[1]!;
  assert.notDeepEqual(first.column, untriaged.column);
});

test("snapshot reads no run files", async (t) => {
  const { source, git, write } = await setup(t);
  write(1, "ready");
  const dir = join(git.repoRoot, ".patchmill/runs/issue-1");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "progress.json"), "{not json");
  const snapshot = await source.snapshot({ issue: 1 });
  const detail = snapshot.details["1"]!;
  assert.deepEqual(detail.thread, []);
  assert.equal(detail.run, null);
  assert.equal(snapshot.issues[0]!.live, false);
});

test("snapshot says sessions false and uses the store's syncedAt", async (t) => {
  const { source } = await setup(t);
  const snapshot = await source.snapshot();
  assert.equal(snapshot.sessions, false);
  assert.equal(snapshot.syncedAt, "2026-12-04T09:00:00.000Z");
});

test("subscribe reports an update after a status change", async (t) => {
  const { source, write, clock, warnings } = await setup(t);
  const updates: IssueUpdate[] = [];
  const stop = source.subscribe({ issue: 3, lastEventId: null }, (update) =>
    updates.push(update),
  );
  t.after(stop);
  for (let i = 0; i < 50 && updates.length === 0; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(updates[0]?.kind, "reset");
  const before = updates.length;
  write(3, "ready");
  await clock.advance(1000);
  for (let i = 0; i < 500 && updates.length === before; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.ok(
    updates.length > before,
    JSON.stringify({ updates: updates.map((u) => u.kind), w: warnings }),
  );
  assert.equal(updates.at(-1)?.kind, "header");
});

test("snapshot counts the stored comments", async (t) => {
  const { source, store } = await setup(t);
  store.applyDownload({
    full: false,
    startedAt: "2026-12-04T09:30:00.000Z",
    issues: [],
    comments: [1, 2].map((n) => ({
      issue: 1,
      author: "bob",
      body: `Comment ${n}`,
      createdAt: `2026-12-02T00:00:0${n}Z`,
      url: `https://github.com/owner/repo/issues/1#issuecomment-${n}`,
    })),
    pullRequests: [pull],
  });
  assert.deepEqual(
    (await source.snapshot()).issues.map((i) => [i.number, i.commentCount]),
    [
      [1, 2],
      [2, 0],
      [3, 0],
    ],
  );
});

test("issue text comes from the store, not from the host", async (t) => {
  const { source, store, write } = await setup(t);
  store.applyDownload({
    full: false,
    startedAt: "2026-12-04T09:30:00.000Z",
    issues: [],
    comments: [
      {
        issue: 1,
        author: "bob",
        body: "Stored comment",
        createdAt: "2026-12-02T00:00:00Z",
        url: "https://github.com/owner/repo/issues/1#issuecomment-1",
      },
    ],
    pullRequests: [pull],
  });
  const all = t.mock.method(store, "issues");
  const one = t.mock.method(store, "issue");
  const text = await source.issueText!(1);
  assert.equal(all.mock.callCount(), 0, "reads only this issue");
  assert.equal(one.mock.callCount(), 1, "reads it once");
  assert.match(JSON.stringify(text?.description), /Body 1/);
  assert.match(JSON.stringify(text?.comments), /Stored comment/);
  assert.equal(text?.readAt, store.syncedAt());
  assert.equal(text?.stale, false);
  write(2, "unsuitable");
  assert.equal(await source.issueText!(2), null);
  assert.equal(await source.issueText!(99), null);
});

test("the queue follows the selection of the control plane", async (t) => {
  const { source, store, write } = await setup(t);
  for (const n of [1, 2, 3]) write(n, "ready");
  const dependency = { number: 9, state: "closed" as const };
  store.storeDependencies(
    new Map([
      [1, [{ ...dependency, repository: "other/repo" }]],
      [2, [{ ...dependency, repository: "Owner/Repo" }]],
      [3, []],
    ]),
  );
  // Without the pull request of issue 1, no issue is started.
  store.applyDownload({
    full: false,
    startedAt: "2026-12-04T09:30:00.000Z",
    issues: [],
    comments: [],
    pullRequests: [],
  });
  const { queue } = await source.queue!();
  assert.deepEqual(
    queue.sections.map((section) => [
      section.name,
      section.ready.map((line) => line.issue),
      section.waiting.map((line) => [line.issue, line.waitsFor]),
    ]),
    [["Queue", store.selectable(), [[1, "waits for another issue"]]]],
  );
  assert.deepEqual(store.selectable(), [2, 3]);
  assert.equal(queue.next, 2);
  assert.equal(
    queue.note,
    "The control plane starts the oldest ready issue first.",
  );
  store.nextAssignment({ runner: "r", mode: "unattended" });
  assert.equal((await source.queue!()).queue.next, 3);
});

test("a status change during the read does not mix two states", async (t) => {
  const { source, store, write } = await setup(t);
  store.applyDownload({
    full: false,
    startedAt: "2026-12-04T09:30:00.000Z",
    issues: [],
    comments: [],
    pullRequests: [],
  });
  store.storeDependencies(new Map([1, 2, 3].map((n) => [n, []])));
  write(2, "ready");
  // The board read ends with its last synchronous call to the store.
  const syncedAt = store.syncedAt.bind(store);
  t.mock.method(store, "syncedAt", () => {
    queueMicrotask(() => {
      if (store.issue(1)!.status === "untriaged") write(1, "ready");
    });
    return syncedAt();
  });
  const { queue } = await source.queue!();
  assert.deepEqual(store.selectable(), [1, 2], "the change came");
  assert.equal(queue.next, 2);
  assert.deepEqual(
    queue.sections.flatMap(({ waiting }) =>
      waiting.map((line) => [line.issue, line.waitsFor]),
    ),
    [
      [1, "waits for triage"],
      [3, "waits for triage"],
    ],
  );
});
