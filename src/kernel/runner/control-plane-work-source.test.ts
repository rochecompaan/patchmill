import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  FakeClient,
  record,
} from "../../../test-support/fake-control-plane-client.ts";
import {
  branch,
  implement,
  mergePullRequest,
  plan,
  setupRun,
  spec,
} from "../../../test-support/run-once-fixture.ts";
import { ControlPlaneError } from "../../control-plane/client.ts";
import type { IssueRecord } from "../../control-plane/protocol.ts";
import { acquireLock } from "../lock.ts";
import type {
  RunOnceDeps,
  RunOnceOptions,
  RunOnceOutcome,
} from "../run-once.ts";
import {
  controlPlaneWorkSource,
  type ControlPlaneWorkSourceInput,
} from "./control-plane-work-source.ts";

type Run = (
  deps: RunOnceDeps,
  options: RunOnceOptions,
) => Promise<RunOnceOutcome>;

async function setup(
  t: TestContext,
  records: IssueRecord[] = [],
  overrides: Partial<ControlPlaneWorkSourceInput> = {},
  steps: unknown[] = [],
) {
  const c = await setupRun(t, steps);
  // The completion check reads every issue from the host.
  await c.mutate((state) => {
    for (const n of [10, 11])
      state.issues.push({ ...state.issues[0]!, number: n, title: `#${n}` });
  });
  const client = new FakeClient(records);
  const runs: { issue?: number; held: boolean }[] = [];
  const sleeps: number[] = [];
  let run: Run = async (_deps, options) => ({
    status: "completed",
    issue: options.issue!,
  });
  let work = false;
  const lockPath = (n: number) =>
    join(c.repoRoot, c.config.paths.runsDir, `issue-${n}`, "lock");
  const make = (extra: Partial<ControlPlaneWorkSourceInput> = {}) =>
    controlPlaneWorkSource({
      config: c.config,
      deps: c.deps,
      runOneIssue: async (_config, deps, options) => {
        runs.push({
          ...(options.issue !== undefined ? { issue: options.issue } : {}),
          held: options.heldLock?.path === lockPath(options.issue!),
        });
        return run(deps, options);
      },
      client,
      runnerName: "r",
      backoff: { initialSeconds: 60, maxSeconds: 900 },
      random: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      hasIssueWork: async () => work,
      retro: async () => {},
      ...overrides,
      ...extra,
    });
  return {
    c,
    client,
    runs,
    sleeps,
    lockPath,
    source: make(),
    make,
    setRun: (fn: Run) => {
      run = fn;
    },
    setWork: (value: boolean) => {
      work = value;
    },
    pass: (source = make(), signal = new AbortController().signal) =>
      source.pass(signal),
  };
}

const ready = (n: number, extra: Partial<IssueRecord> = {}) =>
  record(n, {
    status: "ready",
    createdAt: `2026-12-01T00:00:${n}Z`,
    ...extra,
  });

test("asks for the next issue only when no own assignment is runnable", async (t) => {
  const s = await setup(t, [ready(9), ready(10)]);
  s.client.assign(10, "r");
  assert.deepEqual(await s.source.pass(new AbortController().signal), {
    kind: "worked",
  });
  assert.deepEqual(s.runs, [{ issue: 10, held: true }]);
  assert.equal(s.client.calls.includes("nextAssignment"), false);
});

test("runs the oldest runnable own assignment first", async (t) => {
  const s = await setup(t, [ready(9), ready(10)]);
  s.client.assign(10, "r");
  s.client.assign(9, "r");
  await s.pass(s.source);
  assert.equal(s.runs[0]?.issue, 10);
});

test("assigns and runs the next issue when nothing of its own is runnable", async (t) => {
  const s = await setup(t, [ready(9)]);
  assert.equal((await s.pass(s.source)).kind, "worked");
  assert.deepEqual(s.runs, [{ issue: 9, held: true }]);
  assert.equal(s.client.history.get(9)?.at(-1)?.runner, "r");
});

