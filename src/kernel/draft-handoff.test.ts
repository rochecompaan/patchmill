import assert from "node:assert/strict";
import { test } from "node:test";
import { skippedApprovals } from "../../test-support/approvals.ts";
import { draftHandoffApplies, handOffDraft } from "./draft-handoff.ts";
import type { Facts } from "./facts.ts";
import type { HumanChannel } from "./human-channel.ts";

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
    number: 4,
    url: "https://x/pr/4",
    state: "open",
    draft: true,
    body: "Closes #9",
    headRepository: "o/r",
    headBranch: "agent/issue-9-x",
    baseBranch: "main",
  },
};
const refreshed: Facts = {
  ...facts,
  pullRequest: { ...facts.pullRequest!, draft: false },
};

function setup(answer: "ready" | "draft", fail?: Error) {
  const calls: string[] = [];
  const human = {
    async choosePullRequestReadiness(input) {
      calls.push(`ask:${input.pullRequest.number}:${input.draftFirst}`);
      return answer;
    },
    notify(text: string) {
      calls.push(`notify:${text}`);
    },
  } as Pick<HumanChannel, "choosePullRequestReadiness" | "notify">;
  const host = {
    async markPullRequestReady(n: number) {
      calls.push(`ready:${n}`);
      if (fail) throw fail;
    },
  };
  const refresh = async () => {
    calls.push("refresh");
    return refreshed;
  };
  return { calls, human, host, refresh };
}

test("a ready PR is not asked about", async () => {
  const { calls, human, host, refresh } = setup("ready");
  const ready = refreshed;
  assert.equal(
    await handOffDraft({
      facts: ready,
      issue: 9,
      draftFirst: false,
      host,
      human,
      refresh,
    }),
    ready,
  );
  assert.deepEqual(calls, []);
});

test("ready marks the PR ready and refreshes facts", async () => {
  const { calls, human, host, refresh } = setup("ready");
  assert.equal(
    await handOffDraft({
      facts,
      issue: 9,
      draftFirst: true,
      host,
      human,
      refresh,
    }),
    refreshed,
  );
  assert.deepEqual(calls, ["ask:4:true", "ready:4", "refresh"]);
});

test("draft makes no host write", async () => {
  const { calls, human, host, refresh } = setup("draft");
  assert.equal(
    await handOffDraft({
      facts,
      issue: 9,
      draftFirst: false,
      host,
      human,
      refresh,
    }),
    facts,
  );
  assert.deepEqual(calls, ["ask:4:false"]);
});

test("a host failure notifies and keeps the draft", async () => {
  const { calls, human, host, refresh } = setup(
    "ready",
    new Error("gh: not allowed"),
  );
  assert.equal(
    await handOffDraft({
      facts,
      issue: 9,
      draftFirst: false,
      host,
      human,
      refresh,
    }),
    facts,
  );
  assert.equal(calls.length, 3);
  assert.match(calls[2]!, /^notify:.*gh: not allowed/);
  assert.match(calls[2]!, /draft/);
});

test("a Draft handoff applies only to implementation, by mode, key, or a resolved draft", () => {
  const base = {
    phase: "implementation" as const,
    interactive: false,
    implementationDraft: false,
    conflictResolution: false,
    pullRequest: facts.pullRequest,
  };
  assert.equal(draftHandoffApplies(base), false);
  assert.equal(draftHandoffApplies({ ...base, interactive: true }), true);
  assert.equal(
    draftHandoffApplies({ ...base, implementationDraft: true }),
    true,
  );
  assert.equal(
    draftHandoffApplies({ ...base, conflictResolution: true }),
    true,
  );
  assert.equal(
    draftHandoffApplies({
      ...base,
      conflictResolution: true,
      pullRequest: refreshed.pullRequest,
    }),
    false,
  );
  assert.equal(
    draftHandoffApplies({ ...base, phase: "planning", interactive: true }),
    false,
  );
});
