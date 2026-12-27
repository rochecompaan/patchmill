import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, mock } from "node:test";
import {
  setupRun,
  spec,
  plan,
  done,
  branch,
  implement,
  merge,
  mergePullRequest,
  kernelComments,
  type Scenario,
} from "../../test-support/run-once-fixture.ts";
import { fakeHuman } from "../../test-support/fake-human.ts";
import { acquireLock, LockHeldError, probeIssueLock } from "./lock.ts";
import type { RunSnapshot, WaitTracker } from "./run-snapshot.ts";

const specBranch = "agent/issue-9-add-login--spec";
const planning = (files: Record<string, string>, pr = false) => ({
  writeFiles: files,
  commit: "Planning",
  push: true,
  ...(pr ? { pullRequest: { draft: false, body: "Refs #9" } } : {}),
  result: done,
});
async function ready(c: Scenario) {
  await c.seed({ [spec]: "spec", [plan]: "plan", "login.ts": "code" });
  await c.mutate((s) => {
    s.issues[0]!.labels = ["agent-done"];
    s.pullRequests.push({
      number: 1,
      url: "https://example.invalid/1",
      state: "open",
      draft: false,
      body: "Closes #9",
      headRepository: "fixture/repo",
      headBranch: branch,
      baseBranch: "main",
    });
  });
}

test("spec gate waits in the attempt and continues after the merge", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }, true),
    planning({ [plan]: "plan" }),
    implement,
  ]);
  c.config.workflow.specApproval.required = true;
  const messages: string[] = [];
  const human = fakeHuman(c, {
    onWait: async (wait, n) => {
      if (wait.kind !== "gate") return "quit";
      messages.push(wait.message);
      if (n === 2) await merge(c, specBranch);
      return "continue";
    },
  });
  await c.run({ issue: 9 }, { human });
  assert.deepEqual(human.calls, [
    "planning",
    "wait:gate",
    "wait:gate",
    "planning",
    "implementation",
    "wait:review",
  ]);
  assert.equal(messages[0], messages[1]);
  assert.equal(
    messages[0]!.split("Spec approval: required, repository default.").length,
    2,
    "the gate message has the line of its own stage once",
  );
  assert.doesNotMatch(messages[0]!, /Plan approval:/);
  assert.equal((await c.records()).result.sessions.length, 3);
});

test("a verified PR gets agent-done at once and the run waits for the merge", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  let waited = false;
  const human = fakeHuman(c, {
    onWait: async (wait) => {
      waited = true;
      assert.equal(wait.kind, "review");
      assert.match(wait.message, /^Pull request ready for review: https:/);
      assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-done"]);
      assert.equal(kernelComments(c).length, 1);
      assert.match(
        c.host.state().pullRequests[0]!.body,
        /patchmill-run-cost:start/,
      );
      await assert.rejects(acquireLock(c.lockPath), LockHeldError);
      await mergePullRequest(c);
      return "continue";
    },
  });
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.equal(waited, true);
  assert.equal(kernelComments(c).length, 1);
});

test("a merged review wait reports the cleanup result", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const human = fakeHuman(c, {
    onWait: async () => {
      await mergePullRequest(c, branch, { closeIssue: true });
      return "continue";
    },
  });
  const snapshots: RunSnapshot[] = [];
  assert.equal(
    (await c.run({ issue: 9 }, { human, observe: (s) => snapshots.push(s) }))
      .status,
    "completed",
  );
  assert.equal(snapshots.at(-1)!.state, "ended");
  assert.equal(snapshots.at(-1)!.cleanup, "cleaned");
});

test("a restart in the review wait removes in-progress and starts no session", async (t) => {
  const c = await setupRun(t);
  await ready(c);
  const messages: string[] = [];
  const human = fakeHuman(c, {
    onWait: async (wait) => {
      messages.push(wait.message);
      return "quit";
    },
  });
  const snapshots: RunSnapshot[] = [];
  await c.run({ issue: 9 }, { human, observe: (s) => snapshots.push(s) });
  assert.deepEqual(human.calls, ["wait:review"]);
  assert.match(messages[0]!, /^Pull request ready for review:/);
  assert.equal(snapshots.at(-1)!.cleanup, "skipped");
  assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-done"]);
  assert.equal(kernelComments(c).length, 0);
  assert.equal((await c.records()).result.sessions.length, 0);
});

