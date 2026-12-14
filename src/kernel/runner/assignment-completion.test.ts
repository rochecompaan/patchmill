import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { AssignmentRow } from "../../control-plane/protocol.ts";
import {
  branch,
  implement,
  mergePullRequest,
  plan,
  setupRun,
  spec,
  type Scenario,
} from "../../../test-support/run-once-fixture.ts";
import { acquireLock } from "../lock.ts";
import { cleanupMergedIssue, type CleanupResult } from "../merged-cleanup.ts";
import type {
  StatusUpdate,
  TrackedIssue,
  WorkflowState,
} from "../workflow-state.ts";
import {
  checkAssignmentCompletion,
  doneWithoutProofSummary,
  type CompletionInput,
} from "./assignment-completion.ts";

const ASSIGNMENT: AssignmentRow = {
  id: "00000000-0000-4000-8000-000000000001",
  issue: 9,
  runner: "r",
  state: "active",
  mode: "unattended",
  paused: false,
  createdAt: "x",
  updatedAt: "x",
  title: "Add login",
  status: "inProgress",
  issueState: "open",
};

/** A workflow that reads the fake host's issue with a fixed status. */
function workflow(c: Scenario, status: TrackedIssue["status"]) {
  const writes: { n: number; update: StatusUpdate }[] = [];
  const state: WorkflowState = {
    sync: async () => {},
    openIssues: async () => [],
    issue: async (n) => {
      const issue = await c.host.viewIssue(n);
      return {
        ...issue,
        status,
        comments: issue.comments.map((comment) => ({
          ...comment,
          fromPatchmill: false,
        })),
      };
    },
    setStatus: async (n, update) => {
      writes.push({ n, update });
      return [];
    },
  };
  return { state, writes };
}

function input(
  c: Scenario,
  status: TrackedIssue["status"],
  overrides: Partial<CompletionInput> = {},
) {
  const events: string[] = [];
  const logs: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const flow = workflow(c, status);
  const value: CompletionInput = {
    config: c.config,
    deps: c.deps,
    workflow: flow.state,
    client: {
      completeAssignment: async (id, _input, options) => {
        events.push(`complete:${id}`);
        signals.push(options?.signal);
        return { ...ASSIGNMENT, state: "completed" };
      },
    },
    assignment: ASSIGNMENT,
    runnerName: "r",
    acquireLock,
    cleanup: cleanupMergedIssue,
    reportedClosed: new Set(),
    hasIssueWork: async () => true,
    retro: async (issue, end) => {
      events.push(`retro:${issue}:${end.kind}`);
    },
    log: (line) => logs.push(line),
    signal: new AbortController().signal,
    ...overrides,
  };
  return { value, events, logs, signals, writes: flow.writes };
}

async function merged(t: TestContext) {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  assert.equal((await c.run({ issue: 9 })).status, "completed");
  await mergePullRequest(c, branch, { closeIssue: true });
  return c;
}

const fakeCleanup =
  (status: CleanupResult["status"], before?: () => void) =>
  async (): Promise<CleanupResult> => {
    before?.();
    return {
      status,
      warnings: status === "kept" ? ["Kept worktree x."] : [],
      ...(status !== "skipped" ? { merged: { pullRequest: 1 } } : {}),
    };
  };

test("cleaned completes, and the Retro runs before completeAssignment", async (t) => {
  const c = await merged(t);
  const { value, events } = input(c, "done");
  assert.deepEqual(await checkAssignmentCompletion(value), {
    kind: "completed",
  });
  assert.deepEqual(events, ["retro:9:merged", `complete:${ASSIGNMENT.id}`]);
});

test("a renamed issue with a deleted remote head completes from the local branch", async (t) => {
  const c = await merged(t);
  await c.git(["push", "origin", "--delete", branch]);
  await c.mutate((state) => {
    state.issues[0]!.title = "Something else entirely";
  });
  const { value, events } = input(c, "done");
  assert.deepEqual(await checkAssignmentCompletion(value), {
    kind: "completed",
  });
  assert.deepEqual(events, ["retro:9:merged", `complete:${ASSIGNMENT.id}`]);
  assert.equal((await c.git(["branch", "--list", branch])).trim(), "");
});

test("completes after a sweep already removed the worktree", async (t) => {
  const c = await merged(t);
  const lock = await acquireLock(c.lockPath);
  const first = await cleanupMergedIssue({
    ...c.deps,
    config: c.config,
    report: () => {},
    issue: 9,
    branch,
    lock,
  });
  await lock.release();
  assert.equal(first.status, "cleaned");
  const { value, events } = input(c, "done");
  assert.deepEqual(await checkAssignmentCompletion(value), {
    kind: "completed",
  });
  assert.ok(events.includes(`complete:${ASSIGNMENT.id}`));
});

test("a stop after cleanup does not complete", async (t) => {
  const c = await merged(t);
  const controller = new AbortController();
  const { value, events } = input(c, "done", {
    signal: controller.signal,
    cleanup: fakeCleanup("cleaned", () => controller.abort()),
  });
  assert.equal((await checkAssignmentCompletion(value)).kind, "waiting");
  assert.deepEqual(events, []);
});

