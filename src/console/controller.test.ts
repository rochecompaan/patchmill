import assert from "node:assert/strict";
import test, { after } from "node:test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConsoleController,
  STOP_RUN,
  TRY_NOW,
  type StartRun,
} from "./controller.ts";
import { QUESTION_CLOSED_STATUS } from "../kernel/pi-rpc-protocol.ts";
import type { PhaseLaunch, PhaseRun } from "../kernel/launch.ts";
import type {
  RunSnapshot,
  RunWait,
  WaitTracker,
} from "../kernel/run-snapshot.ts";
import { createSupervisorRequestReader } from "./supervisor-requests.ts";
import type { RunOnceOutcome } from "../kernel/run-once.ts";
import { fakeExtensionApi } from "../../test-support/fake-extension-api.ts";
import type { StatusLine } from "./run-status.ts";

const sessionDir = await fs.mkdtemp(join(tmpdir(), "console-planning-test-"));
after(() => fs.rm(sessionDir, { recursive: true, force: true }));

const launch: PhaseLaunch = {
  phase: "planning",
  envelope: "Plan issue 9",
  promptPath: "prompt",
  worktree: "/tmp",
  skillPath: "skill",
  sessionDir,
  logPath: "log",
  aggregateLogPath: "all",
  timeoutMs: 1000,
};
const result: PhaseRun = {
  result: { ok: true, result: { status: "done", summary: "ok" } },
  session: { exitCode: 0, timedOut: false, aborted: false },
};
function setup(
  startRun: StartRun = async () => ({ status: "no-work" }),
  runStatus?: { show(line: StatusLine): void; clear(): void },
  announceRunEnd?: boolean,
) {
  const pi = fakeExtensionApi();
  let stops = 0;
  const workers = {
    run: async () => result,
    resume: async () => result,
    active: () => ({ id: "w1", state: "running" }),
    stopActive: async () => {
      stops++;
    },
  };
  const controller = new ConsoleController({
    pi,
    workers,
    startRun,
    ...(runStatus ? { runStatus } : {}),
    ...(announceRunEnd === undefined ? {} : { announceRunEnd }),
  });
  return { pi, controller, workers, stops: () => stops };
}

