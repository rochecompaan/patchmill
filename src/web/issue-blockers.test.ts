import assert from "node:assert/strict";
import { test } from "node:test";
import { boardIssue } from "../../test-support/board-fixture.ts";
import type { IssueDependency } from "../host/types.ts";
import { createIssueBlockers } from "./issue-blockers.ts";

const dependency = (state: "open" | "closed"): IssueDependency => ({
  repository: "owner/repo",
  number: 1,
  state,
});

function setup(read: (issue: number) => Promise<IssueDependency[]>) {
  const reads: number[] = [];
  const warnings: string[] = [];
  const clock = { now: 0 };
  return {
    reads,
    warnings,
    clock,
    count: createIssueBlockers({
      host: {
        listIssueDependencies: (issue) => {
          reads.push(issue);
          return read(issue);
        },
      },
      now: () => new Date(clock.now),
      warn: (message) => warnings.push(message),
    }),
  };
}

test("the count of the listing needs no read", async () => {
  const f = setup(async () => []);
  assert.equal(await f.count({ ...boardIssue(1), openBlockerCount: 2 }), 2);
  assert.deepEqual(f.reads, []);
});

test("at most four reads are open, and answers last a minute", async () => {
  let open = 0;
  let most = 0;
  const f = setup(async () => {
    most = Math.max(most, ++open);
    await new Promise((done) => setTimeout(done, 5));
    open--;
    return [dependency("open"), dependency("closed")];
  });
  const all = () =>
    Promise.all([1, 2, 3, 4, 5, 6].map((n) => f.count(boardIssue(n))));
  assert.deepEqual(await all(), [1, 1, 1, 1, 1, 1]);
  assert.equal(most, 4);
  f.clock.now = 59_999;
  await all();
  assert.equal(f.reads.length, 6);
  f.clock.now = 60_000;
  await all();
  assert.equal(f.reads.length, 12);
});

test("a failed read gives null and one warning", async () => {
  const f = setup(async () => {
    throw new Error("private detail");
  });
  assert.equal(await f.count(boardIssue(1)), null);
  assert.equal(await f.count(boardIssue(1)), null);
  assert.equal(f.reads.length, 1);
  f.clock.now = 60_000;
  assert.equal(await f.count(boardIssue(1)), null);
  assert.deepEqual(f.warnings, [
    "Could not read the dependencies of issue #1.",
  ]);
});
