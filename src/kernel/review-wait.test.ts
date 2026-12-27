import assert from "node:assert/strict";
import { test } from "node:test";
import { skippedApprovals } from "../../test-support/approvals.ts";
import type { Facts } from "./facts.ts";
import { isReviewWait, reviewWaitMessage } from "./review-wait.ts";

test("the first message names the PR, the merger, continue, cleanup, changes and stop", () => {
  assert.equal(
    reviewWaitMessage({ url: "https://x/pr/1", issue: 9, recheck: false }),
    `Pull request ready for review: https://x/pr/1

- You review and merge the pull request. Patchmill does not check for the merge by itself.
- After the merge, tell me to continue. Patchmill then confirms the merge and removes the worktrees and branches of issue #9.
- If the pull request needs changes, tell me what to change. I make the changes on the issue branch and push them. The wait continues.
- To stop the wait, quit or pause the session. The next start of issue #9 continues the wait.`,
  );
});

test("the recheck message says the PR is not merged yet", () => {
  assert.equal(
    reviewWaitMessage({ url: "https://x/pr/1", issue: 9, recheck: true }),
    `Pull request https://x/pr/1 is not merged yet. The wait continues.

- Merge the pull request, then tell me to continue.
- If the pull request needs changes, tell me what to change.
- To stop the wait, quit or pause the session.`,
  );
});

const facts: Facts = {
  branch: "agent/issue-9-x",
  remoteBranchExists: true,
  worktree: "/worktree",
  baseBranch: "main",
  approvals: skippedApprovals,
  expectedSpecPath: "docs/specs/x.md",
  expectedPlanPath: "docs/plans/x.md",
  stage: "implementation",
  pullRequest: {
    number: 1,
    url: "https://x/pr/1",
    state: "open",
    draft: true,
    body: "Closes #9",
    headRepository: "o/r",
    headBranch: "agent/issue-9-x",
    baseBranch: "main",
  },
};
const repository = { owner: "o", repo: "r" };

test("isReviewWait accepts an open draft that closes the issue", () => {
  assert.equal(isReviewWait(facts, 9, repository), true);
});

test("isReviewWait rejects an open draft without a closing reference", () => {
  const pullRequest = { ...facts.pullRequest!, body: "Refs #9" };
  assert.equal(isReviewWait({ ...facts, pullRequest }, 9, repository), false);
});

test("the draft message names the draft and how to mark it ready", () => {
  assert.equal(
    reviewWaitMessage({
      url: "https://x/pr/1",
      issue: 9,
      recheck: false,
      draft: true,
    }),
    `Draft pull request open for review: https://x/pr/1

- You review and merge the pull request. Patchmill does not check for the merge by itself.
- The pull request is a draft. When you want it ready for review, tell me to mark it ready.
- After the merge, tell me to continue. Patchmill then confirms the merge and removes the worktrees and branches of issue #9.
- If the pull request needs changes, tell me what to change. I make the changes on the issue branch and push them. The wait continues.
- To stop the wait, quit or pause the session. The next start of issue #9 continues the wait.`,
  );
});