function recordingStatus() {
  const calls: string[][] = [];
  return {
    calls,
    show: (line: StatusLine) => {
      calls.push(["show", line.label]);
    },
    clear: () => {
      calls.push(["clear"]);
    },
  };
}
function statusSnapshot(state: RunSnapshot["state"]): RunSnapshot {
  return {
    issue: 9,
    title: "Polls",
    runId: "r",
    runDir: "r",
    startedAt: "now",
    session: 1,
    state,
  };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function mergedSnapshot(cleanup: RunSnapshot["cleanup"]): RunSnapshot {
  return {
    ...statusSnapshot("ended"),
    summary: "The pull request is merged.",
    facts: {
      pullRequest: { state: "merged", url: "https://x/pr/1" },
    } as unknown as NonNullable<RunSnapshot["facts"]>,
    ...(cleanup ? { cleanup } : {}),
  };
}
const stopped: RunOnceOutcome = {
  status: "stopped",
  issue: 9,
  label: "needsInfo",
  summary: "Checks failed.",
};
const endMessages = (pi: ReturnType<typeof fakeExtensionApi>) =>
  pi.messages.filter((m) => m.message.content.startsWith("Issue #"));

test("the status shows preparing at once and keeps the end label after a merged run", async () => {
  const status = recordingStatus();
  const { controller, pi } = setup(async (_issue, _human, observe) => {
    observe(statusSnapshot("deriving"));
    observe({ ...statusSnapshot("planning"), phase: "planning" });
    observe(mergedSnapshot("cleaned"));
    return { status: "completed", issue: 9 };
  }, status);
  await controller.startIssueRun(9);
  assert.deepEqual(status.calls[0], ["show", "preparing"]);
  await tick();
  assert.deepEqual(status.calls, [
    ["show", "preparing"],
    ["show", "preparing"],
    ["show", "01 planning"],
    ["show", "ended"],
    ["show", "merged · cleaned up — safe to quit"],
  ]);
  const [end] = endMessages(pi);
  assert.match(
    end!.message.content,
    /^Issue #9 run ended: the pull request is merged\./,
  );
  assert.deepEqual(end!.options, { triggerTurn: false });
  await controller.shutdown();
});

test("a stopped run keeps the end label", async () => {
  const status = recordingStatus();
  const { controller } = setup(async (_issue, _human, observe) => {
    observe(statusSnapshot("deriving"));
    return stopped;
  }, status);
  await controller.startIssueRun(9);
  await tick();
  assert.deepEqual(status.calls.at(-1), [
    "show",
    "stopped: needs info — see the summary",
  ]);
  assert.equal(
    status.calls.some(([call]) => call === "clear"),
    false,
  );
  await controller.shutdown();
});

test("a thrown run keeps the end label and posts the error once", async () => {
  const status = recordingStatus();
  const { controller, pi } = setup(async (_issue, _human, observe) => {
    observe(statusSnapshot("deriving"));
    throw Error("boom");
  }, status);
  await controller.startIssueRun(9);
  await tick();
  assert.deepEqual(status.calls.at(-1), ["show", "failed — see the error"]);
  const posted = pi.messages.filter((m) => m.message.content.includes("boom"));
  assert.equal(posted.length, 1);
  assert.match(posted[0]!.message.content, /^Issue #9 run ended: failed\./);
  await controller.shutdown();
});

test("stopped, failed and kept-cleanup runs ask the Console agent to explain", async () => {
  const cases: [StartRun, boolean][] = [
    [async () => stopped, true],
    [
      async () => {
        throw Error("boom");
      },
      true,
    ],
    [
      async (_issue, _human, observe) => {
        observe(mergedSnapshot("kept"));
        return { status: "completed", issue: 9 };
      },
      true,
    ],
    [
      async (_issue, _human, observe) => {
        observe(mergedSnapshot("cleaned"));
        return { status: "completed", issue: 9 };
      },
      false,
    ],
  ];
  for (const [startRun, explain] of cases) {
    const { controller, pi } = setup(startRun);
    await controller.startIssueRun(9);
    await tick();
    const [end] = endMessages(pi);
    assert.deepEqual(end!.options, { triggerTurn: explain });
    await controller.shutdown();
  }
});

test("the end message resolves a pending continue", async () => {
  const { controller, pi } = setup(async (_issue, human, observe) => {
    await human.awaitContinue({ kind: "review", message: "Merge PR" });
    observe(mergedSnapshot("cleaned"));
    return { status: "completed", issue: 9 };
  });
  await controller.startIssueRun(9);
  const next = await controller.continueRun();
  assert.equal(next, controller.status().ended!.message);
  assert.equal(pi.messages.at(-1)!.message.content, next);
  await controller.shutdown();
});

test("status reports the ended run", async () => {
  const { controller } = setup(async (_issue, _human, observe) => {
    observe(mergedSnapshot("cleaned"));
    return { status: "completed", issue: 9 };
  });
  await controller.startIssueRun(9);
  await tick();
  const status = controller.status();
  assert.equal(status.ended!.outcome, "merged");
  assert.equal(status.ended!.label, "merged · cleaned up — safe to quit");
  assert.equal(status.snapshot!.state, "ended");
  await controller.shutdown();
});

test("a new run resets the ended run", async () => {
  const status = recordingStatus();
  let calls = 0;
  const { controller } = setup(async (_issue, human, observe) => {
    if (++calls === 1) return stopped;
    observe(statusSnapshot("gate-wait"));
    await human.awaitContinue({ kind: "gate", message: "Merge" });
    return { status: "no-work" };
  }, status);
  await controller.startIssueRun(9);
  await tick();
  assert.ok(controller.status().ended);
  const before = status.calls.length;
  await controller.startIssueRun(9);
  assert.equal(controller.status().ended, undefined);
  assert.deepEqual(status.calls[before], ["show", "preparing"]);
  await tick();
  assert.deepEqual(status.calls.at(-1), ["show", "awaiting approval"]);
  await controller.shutdown();
});

test("shutdown after an ended run clears the status", async () => {
  const status = recordingStatus();
  const { controller } = setup(async () => stopped, status);
  await controller.startIssueRun(9);
  await tick();
  await controller.shutdown();
  assert.deepEqual(status.calls.at(-1), ["clear"]);
});

test("shutdown clears the status", async () => {
  const status = recordingStatus();
  const { controller } = setup(async (_issue, human, observe) => {
    observe(statusSnapshot("gate-wait"));
    await human.awaitContinue({ kind: "gate", message: "Merge" });
    return { status: "no-work" };
  }, status);
  await controller.startIssueRun(9);
  await tick();
  assert.deepEqual(status.calls, [
    ["show", "preparing"],
    ["show", "awaiting approval"],
  ]);
  await controller.shutdown();
  assert.deepEqual(status.calls.at(2), ["clear"]);
});

test("a run that settles during shutdown shows and posts nothing", async () => {
  const status = recordingStatus();
  const { controller, pi } = setup(async (_issue, human, observe) => {
    observe(statusSnapshot("review-wait"));
    assert.equal(
      await human.awaitContinue({ kind: "review", message: "Merge PR" }),
      "quit",
    );
    observe({ ...statusSnapshot("ended"), summary: "Waiting." });
    return { status: "completed", issue: 9 };
  }, status);
  await controller.startIssueRun(9);
  await tick();
  const posted = pi.messages.length;
  await controller.shutdown();
  const cleared = status.calls.findIndex(([call]) => call === "clear");
  assert.deepEqual(status.calls.slice(cleared), [["clear"]]);
  assert.equal(pi.messages.length, posted);
  assert.equal(controller.status().ended, undefined);
});

test("shutdown resolves a pending continue", async () => {
  const { controller } = setup(async (_issue, human) => {
    while (
      (await human.awaitContinue({ kind: "review", message: "Merge PR" })) ===
      "continue"
    );
    return { status: "completed", issue: 9 };
  });
  await controller.startIssueRun(9);
  await tick();
  const next = controller.continueRun();
  await controller.shutdown();
  assert.equal(await next, "The console is shutting down.");
});

test("announceRunEnd false posts only a thrown error", async () => {
  const quiet = setup(
    async (_issue, human) => {
      await human.awaitContinue({ kind: "review", message: "Merge PR" });
      return stopped;
    },
    undefined,
    false,
  );
  await quiet.controller.startIssueRun(9);
  const next = await quiet.controller.continueRun();
  assert.equal(next, "Checks failed.");
  assert.equal(endMessages(quiet.pi).length, 0);
  assert.equal(quiet.controller.status().ended!.outcome, "stopped");
  await quiet.controller.shutdown();
  const status = recordingStatus();
  const failing = setup(
    async () => {
      throw Error("boom");
    },
    status,
    false,
  );
  await failing.controller.startIssueRun(9);
  await tick();
  assert.deepEqual(
    failing.pi.messages.map((m) => m.message.content),
    ["boom"],
  );
  assert.deepEqual(status.calls.at(-1), ["show", "failed — see the error"]);
  await failing.controller.shutdown();
});

test("a failing end message does not block continue or shutdown", async () => {
  const { controller, pi } = setup(async (_issue, human) => {
    await human.awaitContinue({ kind: "review", message: "Merge PR" });
    return stopped;
  });
  await controller.startIssueRun(9);
  pi.sendMessage = () => {
    throw new Error("stale context");
  };
  const next = await controller.continueRun();
  assert.match(next, /^Issue #9 run ended: stopped/);
  await controller.shutdown();
});

test("planning sends envelope, feedback, and accepts only a pending result", async () => {
  const { controller, pi } = setup();
  assert.equal(
    await controller.submitPlanning({ status: "done", summary: "ok" }),
    "Patchmill is not waiting for a planning result.",
  );
  const pending = controller.runPlanning(launch);
  assert.deepEqual(pi.userMessages.at(-1), {
    text: "Plan issue 9",
    options: { deliverAs: "followUp" },
  });
  await controller.submitPlanning({ status: "done", summary: "ok" });
  assert.deepEqual(await pending, result);
  const retry = controller.runPlanning(launch, "missing plan");
  assert.equal(
    pi.userMessages.at(-1)?.text,
    "Patchmill could not accept the planning result:\n\nmissing plan\n\nFix it and submit again.",
  );
  await controller.shutdown();
  assert.equal((await retry).session.aborted, true);
});

test("continue without a merge wait does nothing, including during implementation", async () => {
  let finish!: (run: PhaseRun) => void;
  const running = new Promise<PhaseRun>((resolve) => {
    finish = resolve;
  });
  let ended = false;
  let requestStop!: () => void;
  const stopped = new Promise<void>((resolve) => {
    requestStop = resolve;
  });
  const { controller, workers } = setup(async (_issue, human) => {
    await human.runImplementation(launch);
    ended = true;
    return { status: "no-work" };
  });
  workers.run = () => running;
  workers.stopActive = async () => {
    requestStop();
  };
  await controller.startIssueRun(9);
  assert.equal(ended, false);
  assert.equal(
    await controller.continueRun(),
    "No Issue run is waiting for a merge.",
  );
  let closed = false;
  const shutdown = controller.shutdown().then(() => {
    closed = true;
  });
  await stopped;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  finish(result);
  await shutdown;
  assert.equal(ended, true);
});

for (const next of ["wait", "phase", "end"] as const) {
  test(`continue reports the next ${next} rather than stale state`, async () => {
    const { controller, pi } = setup(async (_issue, human, observe) => {
      await human.awaitContinue({ kind: "review", message: "Merge PR" });
      if (next === "wait")
        await human.awaitContinue({ kind: "review", message: "Still open" });
      if (next === "phase") {
        observe({
          issue: 9,
          runId: "r",
          runDir: "r",
          startedAt: "now",
          state: "implementation",
          phase: "implementation",
          session: 1,
        });
        await human.awaitGuidance("blocked");
      }
      return {
        status: "stopped",
        issue: 9,
        label: "needsInfo",
        summary: "Finished",
      };
    });
    await controller.startIssueRun(9);
    assert.deepEqual(pi.messages[0], {
      message: { customType: "patchmill", content: "Merge PR", display: true },
      options: { triggerTurn: true },
    });
    const reported = await controller.continueRun();
    if (next === "end")
      assert.match(reported, /^Issue #9 run ended: stopped \(needs info\)\./);
    else
      assert.equal(
        reported,
        next === "wait"
          ? "Still open"
          : "The Issue run continues with implementation.",
      );
    await controller.shutdown();
  });
}

test("status combines observed snapshot, cost, worker and wait; shutdown is idempotent", async () => {
  const snapshot: RunSnapshot = {
    issue: 9,
    runId: "r",
    runDir: "r",
    startedAt: "now",
    state: "gate-wait",
    session: 1,
    usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.1 },
  };
  const { controller, stops } = setup(async (_issue, human, observe) => {
    observe(snapshot);
    assert.equal(
      await human.awaitContinue({ kind: "gate", message: "Merge" }),
      "quit",
    );
    assert.equal((await human.runPlanning(launch)).session.aborted, true);
    assert.deepEqual(await human.awaitGuidance("blocked"), { kind: "quit" });
    return { status: "no-work" };
  });
  await controller.startIssueRun(9);
  await assert.rejects(
    controller.startIssueRun(10),
    /An Issue run is already active\./,
  );
  assert.deepEqual(controller.status(), {
    snapshot,
    worker: { id: "w1", state: "running" },
    waiting: { kind: "gate", message: "Merge" },
    estimatedCost: "Cost: 100 in / 20 out tokens, $0.10",
  });
  await controller.shutdown();
  await controller.shutdown();
  assert.equal(stops(), 1);
});

test("settled runs release the slot; an unknown issue posts only its error", async () => {
  let calls = 0;
  const { controller, pi } = setup(async () => {
    if (++calls === 1) throw new Error("boom");
    return { status: "no-work" };
  });
  assert.equal(await controller.startIssueRun(), "Started the next Issue run.");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(pi.messages[0]?.message.content, "boom");
  assert.deepEqual(pi.messages[0]?.options, { triggerTurn: false });
  await controller.startIssueRun(10);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await controller.shutdown();
  assert.equal(pi.messages.length, 2);
  assert.match(
    pi.messages[1]!.message.content,
    /^Issue #10 run ended: the run did not start\./,
  );
});

for (const ending of ["completed", "rejected"] as const) {
  test(
    ending === "completed"
      ? "after an Issue run ends, the controller permits another Issue run"
      : "after an Issue run throws, the controller permits another Issue run",
    async (t) => {
      let finish!: (outcome: RunOnceOutcome) => void;
      let fail!: (error: Error) => void;
      const pending = new Promise<RunOnceOutcome>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      const started: number[] = [];
      const { controller } = setup(async (issue) => {
        started.push(issue);
        return issue === 9 ? pending : { status: "no-work" };
      });
      t.after(async () => {
        finish({ status: "completed", issue: 9 });
        await controller.shutdown();
      });
      await controller.startIssueRun(9);
      if (ending === "completed") finish({ status: "completed", issue: 9 });
      else fail(new Error("Issue #9 failed"));
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.match(await controller.startIssueRun(10), /#10/);
      assert.deepEqual(started, [9, 10]);
    },
  );
}

test("confirm guidance with no block changes nothing", async () => {
  const { controller, pi } = setup();
  assert.equal(
    await controller.confirmGuidance("Use OAuth"),
    "No worker is blocked.",
  );
  assert.equal(pi.messages.length, 0);
});

test("confirmed guidance resolves the pending block once", async () => {
  const { controller, pi } = setup();
  const pending = controller.awaitGuidance("Which auth provider?");
  const posted = pi.messages.at(-1)!;
  assert.equal(posted.message.customType, "patchmill");
  assert.equal(posted.message.display, true);
  assert.deepEqual(posted.options, { triggerTurn: true });
  assert.match(posted.message.content, /Which auth provider\?/);
  assert.match(posted.message.content, /patchmill_confirm_block_guidance/);
  await controller.confirmGuidance("Use OAuth");
  assert.deepEqual(await pending, { kind: "guidance", text: "Use OAuth" });
  assert.equal(
    await controller.confirmGuidance("Again"),
    "No worker is blocked.",
  );
  const quit = controller.awaitGuidance("Still blocked");
  await controller.shutdown();
  assert.deepEqual(await quit, { kind: "quit" });
});

test("a guidance wait shows in the status until it is answered", async () => {
  const { controller, pi } = setup();
  const pending = controller.awaitGuidance("Which provider?");
  const waiting = controller.status().waiting;
  assert.equal(waiting?.kind, "guidance");
  assert.equal(
    waiting?.kind === "guidance" ? waiting.question : undefined,
    "Which provider?",
  );
  assert.equal(waiting?.message, pi.messages.at(-1)!.message.content);
  assert.equal(
    await controller.confirmGuidance("Use OAuth"),
    "Guidance submitted. The worker resumes in this Issue run.",
  );
  assert.deepEqual(await pending, { kind: "guidance", text: "Use OAuth" });
  assert.equal(controller.status().waiting, undefined);
  const next = controller.awaitGuidance("Next?");
  const second = controller.status().waiting;
  assert.equal(
    second?.kind === "guidance" ? second.question : undefined,
    "Next?",
  );
  await controller.shutdown();
  assert.deepEqual(await next, { kind: "quit" });
  assert.equal(controller.status().waiting, undefined);
});

test("a failed guidance post leaves no guidance wait (R2-1)", async () => {
  const { controller, pi } = setup(async (_issue, human) => {
    pi.sendMessage = () => {
      throw new Error("stale context");
    };
    await human.awaitGuidance("Which provider?");
    return { status: "no-work" };
  });
  await controller.startIssueRun(9);
  await tick();
  const status = controller.status();
  assert.equal(status.ended?.outcome, "failed");
  assert.equal(status.waiting, undefined);
  assert.equal(
    await controller.confirmGuidance("Use OAuth"),
    "No worker is blocked.",
  );
  await controller.shutdown();
});

test("the guidance message names the issue, the question and the tool", async () => {
  const { controller, pi } = setup(async (_issue, human, observe) => {
    observe(statusSnapshot("blocked"));
    await human.awaitGuidance("Which provider?");
    return { status: "no-work" };
  });
  await controller.startIssueRun(9);
  await tick();
  const content = pi.messages.at(-1)!.message.content;
  assert.match(content, /issue #9/);
  assert.ok(content.includes("Question from the worker:\nWhich provider?"));
  assert.match(content, /patchmill_confirm_block_guidance/);
  await controller.shutdown();

  const bare = setup();
  const pending = bare.controller.awaitGuidance("Q");
  const text = bare.pi.messages.at(-1)!.message.content;
  assert.ok(
    text.startsWith(
      "The implementation worker is blocked and needs an answer.",
    ),
  );
  assert.equal(text.includes("#undefined"), false);
  await bare.controller.shutdown();
  await pending;
});

test("continue during a guidance wait points to the guidance tool", async () => {
  const { controller } = setup();
  const pending = controller.awaitGuidance("Q");
  assert.equal(
    await controller.continueRun(),
    "The Issue run waits for an answer to the worker's question, not for a merge. Discuss the question with the maintainer, then send the answer with `patchmill_confirm_block_guidance`.",
  );
  assert.equal(controller.status().waiting?.kind, "guidance");
  await controller.confirmGuidance("A");
  assert.deepEqual(await pending, { kind: "guidance", text: "A" });
  await controller.shutdown();
});

test("guidance tool requires confirmation and preserves a declined block", async () => {
  const { registerConsoleTools } = await import("./tools.ts");
  const { controller, pi } = setup();
  registerConsoleTools(pi, () => controller);
  const pending = controller.awaitGuidance("Which provider?");
  assert.equal(
    await pi.callTool(
      "patchmill_confirm_block_guidance",
      { guidance: "Use OAuth" },
      { confirm: false },
    ),
    "Not submitted.",
  );
  assert.equal(
    await pi.callTool("patchmill_confirm_block_guidance", {
      guidance: "Use OAuth",
    }),
    "Guidance submitted. The worker resumes in this Issue run.",
  );
  assert.deepEqual(pi.confirmations.at(-1), {
    title: "Send guidance to the worker?",
    message: "Use OAuth",
  });
  assert.deepEqual(await pending, { kind: "guidance", text: "Use OAuth" });
  await controller.shutdown();
});

type Select = (
  title: string,
  options: string[],
  opts?: { signal?: AbortSignal },
) => Promise<string | undefined>;
function readinessSetup(select?: Select) {
  const pi = fakeExtensionApi();
  const controller = new ConsoleController({
    pi,
    workers: {
      run: async () => result,
      resume: async () => result,
      active: () => undefined,
      stopActive: async () => {},
    },
    startRun: async () => ({ status: "no-work" }),
    ...(select ? { select } : {}),
  });
  return controller;
}
const readiness = (draftFirst: boolean) => ({
  issue: 282,
  pullRequest: { number: 301, url: "https://x/pr/301" },
  draftFirst,
});

test("the readiness dialog uses the configured order", async () => {
  const asked: { title: string; options: string[] }[] = [];
  const controller = readinessSetup(async (title, options) => {
    asked.push({ title, options });
    return "Mark ready for review";
  });
  assert.equal(
    await controller.choosePullRequestReadiness(readiness(false)),
    "ready",
  );
  assert.equal(
    await controller.choosePullRequestReadiness(readiness(true)),
    "ready",
  );
  const title =
    "Implementation of issue #282 is done and its checks pass. How should pull request #301 go to review?";
  assert.deepEqual(asked, [
    { title, options: ["Mark ready for review", "Keep as draft"] },
    { title, options: ["Keep as draft", "Mark ready for review"] },
  ]);
});

test("no answer keeps the draft", async () => {
  const controller = readinessSetup(async () => undefined);
  assert.equal(
    await controller.choosePullRequestReadiness(readiness(false)),
    "draft",
  );
});

test("a controller without select keeps the draft", async () => {
  assert.equal(
    await readinessSetup().choosePullRequestReadiness(readiness(false)),
    "draft",
  );
});

test("shutdown during a pending readiness dialog keeps the draft and settles", async () => {
  let signal: AbortSignal | undefined;
  const controller = readinessSetup(
    (_title, _options, opts) =>
      new Promise((resolve) => {
        signal = opts?.signal;
        opts?.signal?.addEventListener("abort", () => resolve(undefined));
      }),
  );
  const answer = controller.choosePullRequestReadiness(readiness(false));
  await controller.shutdown();
  assert.equal(signal?.aborted, true);
  assert.equal(await answer, "draft");
  assert.equal(
    await controller.choosePullRequestReadiness(readiness(false)),
    "draft",
  );
});

function recordingTracker(runId = "20261114-120000-abcd") {
  const opened: RunWait[] = [];
  const closed: string[] = [];
  const open = new Map<string, RunWait>();
  const tracker: WaitTracker = {
    runId,
    open(wait) {
      opened.push(wait);
      open.set(wait.id, wait);
    },
    close(id) {
      closed.push(id);
      open.delete(id);
    },
  };
  return { tracker, opened, closed, open };
}

test("withDialogWait opens an attempt-qualified dialog wait matching terminalOnly and closes on resolve/throw", async () => {
  for (const terminalOnly of [true, false]) {
    const pi = fakeExtensionApi();
    const workers = {
      run: async () => result,
      resume: async () => result,
      active: () => undefined,
      stopActive: async () => {},
    };
    const controller = new ConsoleController({
      pi,
      workers,
      startRun: async () => ({ status: "no-work" }),
      terminalOnly,
      now: () => new Date("2026-11-14T12:00:05.000Z"),
    });
    const rec = recordingTracker("20261114-120000-aaaa");
    controller.setWaitTracker(rec.tracker);

    const value = await controller.withDialogWait(
      "Approve planning",
      async () => {
        assert.equal(rec.open.size, 1);
        const [w] = [...rec.open.values()];
        assert.equal(w!.kind, "dialog");
        assert.equal(w!.reason, "Approve planning");
        assert.equal(w!.terminalOnly, terminalOnly);
        assert.equal(w!.id, "20261114-120000-aaaa:dialog:1");
        return "ok";
      },
    );
    assert.equal(value, "ok");
    assert.equal(rec.open.size, 0);

    await assert.rejects(
      () =>
        controller.withDialogWait("Confirm guidance", async () => {
          assert.equal(rec.open.size, 1);
          throw new Error("dialog cancelled");
        }),
      /dialog cancelled/,
    );
    assert.equal(rec.open.size, 0);
  }
});

test("choosePullRequestReadiness opens and closes a dialog wait", async () => {
  const pi = fakeExtensionApi();
  const workers = {
    run: async () => result,
    resume: async () => result,
    active: () => undefined,
    stopActive: async () => {},
  };
  const rec = recordingTracker();
  let sawOpen = false;
  const controller = new ConsoleController({
    pi,
    workers,
    startRun: async () => ({ status: "no-work" }),
    terminalOnly: false,
    select: async () => {
      sawOpen =
        rec.open.size === 1 &&
        [...rec.open.values()][0]!.reason === "Mark PR ready?";
      return "Mark ready for review";
    },
  });
  controller.setWaitTracker(rec.tracker);
  assert.equal(
    await controller.choosePullRequestReadiness(readiness(false)),
    "ready",
  );
  assert.equal(sawOpen, true);
  assert.equal(rec.open.size, 0);
});

test("agent_settled opens a question wait only on settled non-error planning turns", async () => {
  const { controller } = setup();
  const rec = recordingTracker("20261114-120000-bbbb");
  controller.setWaitTracker(rec.tracker);

  // Outside planning: no wait.
  controller.onAgentEnd([{ role: "assistant", stopReason: "stop" }]);
  controller.onAgentSettled({ aborted: false });
  assert.equal(rec.opened.length, 0);

  // Start planning conversation.
  const planningPromise = controller.runPlanning(launch);

  // Error or aborted assistant stopReason -> no wait.
  for (const stopReason of ["error", "aborted"]) {
    controller.onAgentStart();
    controller.onAgentEnd([{ role: "assistant", stopReason }]);
    controller.onAgentSettled({ aborted: false });
    assert.equal(rec.opened.length, 0);
  }

  // agent_settled({ aborted: true }) after a normal assistant stop -> no wait.
  controller.onAgentStart();
  controller.onAgentEnd([{ role: "assistant", stopReason: "stop" }]);
  controller.onAgentSettled({ aborted: true });
  assert.equal(rec.opened.length, 0);

  // agent_end alone (without agent_settled, e.g., queued continuation/retry) -> no wait.
  controller.onAgentStart();
  controller.onAgentEnd([{ role: "assistant", stopReason: "stop" }]);
  assert.equal(rec.opened.length, 0);

  // Settled non-aborted normal turn opens question wait.
  controller.onAgentSettled({ aborted: false });
  assert.equal(rec.opened.length, 1);
  assert.equal(rec.opened[0]!.kind, "question");
  assert.equal(rec.opened[0]!.reason, "Question");
  assert.equal(rec.open.size, 1);

  // onAgentStart closes it.
  controller.onAgentStart();
  assert.equal(rec.open.size, 0);

  // Accepted planning.submit clears planning.launch so agent_settled causes no openWait.
  await controller.submitPlanning({ status: "done", summary: "done" }, "no-pr");
  await planningPromise;
  controller.onAgentEnd([{ role: "assistant", stopReason: "stop" }]);
  controller.onAgentSettled({ aborted: false });
  assert.equal(rec.opened.length, 1);
});

test("supervisor waits: fast path, real read-only directory scan, expiry, and stale-scan guards", async (t) => {
  const channelRoot = await fs.mkdtemp(join(tmpdir(), "supervisor-channels-"));
  t.after(() => fs.rm(channelRoot, { recursive: true, force: true }));

  let nowMs = Date.parse("2026-11-14T12:00:00.000Z");
  let activeWorker: { id: string; state: string } | undefined = {
    id: "worker-async-42",
    state: "running",
  };
  const reader = createSupervisorRequestReader({
    channelRoot,
    now: () => nowMs,
  });

  const pi = fakeExtensionApi();
  const workers = {
    run: async () => result,
    resume: async () => result,
    active: () => activeWorker,
    stopActive: async () => {},
  };
  const controller = new ConsoleController({
    pi,
    workers,
    startRun: async () => ({ status: "no-work" }),
    terminalOnly: false,
    now: () => new Date(nowMs),
    listPendingSupervisorRequests: reader,
  });
  const rec = recordingTracker("20261114-120000-cccc");
  controller.setWaitTracker(rec.tracker);

  // Fast path ignores expectsReply: false and wrong worker runId.
  controller.onSupervisorRequest({
    id: "req-progress",
    runId: "worker-async-42",
    expectsReply: false,
  });
  controller.onSupervisorRequest({
    id: "req-other",
    runId: "other-worker-99",
    expectsReply: true,
  });
  assert.equal(rec.opened.length, 0);

  // Fast path opens for active worker with attempt-qualified ID.
  controller.onSupervisorRequest({
    requestId: "req-fast",
    runId: "worker-async-42",
    expectsReply: true,
  });
  assert.equal(rec.open.has("20261114-120000-cccc:supervisor:req-fast"), true);

  // Error tool_result does NOT close it.
  controller.onSupervisorToolResult({
    toolName: "subagent_reply",
    isError: true,
    details: { replyTo: "req-fast" },
  });
  assert.equal(rec.open.has("20261114-120000-cccc:supervisor:req-fast"), true);

  // Successful tool_result closes it.
  controller.onSupervisorToolResult({
    toolName: "subagent_reply",
    isError: false,
    details: { replyTo: "req-fast" },
  });
  assert.equal(rec.open.size, 0);

  // Write a real pending request file for worker-async-42 (distinct from attempt runId).
  const workerChannel = join(channelRoot, "worker-async-42-patchmill-worker-0");
  await fs.mkdir(join(workerChannel, "requests"), { recursive: true });
  await fs.mkdir(join(workerChannel, "replies"), { recursive: true });
  const reqFile = join(workerChannel, "requests", "req-disk.json");
  await fs.writeFile(
    reqFile,
    JSON.stringify({
      type: "subagent.supervisor.request",
      id: "req-disk",
      createdAt: nowMs,
      expiresAt: nowMs + 10_000,
      reason: "need_decision",
      message: "Should we proceed?",
      expectsReply: true,
      runId: "worker-async-42",
      agent: "patchmill-worker",
      childIndex: 0,
    }),
  );

  // Periodic scan discovers request without message_start.
  await controller.reconcileSupervisorRequests();
  assert.equal(rec.open.has("20261114-120000-cccc:supervisor:req-disk"), true);

  // Expiry closes request with NO tool call while worker remains live.
  nowMs += 20_000;
  await controller.reconcileSupervisorRequests();
  assert.equal(rec.open.size, 0);

  // Stale deferred scan completing after a reply or worker replacement cannot reopen.
  let releaseScan!: (
    value: readonly { id: string; startedAt: string }[],
  ) => void;
  const deferredController = new ConsoleController({
    pi,
    workers,
    startRun: async () => ({ status: "no-work" }),
    listPendingSupervisorRequests: () =>
      new Promise((resolve) => {
        releaseScan = resolve;
      }),
  });
  const rec2 = recordingTracker("20261114-120000-dddd");
  deferredController.setWaitTracker(rec2.tracker);
  deferredController.onSupervisorRequest({
    requestId: "req-race",
    runId: "worker-async-42",
    expectsReply: true,
  });
  const scanPromise = deferredController.reconcileSupervisorRequests();
  deferredController.onSupervisorToolResult({
    toolName: "subagent_reply",
    isError: false,
    details: { replyTo: "req-race" },
  });
  releaseScan([{ id: "req-race", startedAt: "2026-11-14T12:00:00.000Z" }]);
  await scanPromise;
  assert.equal(rec2.open.size, 0);

  // Replacing worker invalidates late scan too.
  activeWorker = { id: "worker-async-43", state: "running" };
  const scanPromise2 = deferredController.reconcileSupervisorRequests();
  activeWorker = { id: "worker-async-44", state: "running" };
  deferredController.onSupervisorRequest({
    requestId: "req-new",
    runId: "worker-async-44",
    expectsReply: true,
  });
  releaseScan([
    { id: "req-old-worker", startedAt: "2026-11-14T12:00:00.000Z" },
  ]);
  await scanPromise2;
  assert.deepEqual(
    [...rec2.open.keys()],
    ["20261114-120000-dddd:supervisor:req-new"],
  );

  // shutdown() closes all console-opened waits.
  await deferredController.shutdown();
  assert.equal(rec2.open.size, 0);
});

const QUOTA_TITLE =
  "The model provider's usage limit is reached. The worker continues at 13:21.";
type Answer = (signal: AbortSignal | undefined) => Promise<string | undefined>;
const untilAborted: Answer = (signal) =>
  new Promise((resolve) => {
    signal!.addEventListener("abort", () => resolve(undefined));
  });

function quotaSetup(answer?: Answer) {
  const asked: { title: string; options: string[] }[] = [];
  const statuses: [string, string | undefined][] = [];
  const pi = fakeExtensionApi();
  const controller = new ConsoleController({
    pi,
    workers: {
      run: async () => result,
      resume: async () => result,
      active: () => undefined,
      stopActive: async () => {},
    },
    startRun: async () => ({ status: "no-work" }),
    workflow: {
      pi,
      turn: {
        sending() {},
        abort() {},
        settled: async () => true,
        idle: async () => {},
      },
      setStatus: (key, text) => statuses.push([key, text]),
    },
    ...(answer
      ? {
          select: (title, options, opts) => {
            asked.push({ title, options });
            return answer(opts?.signal);
          },
        }
      : {}),
  });
  const end = new AbortController();
  let settled: string | undefined;
  const wait = () => {
    const reply = controller.awaitQuotaReset({
      until: new Date(2026, 10, 29, 13, 21),
      signal: end.signal,
    });
    void reply.then((value) => {
      settled = value;
    });
    return reply;
  };
  return { controller, asked, statuses, end, wait, settled: () => settled };
}

test("the quota dialog maps its answers", async () => {
  for (const [choice, expected] of [
    [TRY_NOW, "continue"],
    [STOP_RUN, "stop"],
  ] as const) {
    const s = quotaSetup(async () => choice);
    const reply = s.wait();
    assert.deepEqual(s.asked, [
      { title: QUOTA_TITLE, options: ["Try now", "Stop at Needs Info"] },
    ]);
    assert.equal(await reply, expected);
    assert.deepEqual(s.statuses, []);
    await s.controller.shutdown();
  }
});

test("the end of the wait closes the dialog and continues", async () => {
  const s = quotaSetup(untilAborted);
  const reply = s.wait();
  assert.equal(s.asked.length, 1);
  await tick();
  assert.equal(s.settled(), undefined);
  s.end.abort();
  assert.equal(await reply, "continue");
  assert.deepEqual(s.statuses, [
    [QUESTION_CLOSED_STATUS, QUOTA_TITLE],
    [QUESTION_CLOSED_STATUS, undefined],
  ]);
  await s.controller.shutdown();
});

test("Escape keeps the wait", async () => {
  const s = quotaSetup(async () => undefined);
  const reply = s.wait();
  assert.equal(s.asked.length, 1);
  await tick();
  assert.equal(s.settled(), undefined);
  s.end.abort();
  assert.equal(await reply, "continue");
  // The maintainer closed the dialog, so no "question closed" status.
  assert.deepEqual(s.statuses, []);
  await s.controller.shutdown();
});

test("shutdown after Escape quits", async () => {
  const s = quotaSetup(async () => undefined);
  const reply = s.wait();
  assert.equal(s.asked.length, 1);
  await tick();
  await s.controller.shutdown();
  assert.equal(await reply, "quit");
});

test("shutdown closes an open quota dialog and quits", async () => {
  const s = quotaSetup(untilAborted);
  const reply = s.wait();
  assert.equal(s.asked.length, 1);
  await s.controller.shutdown();
  assert.equal(await reply, "quit");
  assert.equal(await s.wait(), "quit");
  assert.equal(s.asked.length, 1);
});

test("without a dialog the run waits", async () => {
  const s = quotaSetup();
  const reply = s.wait();
  await tick();
  assert.equal(s.settled(), undefined);
  s.end.abort();
  assert.equal(await reply, "continue");
  await s.controller.shutdown();
});

test("a dialog that fails does not end the wait", async () => {
  const s = quotaSetup(async () => {
    throw new Error("Stale UI context");
  });
  const reply = s.wait();
  assert.equal(s.asked.length, 1);
  await tick();
  assert.equal(s.settled(), undefined);
  s.end.abort();
  assert.equal(await reply, "continue");
  await s.controller.shutdown();
});

test("the quota dialog is a Run wait", async () => {
  const s = quotaSetup(untilAborted);
  const rec = recordingTracker();
  s.controller.setWaitTracker(rec.tracker);
  const reply = s.wait();
  assert.equal(s.asked.length, 1);
  assert.deepEqual(
    [...rec.open.values()].map(({ kind, reason }) => ({ kind, reason })),
    [{ kind: "dialog", reason: "Usage limit: continues at 13:21" }],
  );
  s.end.abort();
  await reply;
  assert.equal(rec.opened.length, 1);
  assert.equal(rec.open.size, 0);
  await s.controller.shutdown();
});
