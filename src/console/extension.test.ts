import assert from "node:assert/strict";
import test, { after } from "node:test";
import fs from "node:fs/promises";
import { runCommand } from "../process/command.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPatchmillExtension } from "./extension.ts";
import { SubagentsClient, WORKER_AGENT } from "./subagents-client.ts";
import { fakeExtensionApi } from "../../test-support/fake-extension-api.ts";
import { fakeSubagents } from "../../test-support/fake-subagents.ts";
import type { HumanChannel } from "../kernel/human-channel.ts";
import type { PhaseLaunch } from "../kernel/launch.ts";
import type { RunWait, WaitTracker } from "../kernel/run-snapshot.ts";
const sessionDir = await fs.mkdtemp(join(tmpdir(), "console-planning-test-"));
after(() => fs.rm(sessionDir, { recursive: true, force: true }));
for (const args of [
  ["init", "-q"],
  [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-qm",
    "init",
  ],
])
  assert.equal((await runCommand("git", args, { cwd: sessionDir })).code, 0);

const launch: PhaseLaunch = {
  phase: "planning",
  envelope: "Plan",
  promptPath: "p",
  worktree: sessionDir,
  planningReview: {
    issue: { number: 9, title: "Polls" },
    stage: "implementation",
    branch: "agent/issue-9",
    specsDir: "docs/specs",
    plansDir: "docs/plans",
  },
  skillPath: "s",
  sessionDir,
  logPath: "l",
  aggregateLogPath: "a",
  timeoutMs: 1000,
};

for (const failStatus of [false, true]) {
  test(
    failStatus
      ? "a failing status bar does not block shutdown"
      : "the Issue run segment shows in the status bar and shutdown clears it",
    async (t) => {
      const api = fakeExtensionApi();
      await createPatchmillExtension({
        firstIssue: 9,
        startRun: async (_issue, human, observe) => {
          observe({
            issue: 9,
            title: "Polls",
            runId: "r",
            runDir: "r",
            startedAt: "now",
            state: "planning",
            phase: "planning",
            session: 1,
          });
          await human.awaitContinue({ kind: "gate", message: "Merge" });
          return { status: "no-work" };
        },
      })(api);
      t.after(() => api.fire("session_shutdown"));
      await api.fire("session_start");
      assert.equal(
        api.statuses.get("patchmill"),
        "#9 Polls \u00a0·\u00a0 01 planning",
      );
      api.failStatus = failStatus;
      await api.fire("session_shutdown");
      if (!failStatus) assert.equal(api.statuses.get("patchmill"), undefined);
    },
  );
}

test("resize refreshes the title and shutdown removes its listener", async (t) => {
  const api = fakeExtensionApi();
  const before = process.stdout.listenerCount("resize");
  const oldColumns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  t.after(() => {
    if (oldColumns)
      Object.defineProperty(process.stdout, "columns", oldColumns);
    else Reflect.deleteProperty(process.stdout, "columns");
  });
  Object.defineProperty(process.stdout, "columns", {
    configurable: true,
    writable: true,
    value: 80,
  });
  await createPatchmillExtension({
    firstIssue: 9,
    startRun: async (_issue, human, observe) => {
      observe({
        issue: 9,
        title: "A title much too long for the narrow terminal",
        runId: "r",
        runDir: "r",
        startedAt: "now",
        state: "implementation",
        phase: "implementation",
        session: 2,
      });
      await human.awaitContinue({ kind: "gate", message: "Merge" });
      return { status: "no-work" };
    },
  })(api);
  t.after(() => api.fire("session_shutdown"));
  await api.fire("session_start");
  assert.equal(process.stdout.listenerCount("resize"), before + 1);
  assert.equal(
    api.statuses.get("patchmill"),
    "#9 A title much too long for the narrow terminal \u00a0·\u00a0 02 implementation",
  );
  process.stdout.columns = 30;
  process.stdout.emit("resize");
  assert.equal(
    api.statuses.get("patchmill"),
    "#9 A ti… \u00a0·\u00a0 02 implementation",
  );
  await api.fire("session_shutdown");
  assert.equal(process.stdout.listenerCount("resize"), before);
});

test("shutdown before session_start is safe", async () => {
  const api = fakeExtensionApi();
  await createPatchmillExtension({
    startRun: async () => ({ status: "no-work" }),
  })(api);
  await api.fire("session_shutdown");
});

test("the first Issue run starts after stray workers are stopped", async () => {
  let active = true;
  const bus = fakeSubagents({
    status: () => ({
      asyncSnapshot: {
        runs: active
          ? [
              {
                id: "stray",
                state: "running",
                children: [{ agent: WORKER_AGENT }],
              },
            ]
          : [],
      },
    }),
    stop: () => {
      active = false;
      return {};
    },
  });
  const api = fakeExtensionApi(bus);
  const started: number[] = [];
  await createPatchmillExtension({
    firstIssue: 9,
    startRun: async (issue) => {
      assert.equal(active, false);
      started.push(issue);
      return { status: "no-work" };
    },
  })(api);
  await api.fire("session_start");
  assert.deepEqual(
    bus.requests.map((r) => r.method),
    ["ping", "status", "stop", "status"],
  );
  assert.deepEqual(started, [9]);
  await api.fire("session_shutdown");
  assert.equal(bus.listenerCount(), 0);
});