test("completion checks run before the next issue", async (t) => {
  const s = await setup(t, [record(9, { status: "done" }), ready(10)]);
  s.client.assign(9, "r");
  await s.pass(s.source);
  const calls = s.client.calls;
  assert.ok(calls.indexOf("setStatus:9") >= 0);
  assert.ok(calls.indexOf("setStatus:9") < calls.indexOf("nextAssignment"));
  assert.equal(s.client.issuesById.get(9)?.status, "needsInfo");
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [10],
  );
});

test("an open inProgress assignment is resumed in the same pass as its completion check", async (t) => {
  const s = await setup(t, [ready(9, { status: "inProgress" })]);
  s.client.assign(9, "r");
  await s.pass(s.source);
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [9],
  );
});

test("resumes an inProgress assignment after a restart", async (t) => {
  const s = await setup(t, [ready(9)]);
  await s.pass(s.make());
  s.setRun(async () => ({
    status: "stopped",
    issue: 9,
    label: "inProgress",
    summary: "",
  }));
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    status: "inProgress",
  });
  // A new Work source has no re-check times.
  await s.pass(s.make());
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [9, 9],
  );
});

test("takes the lock before it confirms the assignment", async (t) => {
  const order: string[] = [];
  const s = await setup(t, [ready(9)], {
    acquireLock: async (path, options) => {
      order.push(`lock:${s.client.calls.length}`);
      return acquireLock(path, options);
    },
  });
  s.client.assign(9, "r");
  await s.pass(s.make());
  // The list ran once before the lock, and the confirm list after it.
  assert.equal(order[0], "lock:1");
  assert.deepEqual(s.client.calls.slice(0, 2), ["assignments", "assignments"]);
});

test("a held lock skips the issue and schedules a re-check", async (t) => {
  const s = await setup(t, [ready(9), ready(10)]);
  s.client.assign(9, "r");
  const lock = await acquireLock(s.lockPath(9));
  t.after(() => lock.release());
  assert.equal((await s.pass(s.source)).kind, "idle");
  assert.deepEqual(s.runs, []);
  await lock.release();
  await s.pass(s.source);
  // 9 waits for its re-check time; the next issue runs instead.
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [10],
  );
});

test("does not start paused or interactive assignments", async (t) => {
  const s = await setup(t, [ready(9), ready(10), ready(11)]);
  s.client.assign(9, "r", { paused: true });
  s.client.assign(10, "r", { mode: "interactive" });
  await s.pass(s.source);
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [11],
  );
});

test("does not restart a paused assignment", async (t) => {
  const s = await setup(t, [ready(9), ready(10)]);
  const { id } = s.client.assign(9, "r");
  s.setRun(async (_deps, options) => {
    // The operator pauses it while it runs.
    await s.client.pauseAssignment(id, { requester: "op" });
    return {
      status: "stopped",
      issue: options.issue!,
      label: "needsInfo",
      summary: "",
    };
  });
  await s.pass(s.source);
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    status: "inProgress",
  });
  await s.pass(s.source);
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [9, 10],
  );
});

test("confirm fails: releases the lock and throws", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.assign(9, "r");
  const original = s.client.assignments.bind(s.client);
  let count = 0;
  s.client.assignments = async (filter, options) => {
    if (++count === 2) throw new ControlPlaneError("transport", "down");
    return original(filter, options);
  };
  await assert.rejects(s.pass(s.source), /down/);
  const lock = await acquireLock(s.lockPath(9));
  await lock.release();
});

test("refused with no work started hands back with the reason, and the pass is idle", async (t) => {
  const s = await setup(t, [ready(9)]);
  const { id } = s.client.assign(9, "r");
  s.setRun(async () => ({
    status: "refused",
    issue: 9,
    reason: "x".repeat(5000),
  }));
  assert.equal((await s.pass(s.source)).kind, "idle");
  assert.equal(s.client.handedBack.length, 1);
  assert.equal(s.client.handedBack[0]?.id, id);
  assert.equal(s.client.handedBack[0]?.runner, "r");
  assert.equal(s.client.handedBack[0]?.reason.length, 1000);
});

