import assert from "node:assert/strict";
import { test } from "node:test";
import { skippedApprovals } from "../../test-support/approvals.ts";
import { planningGateComment } from "./comments.ts";
import type { Facts } from "./facts.ts";

const facts: Facts = {
  branch: "agent/issue-9--spec",
  remoteBranchExists: true,
  worktree: "/worktree",
  baseBranch: "main",
  specPath: "docs/specs/x.md",
  approvals: skippedApprovals,
  expectedSpecPath: "docs/specs/x.md",
  expectedPlanPath: "docs/plans/x.md",
  stage: "spec",
  pullRequest: {
    number: 1,
    url: "https://x/pr/1",
    state: "open",
    draft: false,
    body: "Refs #9",
    headRepository: "o/r",
    headBranch: "agent/issue-9--spec",
    baseBranch: "main",
  },
};

test("an open draft planning pull request asks for ready and merge", () => {
  const pullRequest = { ...facts.pullRequest!, draft: true };
  assert.equal(
    planningGateComment({ ...facts, pullRequest }).split("\n\n")[0],
    "The spec pull request is a draft. Mark it ready and merge it before continuing.",
  );
});

test("an open ready planning pull request keeps the waiting text", () => {
  assert.match(
    planningGateComment(facts),
    /^The spec pull request is ready\. Waiting for it to be merged/,
  );
});