test("a stuck stray worker blocks the start and says why", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  let statuses = 0;
  const bus = fakeSubagents({
    status: () => {
      if (++statuses > 1) t.mock.timers.tick(60_001);
      return {
        asyncSnapshot: {
          runs: [
            {
              id: "stuck",
              state: "running",
              children: [{ agent: WORKER_AGENT }],
            },
          ],
        },
      };
    },
  });
  const api = fakeExtensionApi(bus);
  let started = false;
  await createPatchmillExtension({
    firstIssue: 9,
    startRun: async () => {
      started = true;
      return { status: "no-work" };
    },
  })(api);
  await api.fire("session_start");
  assert.equal(started, false);
  assert.equal(
    api.messages.at(-1)?.message.content,
    "Worker stuck did not stop. Patchmill will not start the Issue run.",
  );
  assert.equal(
    await api.callCommand("10"),
    "Worker stuck did not stop. Patchmill will not start the Issue run.",
  );
  assert.equal(started, false);
  await api.fire("session_shutdown");
});

test("pending cleanup refuses command starts until cleanup succeeds", async () => {
  const api = fakeExtensionApi();
  let finish!: (workers: { id: string; state: string }[]) => void;
  const pending = new Promise<{ id: string; state: string }[]>((resolve) => {
    finish = resolve;
  });
  class PendingClient extends SubagentsClient {
    override activeWorkers() {
      return pending;
    }
  }
  const started: number[] = [];
  await createPatchmillExtension({
    firstIssue: 9,
    client: (events) => new PendingClient(events),
    startRun: async (issue) => {
      started.push(issue);
      return { status: "no-work" };
    },
  })(api);
  const startup = api.fire("session_start");
  try {
    assert.equal(
      await api.callCommand("10"),
      "Stray-worker cleanup is pending. Patchmill will not start the Issue run.",
    );
    assert.deepEqual(started, []);
  } finally {
    finish([]);
    await startup;
    await api.fire("session_shutdown");
  }
  assert.deepEqual(started, [9]);
});

test("rejected cleanup keeps command starts closed and explains the failure", async () => {
  const bus = fakeSubagents({
    status: () => ({
      error: { code: "cleanup_failed", message: "status unavailable" },
    }),
  });
  const api = fakeExtensionApi(bus);
  const started: number[] = [];
  await createPatchmillExtension({
    firstIssue: 9,
    startRun: async (issue) => {
      started.push(issue);
      return { status: "no-work" };
    },
  })(api);
  await api.fire("session_start");
  const reason =
    "Stray-worker cleanup failed: status unavailable. Patchmill will not start the Issue run.";
  assert.equal(api.messages.at(-1)?.message.content, reason);
  assert.equal(await api.callCommand("10"), reason);
  assert.deepEqual(started, []);
  await api.fire("session_shutdown");
});

test("tools confirm submissions, preserve declined planning, and expose status", async () => {
  const api = fakeExtensionApi();
  let human!: HumanChannel;
  const results: boolean[] = [];
  let firstRunFinished!: () => void;
  const firstRun = new Promise<void>((resolve) => {
    firstRunFinished = resolve;
  });
  const started: number[] = [];
  await createPatchmillExtension({
    firstIssue: 9,
    client: (events) => new SubagentsClient(events),
    startRun: async (issue, channel) => {
      started.push(issue);
      human = channel;
      results.push((await channel.runPlanning(launch)).session.aborted);
      firstRunFinished();
      return { status: "no-work" };
    },
  })(api);
  await api.fire("session_start");
  assert.equal(api.tools.size, 7);
  assert.equal(api.tools.has("patchmill_start_issue_run"), false);
  assert.equal(
    await api.callTool(
      "patchmill_submit_planning_result",
      {
        status: "done",
        summary: "ok",
        highlights: ["Persist votes", "Restore lock"],
      },
      { select: "Request changes" },
    ),
    "Not submitted. Ask the maintainer what to change.",
  );
  assert.deepEqual(results, []);
  assert.equal(
    await api.callTool("patchmill_continue_issue_run", {}),
    "No Issue run is waiting for a merge.",
  );
  assert.equal(
    await api.callTool("patchmill_confirm_block_guidance", { text: "fix" }),
    "No worker is blocked.",
  );
  assert.deepEqual(
    JSON.parse(await api.callTool("patchmill_run_status", {})),
    {},
  );
  await api.callTool("patchmill_submit_planning_result", {
    status: "done",
    summary: "ok",
    highlights: ["Persist votes", "Restore lock"],
  });
  await firstRun;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(results, [false]);
  assert.equal(api.selections.length, 2);
  assert.match(
    api.selections[0]!.title,
    /^Have you reviewed the plan for issue #9: Polls/,
  );
  assert.deepEqual(api.selections[0]!.options, [
    "Reviewed, continue",
    "Request changes",
  ]);
  const guidance = human.awaitGuidance("blocked");
  await api.fire("session_shutdown");
  await api.fire("session_shutdown");
  assert.deepEqual(results, [false]);
  assert.deepEqual(await guidance, { kind: "quit" });
});

