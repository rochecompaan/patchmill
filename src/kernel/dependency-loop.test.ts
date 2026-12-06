import assert from "node:assert/strict";
import { test } from "node:test";
import type { IssueDependency } from "../host/types.ts";
import { closesDependencyLoop } from "./dependency-loop.ts";

const open = (number: number, repository = "o/r"): IssueDependency => ({
  repository,
  number,
  state: "open",
});
const closed = (number: number): IssueDependency => ({
  repository: "o/r",
  number,
  state: "closed",
});

function graph(links: Record<number, IssueDependency[]>) {
  const reads: number[] = [];
  return {
    reads,
    listDependencies: async (n: number) => {
      reads.push(n);
      return links[n] ?? [];
    },
  };
}

const check = (
  links: ReturnType<typeof graph>,
  input: { issue?: number; blocker?: number; repository?: string } = {},
) =>
  closesDependencyLoop({
    issue: input.issue ?? 9,
    blocker: input.blocker ?? 2,
    repository: input.repository ?? "o/r",
    listDependencies: links.listDependencies,
  });

test("#9 blocked by #2, where #2 is blocked by #9, is a loop", async () => {
  assert.equal(await check(graph({ 2: [open(9)] })), true);
});

test("a longer chain #2 → #3 → #9 is a loop", async () => {
  assert.equal(await check(graph({ 2: [open(3)], 3: [open(9)] })), true);
});

test("a closed link is not followed", async () => {
  const links = graph({ 2: [closed(3)], 3: [open(9)] });
  assert.equal(await check(links), false);
  assert.deepEqual(links.reads, [2]);
});

test("a closed link straight to the issue is not a loop", async () => {
  assert.equal(await check(graph({ 2: [closed(9)] })), false);
});

test("a link to another repository is not followed", async () => {
  const links = graph({
    2: [open(3, "o/other"), open(9, "x/r")],
    3: [open(9)],
  });
  assert.equal(await check(links), false);
  assert.deepEqual(links.reads, [2]);
});

test("a cycle without the issue ends, and each issue is read once", async () => {
  const links = graph({
    2: [open(3), open(4)],
    3: [open(2), open(4)],
    4: [open(3)],
  });
  assert.equal(await check(links), false);
  assert.deepEqual(links.reads.sort(), [2, 3, 4]);
});

test("repository names compare in lowercase", async () => {
  assert.equal(
    await check(graph({ 2: [open(9, "O/R")] }), { repository: "o/R" }),
    true,
  );
});

test("a read error rejects", async () => {
  await assert.rejects(
    closesDependencyLoop({
      issue: 9,
      blocker: 2,
      repository: "o/r",
      listDependencies: async () => {
        throw new Error("no network");
      },
    }),
    /no network/,
  );
});
