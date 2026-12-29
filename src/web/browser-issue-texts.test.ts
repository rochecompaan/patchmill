import assert from "node:assert/strict";
import { test } from "node:test";
import type { IssueTextResponse } from "./api-types.ts";
import { createIssueTexts } from "../../web/issue-texts.js";

const settled = () => new Promise<void>((done) => setImmediate(done));
const answer = (
  issue: number,
  comments: string[] = [],
  readAt = "2026-12-28T10:00:00.000Z",
): IssueTextResponse => {
  const post = (text: string) => ({
    author: "ada",
    at: "2026-12-28T09:00:00.000Z",
    url: null,
    blocks: [
      {
        kind: "paragraph" as const,
        content: [{ kind: "text" as const, text }],
      },
    ],
  });
  return {
    schemaVersion: 1,
    number: issue,
    title: `Issue ${issue}`,
    url: `https://host/issues/${issue}`,
    hostName: "GitHub",
    description: post("Text"),
    comments: comments.map(post),
    readAt,
    stale: false,
  };
};

/** A store with requests that the test answers, and a clock that it moves. */
function fixture() {
  const requests: {
    issue: number;
    resolve: (text: IssueTextResponse) => void;
    reject: (error: Error) => void;
  }[] = [];
  const changed: number[] = [];
  const timers = new Map<object, { at: number; fn: () => void }>();
  let now = 0;
  let visible = true;
  const texts = createIssueTexts({
    load: (issue) =>
      new Promise((resolve, reject) => {
        requests.push({ issue, resolve, reject });
      }),
    changed: (issue) => changed.push(issue),
    visible: () => visible,
    clock: {
      now: () => now,
      after(ms, fn) {
        const key = {};
        timers.set(key, { at: now + ms, fn });
        return () => timers.delete(key);
      },
    },
  });
  return {
    texts,
    changed,
    timers,
    loads: () => requests.map((r) => r.issue),
    async answer(index: number, text: IssueTextResponse | Error) {
      const request = requests[index]!;
      if (text instanceof Error) request.reject(text);
      else request.resolve(text);
      await settled();
    },
    tick(seconds: number) {
      now += seconds * 1000;
      for (const [key, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(key);
          timer.fn();
        }
    },
    setVisible(next: boolean) {
      visible = next;
      texts.visibilityChanged();
    },
  };
}

test("a shown issue loads once", async () => {
  const f = fixture();
  f.texts.show([1]);
  f.texts.show([1]);
  assert.deepEqual(f.loads(), [1]);
  assert.equal(f.texts.get(1).status, "loading");
  await f.answer(0, answer(1));
  f.texts.show([1]);
  assert.deepEqual(f.loads(), [1]);
  assert.equal(f.texts.get(1).status, "ready");
  assert.deepEqual(f.changed, [1]);
});

test("a late answer for an issue that is not shown is ignored", async () => {
  const f = fixture();
  f.texts.show([1]);
  f.texts.show([2]);
  await f.answer(0, answer(1));
  assert.deepEqual(f.changed, []);
  assert.deepEqual(f.texts.get(2), { status: "loading", text: null });
  // Shown again, it is a new visit, and the first answer does not count.
  f.texts.show([1]);
  assert.deepEqual(f.texts.get(1), { status: "loading", text: null });
  assert.deepEqual(f.loads(), [1, 2, 1]);
});

test("shown issues load again after a minute, and only a change is told", async () => {
  const f = fixture();
  f.texts.show([1]);
  await f.answer(0, answer(1));
  f.tick(60);
  assert.deepEqual(f.loads(), [1, 1]);
  assert.equal(f.texts.get(1).status, "ready", "no loading line");
  await f.answer(1, answer(1, [], "2026-12-28T10:01:00.000Z"));
  assert.deepEqual(f.changed, [1]);
  f.tick(60);
  await f.answer(2, answer(1, ["New"]));
  assert.deepEqual(f.changed, [1, 1]);
  assert.equal(f.texts.get(1).text?.comments.length, 1);
});

test("a hidden tab does not load, and catches up when it is visible", async () => {
  const f = fixture();
  f.texts.show([1]);
  await f.answer(0, answer(1));
  f.setVisible(false);
  f.tick(90);
  assert.deepEqual(f.loads(), [1]);
  f.setVisible(true);
  assert.deepEqual(f.loads(), [1, 1]);
  await f.answer(1, answer(1));
  f.setVisible(false);
  f.tick(10);
  f.setVisible(true);
  assert.deepEqual(f.loads(), [1, 1], "a minute has not passed");
  f.tick(50);
  assert.deepEqual(f.loads(), [1, 1, 1]);
});

test("a failed first load can be tried again", async () => {
  const f = fixture();
  f.texts.show([1]);
  await f.answer(0, Error("down"));
  assert.deepEqual(f.texts.get(1), { status: "error", text: null });
  f.texts.retry(1);
  assert.equal(f.texts.get(1).status, "loading");
  await f.answer(1, answer(1));
  assert.equal(f.texts.get(1).status, "ready");
  assert.deepEqual(f.changed, [1, 1, 1]);
});

test("a failed later load keeps the text, and the next one clears the error", async () => {
  const f = fixture();
  f.texts.show([1]);
  await f.answer(0, answer(1));
  f.tick(60);
  await f.answer(1, Error("down"));
  assert.equal(f.texts.get(1).status, "error");
  assert.equal(f.texts.get(1).text?.title, "Issue 1");
  f.tick(60);
  await f.answer(2, answer(1));
  assert.equal(f.texts.get(1).status, "ready");
  assert.deepEqual(f.changed, [1, 1, 1]);
});

test("the state stays the same until the reader can see a change", async () => {
  const f = fixture();
  f.texts.show([1]);
  await f.answer(0, answer(1));
  const first = f.texts.get(1);
  f.tick(60);
  await f.answer(1, answer(1, [], "2026-12-28T10:01:00.000Z"));
  assert.equal(f.texts.get(1), first);
  // The line about a failed check shows when the text was last read.
  f.tick(60);
  await f.answer(2, Error("down"));
  assert.equal(f.texts.get(1).text?.readAt, "2026-12-28T10:01:00.000Z");
  f.tick(60);
  const stale = (readAt: string) => ({ ...answer(1, [], readAt), stale: true });
  await f.answer(3, stale("2026-12-28T10:03:00.000Z"));
  f.tick(60);
  await f.answer(4, stale("2026-12-28T10:04:00.000Z"));
  assert.equal(f.texts.get(1).text?.readAt, "2026-12-28T10:04:00.000Z");
  assert.deepEqual(f.changed, [1, 1, 1, 1]);
});

test("nothing loads when no issue is shown, or after dispose", async () => {
  const f = fixture();
  f.texts.show([1]);
  await f.answer(0, answer(1));
  f.texts.show([]);
  assert.equal(f.timers.size, 0);
  f.texts.show([1]);
  f.texts.dispose();
  await f.answer(1, answer(1));
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.changed, [1]);
});