test("refused with work started keeps the assignment and re-checks later", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.assign(9, "r");
  s.setWork(true);
  s.setRun(async () => ({ status: "refused", issue: 9, reason: "no" }));
  assert.equal((await s.pass(s.source)).kind, "idle");
  assert.equal(s.client.handedBack.length, 0);
  await s.pass(s.source);
  assert.equal(s.runs.length, 1);
});

test("a run waits through a control-plane outage", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.assign(9, "r");
  s.setRun(async (deps, options) => {
    s.client.failures.push(new ControlPlaneError("transport", "down"));
    await deps.workflow.issue(9);
    return { status: "completed", issue: options.issue! };
  });
  assert.equal((await s.pass(s.source)).kind, "worked");
  assert.equal(s.sleeps.length, 1);
});

test("a closed issue with no work started is handed back by the completion check", async (t) => {
  const s = await setup(t, [ready(9, { status: "inProgress" })]);
  s.client.assign(9, "r");
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    state: "closed",
  });
  await s.pass(s.source);
  assert.deepEqual(
    s.client.handedBack.map((h) => h.reason),
    ["Issue #9 closed before work started."],
  );
});

test("a stop skips the completion check's hand-back", async (t) => {
  const s = await setup(t, [ready(9, { status: "inProgress" })]);
  s.client.assign(9, "r");
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    state: "closed",
  });
  const controller = new AbortController();
  const source = s.make({
    hasIssueWork: async () => {
      controller.abort();
      return false;
    },
  });
  assert.deepEqual(await source.pass(controller.signal), {
    kind: "idle",
    reason: "stopping",
  });
  assert.deepEqual(s.client.handedBack, []);
});

test("a failed completion hand-back (502) waits and the pass goes on", async (t) => {
  const s = await setup(t, [ready(9, { status: "inProgress" }), ready(10)]);
  s.client.assign(9, "r");
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    state: "closed",
  });
  s.client.abandonAssignment = async () => {
    throw new ControlPlaneError("download-failed", "502", "download-failed");
  };
  assert.equal((await s.pass(s.source)).kind, "worked");
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [10],
  );
});

test("a failed completion check waits and the pass goes on", async (t) => {
  const s = await setup(t, [ready(9, { status: "inProgress" }), ready(10)]);
  s.client.assign(9, "r");
  s.client.assign(10, "r");
  await s.c.seed({ "a.txt": "a" }, "agent/issue-9-a");
  await s.c.seed({ "b.txt": "b" }, "agent/issue-9-b");
  await s.pass(s.source);
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [10],
  );
  // 9 has a re-check time: the next pass does not check it again.
  await s.pass(s.source);
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [10, 10],
  );
});

for (const call of ["assignments", "nextAssignment"] as const)
  test(`a repository-conflict from ${call} is fatal`, async (t) => {
    const s = await setup(t, [ready(9)]);
    s.client[call] = async () => {
      throw new ControlPlaneError("conflict", "x", "repository-conflict");
    };
    assert.equal((await s.pass(s.source)).kind, "fatal");
  });

test("claimed-elsewhere is fatal and keeps the assignment", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.assign(9, "r");
  s.setRun(async () => ({ status: "claimed-elsewhere", issue: 9 }));
  assert.equal((await s.pass(s.source)).kind, "fatal");
  assert.equal((await s.client.assignments({ runner: "r" })).length, 1);
});

test("a conflict that the run's backend reports is fatal", async (t) => {
  const s = await setup(t, [ready(9)]);
  const { id } = s.client.assign(9, "r");
  s.setRun(async (deps) => {
    await s.client.abandonAssignment(id, { requester: "op", reason: "x" });
    await assert.rejects(deps.workflow.setStatus(9, { status: "done" }));
    return { status: "stopped", issue: 9, label: "needsInfo", summary: "" };
  });
  assert.equal((await s.pass(s.source)).kind, "fatal");
});