for (const change of [
  "closed",
  "wrong base",
  "merged without closing",
] as const) {
  test(`${change} during review replaces agent-done with needs-info`, async (t) => {
    const c = await setupRun(t, [implement]);
    await c.seed({ [spec]: "spec", [plan]: "plan" });
    const human = fakeHuman(c, {
      onWait: async () => {
        await c.mutate((s) => {
          const pr = s.pullRequests[0]!;
          if (change === "closed") pr.state = "closed";
          if (change === "wrong base") pr.baseBranch = "release";
          if (change === "merged without closing") {
            pr.state = "merged";
            pr.body = "Refs #9";
          }
        });
        return "continue";
      },
    });
    await c.run({ issue: 9 }, { human });
    assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
    assert.equal(kernelComments(c).length, 2);
  });
}

test("review continue on an open PR waits again; quit publishes nothing more", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const messages: string[] = [];
  const human = fakeHuman(c, {
    onWait: async (wait, n) => {
      messages.push(wait.message);
      return n === 1 ? "continue" : "quit";
    },
  });
  await c.run({ issue: 9 }, { human });
  assert.deepEqual(human.calls, [
    "implementation",
    "wait:review",
    "wait:review",
  ]);
  assert.match(messages[0]!, /^Pull request ready for review:/);
  assert.match(messages[1]!, /is not merged yet/);
  assert.equal(kernelComments(c).length, 1);
});

test("quitting during a derived gate wait publishes the gate stop", async (t) => {
  const c = await setupRun(t, [planning({ [spec]: "spec" }, true)]);
  c.config.workflow.specApproval.required = true;
  await c.run();
  await c.mutate((s) => {
    s.issues[0]!.comments = [];
  });
  const human = fakeHuman(c);
  await c.run({ issue: 9 }, { human });
  assert.deepEqual(human.calls, ["wait:gate"]);
  assert.deepEqual(c.host.state().issues[0]!.labels, ["in-progress"]);
  assert.match(kernelComments(c)[0]!.body, /Waiting for it to be merged/);
});

test("a non-interactive rerun on a ready PR still derives implementation", async (t) => {
  const c = await setupRun(t, [implement]);
  await ready(c);
  await c.run({ issue: 9 });
  assert.equal((await c.records()).result.sessions[0].phase, "implementation");
});

for (const restart of [false, true]) {
  test(`review refresh rejection publishes one changed stop (restart=${restart})`, async (t) => {
    const c = await setupRun(t, restart ? [] : [implement]);
    if (restart) await ready(c);
    else await c.seed({ [spec]: "spec", [plan]: "plan" });
    const human = fakeHuman(c, {
      onWait: async () => {
        c.host.viewIssue = async () => {
          throw new Error("review refresh unavailable");
        };
        return "continue";
      },
    });
    const outcome = await c.run({ issue: 9 }, { human });
    assert.equal(outcome.status, "stopped");
    assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
    const comments = kernelComments(c);
    assert.equal(comments.length, restart ? 1 : 2);
    assert.match(comments.at(-1)!.body, /review refresh unavailable/);
  });
}

const draftImplement = {
  ...implement,
  pullRequest: { draft: true, body: "Closes #9" },
};

test("a verified draft asks the maintainer, then marks it ready before the review wait", async (t) => {
  const c = await setupRun(t, [draftImplement]);
  c.config.draftPullRequests.implementation = true;
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const human = fakeHuman(c, {
    onReadiness: async () => "ready",
    onWait: async (wait) => {
      assert.equal(wait.kind, "review");
      assert.match(wait.message, /^Pull request ready for review: https:/);
      assert.equal(c.host.state().pullRequests[0]!.draft, false);
      await mergePullRequest(c);
      return "continue";
    },
  });
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.ok(human.calls.includes("readiness:1:true"));
  assert.ok(
    human.calls.indexOf("readiness:1:true") <
      human.calls.indexOf("wait:review"),
  );
});

