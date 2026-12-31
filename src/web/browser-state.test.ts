import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseRoute,
  presentationFor,
  createDraftStore,
} from "../../web/state.js";
import { createPageController } from "../../web/controller.js";
import { ApiRequestError } from "../../web/api.js";
import { createSampleRunDataSource } from "./sample-data.ts";
import type {
  BoardResponse,
  IssueResponse,
  QueueResponse,
} from "./api-types.ts";
import type { PageState } from "../../web/controller.js";
test("routing, per-issue drafts, and controls follow every sample state", async () => {
  const s = await createSampleRunDataSource().snapshot();
  const expected: Record<number, [string | null, string, boolean]> = {
    206: ["start", "disabled", false],
    250: ["pause", "enabled", true],
    227: ["pause", "enabled", false],
    901: ["resume", "disabled", false],
    210: ["pause", "enabled", false],
    276: ["pause", "enabled", true],
    263: ["terminal", "terminal", false],
    231: [null, "finished", false],
    247: ["retry", "disabled", false],
  };
  for (const [number, want] of Object.entries(expected)) {
    const p = presentationFor(s.details[number]!.summary);
    assert.deepEqual([p.header, p.composer, p.stopReply], want);
  }
  const drafts = createDraftStore();
  drafts.set(250, "mine");
  assert.equal(drafts.get(227), "");
  assert.equal(drafts.get(250), "mine");
  assert.deepEqual(parseRoute("#/issue/227?artifact=spec"), {
    view: "issue",
    number: 227,
    artifactId: "spec",
  });
  assert.deepEqual(parseRoute("#/issue/1e2"), { view: "not-found" });
});
test("stale successes cannot replace a newer issue or restore data after auth loss", async () => {
  const s = await createSampleRunDataSource().snapshot();
  const meta = {
    schemaVersion: 1 as const,
    source: s.source,
    repository: s.repository,
    revision: s.revision,
    syncedAt: s.syncedAt,
  };
  const resolvers = new Map<number, (value: IssueResponse) => void>();
  let state: PageState | undefined;
  const c = createPageController({
    api: {
      board: async () => ({ ...meta, issues: s.issues }),
      issue: (number) =>
        new Promise((resolve) => resolvers.set(number, resolve)),
    },
    onState: (value) => (state = value),
    visible: () => true,
    clock: { after: () => () => {} },
  });
  const a = c.navigate({ view: "issue", number: 227, artifactId: null }),
    b = c.navigate({ view: "issue", number: 250, artifactId: null });
  resolvers.get(250)!({ ...meta, issue: s.details["250"]! });
  await b;
  resolvers.get(227)!({ ...meta, issue: s.details["227"]! });
  await a;
  assert.equal(state?.issue?.issue.summary.number, 250);
  let resolveBoard!: (value: BoardResponse) => void;
  const d = createPageController({
    api: {
      board: () => new Promise((resolve) => (resolveBoard = resolve)),
      issue: async () => {
        throw new ApiRequestError(401);
      },
    },
    onState: (value) => (state = value),
    visible: () => true,
    clock: { after: () => () => {} },
  });
  const pending = d.navigate({ view: "board" });
  await d.navigate({ view: "issue", number: 227, artifactId: null });
  resolveBoard({ ...meta, issues: s.issues });
  await pending;
  assert.equal(state?.status, "unauthorized");
  assert.equal(state?.board, null);
  c.dispose();
  d.dispose();
});
test("unchanged responses do not redraw while changed payload data still publishes", async () => {
  const s = await createSampleRunDataSource().snapshot();
  let board: BoardResponse = {
    schemaVersion: 1,
    source: s.source,
    repository: s.repository,
    revision: s.revision,
    syncedAt: null,
    issues: s.issues,
  };
  const states: PageState[] = [];
  const controller = createPageController({
    api: {
      board: async () => structuredClone(board),
      issue: async () => assert.fail(),
    },
    onState: (state) => states.push(state),
    visible: () => false,
    clock: { after: () => () => {} },
  });
  await controller.navigate({ view: "board" });
  const initial = states.length;
  await controller.retry();
  assert.equal(states.length, initial);
  board = {
    ...board,
    repository: { ...board.repository, name: "other/repository" },
  };
  await controller.retry();
  assert.equal(states.length, initial + 1);
  assert.equal(states.at(-1)?.board?.repository.name, "other/repository");
  controller.dispose();
});