test("issue command refuses active and closing runs, validates issue numbers, and switches without confirmation", async () => {
  const api = fakeExtensionApi();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const switched: number[] = [];
  await createPatchmillExtension({
    firstIssue: 9,
    switchIssue: async (issue) => {
      switched.push(issue);
    },
    startRun: async () => {
      await pending;
      return { status: "no-work" };
    },
  })(api);
  await api.fire("session_start");
  assert.equal(await api.callCommand("10"), "An Issue run is already active.");
  assert.deepEqual(switched, []);
  finish();
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (const value of ["", "0", "-1", "1.5", "2 extra", "9007199254740992"]) {
    assert.match((await api.callCommand(value))!, /positive integer/);
  }
  await api.callCommand("10");
  assert.deepEqual(switched, [10]);
  assert.deepEqual(api.confirmations, []);
  await api.fire("session_shutdown");
  assert.equal(await api.callCommand("11"), "The console is shutting down.");
  assert.deepEqual(switched, [10]);
});

test("session_start passes ui.select to the controller", async (t) => {
  const api = fakeExtensionApi();
  let channel: HumanChannel | undefined;
  await createPatchmillExtension({
    firstIssue: 9,
    client: (events) => new SubagentsClient(events),
    startRun: async (_issue, human) => {
      channel = human;
      return { status: "no-work" };
    },
  })(api);
  t.after(() => api.fire("session_shutdown"));
  api.selectAnswer = "Mark ready for review";
  await api.fire("session_start");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(channel);
  assert.equal(
    await channel.choosePullRequestReadiness({
      issue: 9,
      pullRequest: { number: 4, url: "https://x/pr/4" },
      draftFirst: false,
    }),
    "ready",
  );
  assert.deepEqual(api.selections.at(-1)?.options, [
    "Mark ready for review",
    "Keep as draft",
  ]);
});

test("extension wires dialog waits, question waits, and leaves post-run retro unwrapped", async (t) => {
  const api = fakeExtensionApi();
  const opened: RunWait[] = [];
  const open = new Map<string, RunWait>();
  const tracker: WaitTracker = {
    runId: "20261114-120000-eeee",
    open(wait) {
      opened.push(wait);
      open.set(wait.id, wait);
    },
    close(id) {
      open.delete(id);
    },
  };
  let channel: HumanChannel | undefined;
  let releaseRun!: () => void;
  await createPatchmillExtension({
    firstIssue: 9,
    terminalOnlyConsole: false,
    client: (events) => new SubagentsClient(events),
    startRun: async (_issue, human) => {
      channel = human;
      human.setWaitTracker?.(tracker);
      const planning = human.runPlanning(launch);
      await new Promise<void>((resolve) => {
        releaseRun = resolve;
      });
      await planning;
      human.setWaitTracker?.(undefined);
      return { status: "completed", issue: 9 };
    },
  })(api);
  t.after(() => api.fire("session_shutdown"));
  await api.fire("session_start");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(channel);
  assert.equal(channel.terminalOnly, false);

  // Spec explainer dialog opens and closes a dialog wait.
  await api.callTool("patchmill_ask_spec_explainer", {}, { confirm: false });
  assert.ok(
    opened.some(
      (w) =>
        w.kind === "dialog" &&
        w.reason === "Spec explainer?" &&
        !w.terminalOnly,
    ),
  );
  assert.equal(open.size, 0);

  // agent_settled during planning opens a question wait; before_agent_start closes it.
  await api.fire("agent_end", {
    messages: [{ role: "assistant", stopReason: "stop" }],
  });
  await api.fire("agent_settled", { aborted: false });
  assert.equal(open.size, 1);
  assert.equal([...open.values()][0]!.kind, "question");
  await api.fire("before_agent_start", {});
  assert.equal(open.size, 0);

  // Confirm block guidance dialog opens and closes a dialog wait.
  await api.callTool(
    "patchmill_confirm_block_guidance",
    { guidance: "Try again" },
    { confirm: false },
  );
  assert.ok(
    opened.some((w) => w.kind === "dialog" && w.reason === "Confirm guidance"),
  );
  assert.equal(open.size, 0);

  // Submit planning result dialog opens and closes a dialog wait.
  await api.callTool(
    "patchmill_submit_planning_result",
    {
      status: "done",
      summary: "Planned",
      highlights: ["First decision", "Second decision"],
    },
    { select: "Approve and continue" },
  );
  assert.ok(
    opened.some((w) => w.kind === "dialog" && w.reason === "Approve planning"),
  );
  assert.equal(open.size, 0);

  releaseRun();
  await new Promise((resolve) => setImmediate(resolve));

  // Post-run retro dialog does NOT open any Run wait.
  const countBeforeRetro = opened.length;
  await api.callTool("patchmill_offer_retro", {});
  assert.equal(opened.length, countBeforeRetro);
});