test("a kept draft goes to the review wait as a draft", async (t) => {
  const c = await setupRun(t, [draftImplement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const human = fakeHuman(c, {
    onWait: async (wait) => {
      assert.match(wait.message, /^Draft pull request open for review: https:/);
      assert.equal(c.host.state().pullRequests[0]!.draft, true);
      return "quit";
    },
  });
  await c.run({ issue: 9 }, { human });
  assert.ok(human.calls.includes("readiness:1:false"));
  assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-done"]);
});

test("a ready implementation PR is not asked about", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const human = fakeHuman(c);
  await c.run({ issue: 9 }, { human });
  assert.ok(!human.calls.some((call) => call.startsWith("readiness:")));
  assert.ok(human.calls.includes("wait:review"));
});

test("gate wait keeps the same persisted wait ID across rechecks and closes when gate advances", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }, true),
    planning({ [plan]: "plan" }),
    implement,
  ]);
  c.config.workflow.specApproval.required = true;
  const progressPath = join(
    c.repoRoot,
    c.config.paths.runsDir,
    "issue-9",
    "progress.json",
  );
  const seenWaitIds: string[] = [];
  const snapshots: RunSnapshot[] = [];
  const human = fakeHuman(c, {
    onWait: async (wait, n) => {
      if (wait.kind !== "gate") return "quit";
      const progress = JSON.parse(await fs.readFile(progressPath, "utf8"));
      assert.equal(progress.waits.length, 1);
      assert.equal(progress.waits[0].kind, "gate");
      assert.equal(progress.waits[0].reason, "Merge the spec PR");
      assert.equal(progress.waits[0].terminalOnly, false);
      assert.match(progress.waits[0].id, /:gate:\d+$/);
      seenWaitIds.push(progress.waits[0].id);
      if (n === 2) await merge(c, specBranch);
      return "continue";
    },
  });
  await c.run({ issue: 9 }, { human, observe: (s) => snapshots.push(s) });
  assert.equal(seenWaitIds.length, 2);
  // Same wait ID kept across unsuccessful recheck.
  assert.equal(seenWaitIds[0], seenWaitIds[1]);
  // Wait remained open during the recheck deriving snapshot between the two waits.
  const firstGateIdx = snapshots.findIndex((s) =>
    s.waits?.some((w) => w.id === seenWaitIds[0]),
  );
  const nextPlanIdx = snapshots.findIndex(
    (s, i) => i > firstGateIdx && s.state === "planning",
  );
  assert.ok(firstGateIdx >= 0 && nextPlanIdx > firstGateIdx);
  const recheckDeriving = snapshots
    .slice(firstGateIdx, nextPlanIdx)
    .find((s) => s.state === "deriving");
  assert.ok(
    recheckDeriving?.waits?.some((w) => w.id === seenWaitIds[0]),
    "gate wait stays open during unsuccessful recheck deriving",
  );
  // Closed before the next planning session starts.
  assert.deepEqual(snapshots[nextPlanIdx]!.waits ?? [], []);
});

test("review wait opens after publish, keeps the same ID across rechecks, and closes in finally", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const progressPath = join(
    c.repoRoot,
    c.config.paths.runsDir,
    "issue-9",
    "progress.json",
  );
  const seenIds: string[] = [];
  const human = fakeHuman(c, {
    onWait: async (wait, n) => {
      assert.equal(wait.kind, "review");
      // Published before wait opens.
      assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-done"]);
      const progress = JSON.parse(await fs.readFile(progressPath, "utf8"));
      assert.equal(progress.waits.length, 1);
      assert.equal(progress.waits[0].kind, "review");
      assert.equal(progress.waits[0].reason, "Merge the PR");
      assert.equal(progress.waits[0].terminalOnly, false);
      assert.match(progress.waits[0].id, /:review:\d+$/);
      seenIds.push(progress.waits[0].id);
      return n === 1 ? "continue" : "quit";
    },
  });
  await c.run({ issue: 9 }, { human });
  assert.equal(seenIds.length, 2);
  assert.equal(seenIds[0], seenIds[1]);
  const finalProgress = JSON.parse(await fs.readFile(progressPath, "utf8"));
  assert.deepEqual(finalProgress.waits, []);
});