test("board polling stops while hidden, resumes once, and disposes its timer", async () => {
  const s = await createSampleRunDataSource().snapshot();
  let calls = 0,
    visible = true;
  let job: (() => void) | null = null;
  const c = createPageController({
    api: {
      board: async () => {
        calls++;
        return {
          schemaVersion: 1,
          source: s.source,
          repository: s.repository,
          revision: s.revision,
          syncedAt: null,
          issues: s.issues,
        };
      },
      issue: async () => assert.fail(),
    },
    onState: () => {},
    visible: () => visible,
    clock: {
      after: (ms, fn) => {
        assert.equal(ms, 15000);
        job = fn;
        return () => (job = null);
      },
    },
  });
  await c.navigate({ view: "board" });
  assert.equal(calls, 1);
  assert.ok(job);
  visible = false;
  c.visibilityChanged();
  assert.equal(job, null);
  visible = true;
  c.visibilityChanged();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.ok(job);
  c.dispose();
  assert.equal(job, null);
});

async function queueFixture() {
  const { snapshot, queue } = await createSampleRunDataSource().queue!();
  const board: BoardResponse = {
    schemaVersion: 1,
    source: snapshot.source,
    repository: snapshot.repository,
    revision: snapshot.revision,
    syncedAt: null,
    issues: snapshot.issues,
  };
  const answer: { queue: QueueResponse } = { queue: { ...board, queue } };
  const calls: string[] = [];
  const states: PageState[] = [];
  const delays: number[] = [];
  const view = { now: "queue" };
  /** Holds back the next board answer when it is set. */
  const held: { board?: Promise<BoardResponse>; signal?: AbortSignal } = {};
  const controller = createPageController({
    api: {
      board: (signal?: AbortSignal) => {
        calls.push("board");
        if (signal) held.signal = signal;
        return held.board ?? Promise.resolve(board);
      },
      queue: async () => {
        calls.push("queue");
        return answer.queue;
      },
      issue: async () => assert.fail(),
    },
    view: () => view.now,
    onState: (state) => states.push(state),
    visible: () => true,
    clock: {
      after: (ms) => {
        delays.push(ms);
        return () => {};
      },
    },
  });
  return { controller, board, answer, calls, states, delays, view, held };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the Queue view loads the queue, and sooner while it is pending", async () => {
  const f = await queueFixture();
  await f.controller.navigate({ view: "board" });
  assert.deepEqual(f.calls, ["queue"]);
  assert.deepEqual(f.states.at(-1)?.board, f.answer.queue);
  const { queue } = f.answer.queue;
  f.answer.queue = { ...f.answer.queue, queue: { ...queue, pending: true } };
  await f.controller.retry();
  assert.deepEqual(f.delays, [15000, 2000]);
  f.controller.dispose();
});

test("a change to Queue drops the board request that still runs", async () => {
  const f = await queueFixture();
  f.view.now = "rows";
  let answerBoard!: (value: BoardResponse) => void;
  f.held.board = new Promise((resolve) => (answerBoard = resolve));
  const first = f.controller.navigate({ view: "board" });
  f.view.now = "queue";
  f.controller.viewChanged();
  assert.equal(f.held.signal?.aborted, true);
  await settle();
  const count = f.states.length;
  answerBoard({ ...f.board, issues: [] });
  await first;
  assert.deepEqual(f.calls, ["board", "queue"]);
  assert.equal(f.states.length, count);
  assert.deepEqual(f.states.at(-1)?.board, f.answer.queue);
  f.controller.dispose();
});

test("a change of the view keeps the board on the page", async () => {
  const f = await queueFixture();
  await f.controller.navigate({ view: "board" });
  const count = f.states.length;
  f.view.now = "rows";
  f.controller.viewChanged();
  // A return to Queue may not show the old order as the present one.
  assert.equal(f.states.at(-1)?.board?.queue, undefined);
  await settle();
  const later = f.states.slice(count);
  assert.ok(later.every(({ status, board }) => status === "ready" && board));
  // Columns and Rows show the same data.
  f.view.now = "columns";
  f.controller.viewChanged();
  await settle();
  assert.deepEqual(f.calls, ["queue", "board"]);
  f.controller.dispose();
});