test("a conflict in the completion check's backend is fatal at once", async (t) => {
  const s = await setup(t, [record(9, { status: "done" }), ready(10)]);
  s.client.assign(9, "r");
  s.client.assign(10, "r");
  s.client.setStatus = async () => {
    throw new ControlPlaneError("conflict", "x", "ownership-conflict");
  };
  assert.equal((await s.pass(s.source)).kind, "fatal");
  assert.deepEqual(s.runs, []);
  assert.equal(s.client.calls.includes("nextAssignment"), false);
});

test("a publication error throws", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.setRun(async () => ({
    status: "completed",
    issue: 9,
    publicationErrors: ["label failed"],
  }));
  await assert.rejects(s.pass(s.source), /publication failed/);
});

test("stopped inProgress schedules a re-check", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.setRun(async () => ({
    status: "stopped",
    issue: 9,
    label: "inProgress",
    summary: "",
  }));
  assert.equal((await s.pass(s.source)).kind, "worked");
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    status: "inProgress",
  });
  assert.equal((await s.pass(s.source)).kind, "idle");
  assert.equal(s.runs.length, 1);
});

test("none is idle", async (t) => {
  const s = await setup(t);
  assert.deepEqual(await s.pass(s.source), {
    kind: "idle",
    reason: "no eligible issue",
  });
});

test("at-capacity is idle", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.maxAssignmentsPerRunner = 1;
  s.client.assign(10, "r", { paused: true });
  assert.deepEqual(await s.pass(s.source), {
    kind: "idle",
    reason: "at capacity",
  });
});

test("needsInfo and done assignments count toward capacity", async (t) => {
  const s = await setup(t, [ready(9), ready(10), ready(11)]);
  s.client.maxAssignmentsPerRunner = 2;
  s.client.assign(9, "r");
  s.client.assign(10, "r");
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    status: "needsInfo",
  });
  s.client.issuesById.set(10, {
    ...s.client.issuesById.get(10)!,
    status: "done",
  });
  await s.c.seed({ "x.txt": "x" }, "agent/issue-10-x");
  assert.equal((await s.pass(s.source)).kind, "idle");
  assert.deepEqual(s.runs, []);
});

test("a stop never abandons or completes", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.assign(9, "r");
  const controller = new AbortController();
  s.setRun(async () => {
    controller.abort();
    return { status: "refused", issue: 9, reason: "stopped" };
  });
  assert.deepEqual(await s.source.pass(controller.signal), {
    kind: "idle",
    reason: "stopping",
  });
  assert.equal(
    s.client.calls.some((call) => /^(abandon|complete)Assignment/.test(call)),
    false,
  );
});

test("one pass runs at most one Run attempt, and the backend sends the runner name", async (t) => {
  const s = await setup(t, [ready(9), ready(10)]);
  s.client.assign(9, "r");
  s.client.assign(10, "r");
  s.setRun(async (deps, options) => {
    await deps.workflow.setStatus(options.issue!, { status: "done" });
    return { status: "completed", issue: options.issue! };
  });
  await s.pass(s.source);
  assert.equal(s.runs.length, 1);
  assert.equal(s.client.writes.at(-1)?.write.runner, "r");
});

test("completes an interactive assignment whose console exited", async (t) => {
  const s = await setup(t, [record(9, { status: "done" })], {}, [implement]);
  await s.c.seed({ [spec]: "spec", [plan]: "plan" });
  assert.equal((await s.c.run({ issue: 9 })).status, "completed");
  await mergePullRequest(s.c, branch, { closeIssue: true });
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    state: "closed",
  });
  const { id } = s.client.assign(9, "r", { mode: "interactive" });
  assert.deepEqual(await s.pass(s.source), { kind: "worked" });
  assert.equal(s.client.assignmentsById.get(id)?.state, "completed");
  assert.deepEqual(s.runs, []);
});

