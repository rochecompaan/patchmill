import assert from "node:assert/strict";
import { test } from "node:test";
import type { Issue } from "../host/types.ts";
import { createIssueTextCache } from "./issue-text-cache.ts";

function setup() {
  let time = Date.parse("2026-12-04T10:00:00Z");
  let failure: Error | null = null;
  const calls: number[] = [];
  const warnings: string[] = [];
  const cache = createIssueTextCache({
    host: {
      async viewIssue(number) {
        calls.push(number);
        await Promise.resolve();
        if (failure) throw failure;
        return { number, title: `Read ${calls.length}` } as Issue;
      },
    },
    now: () => new Date(time),
    warn: (message) => warnings.push(message),
  });
  return {
    cache,
    calls,
    warnings,
    pass: (seconds: number) => (time += seconds * 1000),
    fail: (error: Error | null) => (failure = error),
  };
}

test("readers at the same time share one host request", async () => {
  const { cache, calls } = setup();
  const [a, b] = await Promise.all([cache.read(1), cache.read(1)]);
  assert.deepEqual(a, b);
  assert.deepEqual(calls, [1]);
});

test("an answer lasts 30 seconds", async () => {
  const { cache, calls, pass } = setup();
  await cache.read(1);
  pass(29);
  await cache.read(1);
  assert.equal(calls.length, 1);
  pass(1);
  assert.deepEqual(await cache.read(1), {
    issue: { number: 1, title: "Read 2" },
    readAt: "2026-12-04T10:00:30.000Z",
    stale: false,
  });
});

test("a failed host gives the earlier answer, and is tried again", async () => {
  const { cache, calls, pass, fail } = setup();
  await cache.read(1);
  pass(30);
  fail(Error("secret output"));
  const stale = await cache.read(1);
  assert.equal(stale.issue.title, "Read 1");
  assert.equal(stale.readAt, "2026-12-04T10:00:00.000Z");
  assert.equal(stale.stale, true);
  fail(null);
  assert.equal((await cache.read(1)).stale, false);
  assert.equal(calls.length, 3);
});

test("a failed first read does not repeat the command output", async () => {
  const { cache, warnings, fail } = setup();
  fail(Error("secret output"));
  await assert.rejects(cache.read(1), {
    message: "Could not read the issue from the host.",
  });
  assert.deepEqual(warnings, ["Could not read issue #1 from the host."]);
});

test("the cache keeps the 50 issues that were read last", async () => {
  const { cache, calls } = setup();
  for (let n = 1; n <= 50; n += 1) await cache.read(n);
  await cache.read(1);
  await cache.read(51);
  assert.equal(calls.length, 51);
  await cache.read(1);
  assert.equal(calls.length, 51);
  await cache.read(2);
  assert.equal(calls.length, 52);
});