test("skipped and kept do not complete", async (t) => {
  const c = await merged(t);
  for (const status of ["skipped", "kept"] as const) {
    const { value, events, logs } = input(c, "done", {
      cleanup: fakeCleanup(status),
    });
    assert.equal((await checkAssignmentCompletion(value)).kind, "waiting");
    assert.deepEqual(events, []);
    if (status === "kept") assert.ok(logs.includes("Kept worktree x."));
  }
});

test("an open inProgress or ready issue is open", async (t) => {
  const c = await setupRun(t);
  for (const status of ["inProgress", "ready"] as const)
    assert.deepEqual(await checkAssignmentCompletion(input(c, status).value), {
      kind: "open",
    });
});

test("a held lock is lock-held", async (t) => {
  const c = await setupRun(t);
  const lock = await acquireLock(c.lockPath);
  t.after(() => lock.release());
  assert.deepEqual(
    await checkAssignmentCompletion(input(c, "inProgress").value),
    { kind: "lock-held" },
  );
});

test("done without proof records needsInfo", async (t) => {
  const c = await setupRun(t);
  const { value, writes } = input(c, "done");
  assert.deepEqual(await checkAssignmentCompletion(value), {
    kind: "needs-info",
  });
  assert.deepEqual(writes, [
    {
      n: 9,
      update: { status: "needsInfo", summary: doneWithoutProofSummary(9) },
    },
  ]);
});

test("done with an open pull request that closes the issue waits for review", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  assert.equal((await c.run({ issue: 9 })).status, "completed");
  const { value, writes } = input(c, "done");
  assert.equal((await checkAssignmentCompletion(value)).kind, "waiting");
  assert.deepEqual(writes, []);
});

test("a closed issue without a merge is reported once", async (t) => {
  const c = await setupRun(t);
  await c.mutate((state) => {
    state.issues[0]!.state = "closed";
  });
  const reportedClosed = new Set<number>();
  const logs: string[] = [];
  for (let i = 0; i < 2; i++) {
    const { value, logs: lines } = input(c, "inProgress", { reportedClosed });
    assert.equal((await checkAssignmentCompletion(value)).kind, "waiting");
    logs.push(...lines);
  }
  assert.equal(
    logs.filter((line) => line.includes("closed without a merge")).length,
    1,
  );
});

test("a closed issue without a merge and no work started is a hand-back", async (t) => {
  const c = await setupRun(t);
  await c.mutate((state) => {
    state.issues[0]!.state = "closed";
  });
  const { value } = input(c, "inProgress", {
    hasIssueWork: async () => false,
  });
  assert.deepEqual(await checkAssignmentCompletion(value), {
    kind: "hand-back",
    reason: "Issue #9 closed before work started.",
  });
});

test("ambiguous implementation branches are failed", async (t) => {
  const c = await setupRun(t);
  await c.seed({ "a.txt": "a" }, "agent/issue-9-a");
  await c.seed({ "b.txt": "b" }, "agent/issue-9-b");
  const result = await checkAssignmentCompletion(input(c, "inProgress").value);
  assert.equal(result.kind, "failed");
});

test("a merge proof with a stale open issue copy cleans up, and never records needsInfo", async (t) => {
  const c = await merged(t);
  const { value, events, writes } = input(c, "done");
  const host = value.workflow;
  value.workflow = {
    ...host,
    issue: async (n) => ({ ...(await host.issue(n)), state: "open" }),
  };
  assert.deepEqual(await checkAssignmentCompletion(value), {
    kind: "completed",
  });
  assert.deepEqual(writes, []);
  assert.ok(events.includes(`complete:${ASSIGNMENT.id}`));
});

test("a merge proof whose issue is still open on the host waits", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  assert.equal((await c.run({ issue: 9 })).status, "completed");
  await mergePullRequest(c, branch);
  const { value, events, writes } = input(c, "done");
  assert.equal((await checkAssignmentCompletion(value)).kind, "waiting");
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
});

test("the Retro gets the stop signal", async (t) => {
  const c = await merged(t);
  const controller = new AbortController();
  let seen: AbortSignal | undefined;
  const { value } = input(c, "done", {
    signal: controller.signal,
    retro: async (_issue, _end, signal) => {
      seen = signal;
    },
  });
  await checkAssignmentCompletion(value);
  assert.equal(seen, controller.signal);
});

test("a merge into another base is no proof, and a done issue moves to needsInfo", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  assert.equal((await c.run({ issue: 9 })).status, "completed");
  await mergePullRequest(c, branch, { closeIssue: false });
  await c.mutate((state) => {
    const pr = state.pullRequests.find((p) => p.headBranch === branch)!;
    pr.baseBranch = "release";
  });
  const { value, events, writes } = input(c, "done");
  assert.deepEqual(await checkAssignmentCompletion(value), {
    kind: "needs-info",
  });
  assert.equal(writes[0]?.update.status, "needsInfo");
  assert.deepEqual(events, []);
});

test("the stop signal reaches the completion request", async (t) => {
  const c = await merged(t);
  const { value, signals } = input(c, "done");
  await checkAssignmentCompletion(value);
  assert.deepEqual(signals, [value.signal]);
});