for (const outcome of [
  { status: "no-work" },
  { status: "refused", issue: 9, reason: "AbortError" },
] as RunOnceOutcome[])
  test(`a stop before the claim does not hand back (${outcome.status})`, async (t) => {
    const s = await setup(t, [ready(9)]);
    s.client.assign(9, "r");
    const controller = new AbortController();
    s.setRun(async () => {
      controller.abort();
      return outcome;
    });
    assert.deepEqual(await s.source.pass(controller.signal), {
      kind: "idle",
      reason: "stopping",
    });
    assert.deepEqual(s.client.handedBack, []);
  });

test("an open inProgress interactive or paused assignment gets a re-check time", async (t) => {
  const s = await setup(t, [
    ready(9, { status: "inProgress" }),
    ready(10, { status: "inProgress" }),
  ]);
  s.client.assign(9, "r", { mode: "interactive" });
  s.client.assign(10, "r", { paused: true });
  await s.pass(s.source);
  const checks = () =>
    s.client.calls.filter((call) => /^issue:(9|10)$/.test(call)).length;
  const first = checks();
  assert.ok(first >= 2);
  await s.pass(s.source);
  assert.equal(checks(), first);
  assert.deepEqual(s.runs, []);
});

test("a status change resets the wait of an assignment", async (t) => {
  const s = await setup(t, [ready(9, { status: "inProgress" })]);
  s.client.assign(9, "r");
  const lock = await acquireLock(s.lockPath(9));
  // A held lock sets a re-check time.
  await s.pass(s.source);
  await lock.release();
  await s.pass(s.source);
  assert.deepEqual(s.runs, []);
  s.client.issuesById.set(9, {
    ...s.client.issuesById.get(9)!,
    status: "ready",
  });
  await s.pass(s.source);
  assert.deepEqual(
    s.runs.map((r) => r.issue),
    [9],
  );
});

test("a status change between the list and the confirmation does not start", async (t) => {
  const holder: { client?: FakeClient } = {};
  const s = await setup(t, [ready(9)], {
    acquireLock: async (path, options) => {
      const client = holder.client!;
      client.issuesById.set(9, {
        ...client.issuesById.get(9)!,
        status: "needsInfo",
      });
      return acquireLock(path, options);
    },
  });
  holder.client = s.client;
  s.client.assign(9, "r");
  const result = await s.pass(s.source);
  assert.equal(result.kind, "idle");
  assert.deepEqual(s.runs, []);
});

test("the stop signal reaches the runner's assignment requests", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.assign(9, "r");
  const controller = new AbortController();
  await s.source.pass(controller.signal);
  const indexes = s.client.calls.flatMap((call, i) =>
    call === "assignments" ? [i] : [],
  );
  assert.ok(indexes.length >= 2);
  for (const i of indexes) assert.equal(s.client.signals[i], controller.signal);
});

test("a stop before the lock takes no lock and starts nothing", async (t) => {
  let locked = false;
  const s = await setup(t, [ready(9)], {
    acquireLock: async (path, options) => {
      locked = true;
      return acquireLock(path, options);
    },
  });
  const controller = new AbortController();
  const next = s.client.nextAssignment.bind(s.client);
  s.client.nextAssignment = async (...args) => {
    const answer = await next(...args);
    controller.abort();
    return answer;
  };
  assert.deepEqual(await s.source.pass(controller.signal), {
    kind: "idle",
    reason: "stopping",
  });
  assert.equal(locked, false);
  assert.deepEqual(s.runs, []);
});

test("the stop signal reaches a hand-back", async (t) => {
  const s = await setup(t, [ready(9)]);
  s.client.assign(9, "r");
  s.setRun(async () => ({ status: "refused", issue: 9, reason: "blocked" }));
  const controller = new AbortController();
  await s.source.pass(controller.signal);
  const i = s.client.calls.findIndex((call) =>
    call.startsWith("abandonAssignment"),
  );
  assert.ok(i >= 0);
  assert.equal(s.client.signals[i], controller.signal);
});