test("unattended runs never record waits", async (t) => {
  const c = await setupRun(t, [planning({ [spec]: "spec" }, true)]);
  c.config.workflow.specApproval.required = true;
  const snapshots: RunSnapshot[] = [];
  await c.run({ issue: 9 }, { observe: (s) => snapshots.push(s) });
  assert.ok(snapshots.every((s) => (s.waits ?? []).length === 0));
});

test("runOneIssue cleans up waits on throwing setWaitTracker attach", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const progressPath = join(
    c.repoRoot,
    c.config.paths.runsDir,
    "issue-9",
    "progress.json",
  );
  let attached: WaitTracker | undefined;
  let detached = false;
  const human = fakeHuman(c);
  human.setWaitTracker = (tracker) => {
    if (tracker) {
      attached = tracker;
      tracker.open({
        id: `${tracker.runId}:dialog:1`,
        kind: "dialog",
        reason: "Approve planning",
        startedAt: "2026-11-14T12:00:00.000Z",
        terminalOnly: false,
      });
      throw new Error("attach boom");
    }
    detached = true;
  };
  await assert.rejects(() => c.run({ issue: 9 }, { human }), /attach boom/);
  assert.equal(detached, true);
  // Tracker is invalidated after finally.
  attached!.open({
    id: `${attached!.runId}:dialog:2`,
    kind: "dialog",
    reason: "Late wait",
    startedAt: "2026-11-14T12:00:01.000Z",
    terminalOnly: false,
  });
  const record = JSON.parse(await fs.readFile(progressPath, "utf8"));
  assert.deepEqual(record.waits, []);
  const lock = await acquireLock(c.lockPath);
  await lock.release();
});

test("runOneIssue cleans up waits on throwing setWaitTracker detach", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const progressPath = join(
    c.repoRoot,
    c.config.paths.runsDir,
    "issue-9",
    "progress.json",
  );
  const human = fakeHuman(c);
  human.setWaitTracker = (tracker) => {
    if (!tracker) throw new Error("detach boom");
    tracker.open({
      id: `${tracker.runId}:question:1`,
      kind: "question",
      reason: "Question",
      startedAt: "2026-11-14T12:00:00.000Z",
      terminalOnly: false,
    });
  };
  const outcome = await c.run({ issue: 9 }, { human });
  assert.equal(outcome.status, "completed");
  const record = JSON.parse(await fs.readFile(progressPath, "utf8"));
  assert.deepEqual(record.waits, []);
  const lock = await acquireLock(c.lockPath);
  await lock.release();
});

test("runOneIssue clears waits and flushes before lock release on throw before snapshot.ended", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const progressPath = join(
    c.repoRoot,
    c.config.paths.runsDir,
    "issue-9",
    "progress.json",
  );
  const lockHeldDuringProgress: boolean[] = [];
  const origRename = fs.rename;
  let sawWaitWrite = false;
  const patchRename = mock.method(
    fs,
    "rename",
    async (...args: Parameters<typeof fs.rename>) => {
      if (String(args[1]).endsWith("/progress.json")) {
        if (!sawWaitWrite) {
          sawWaitWrite = true;
          await new Promise((r) => setTimeout(r, 20));
        }
        lockHeldDuringProgress.push(await probeIssueLock(c.lockPath));
      }
      return origRename(...args);
    },
  );
  t.after(() => {
    patchRename.mock.restore();
  });
  const human = fakeHuman(c);
  human.setWaitTracker = (tracker) => {
    if (tracker) {
      tracker.open({
        id: `${tracker.runId}:question:1`,
        kind: "question",
        reason: "Question",
        startedAt: "2026-11-14T12:00:00.000Z",
        terminalOnly: false,
      });
    }
  };
  c.deps.output.stdout = () => {
    throw new Error("stdout boom before ended");
  };
  await assert.rejects(
    () => c.run({ issue: 9 }, { human }),
    /stdout boom before ended/,
  );
  const record = JSON.parse(await fs.readFile(progressPath, "utf8"));
  assert.deepEqual(record.waits, []);
  assert.ok(lockHeldDuringProgress.length > 0);
  assert.ok(
    lockHeldDuringProgress.every((held) => held === true),
    "issue lock must remain held until all progress writes and clearWaits flush",
  );
  assert.equal(await probeIssueLock(c.lockPath), false);
});
