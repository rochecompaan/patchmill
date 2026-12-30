import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { HumanChannel } from "./human-channel.ts";
import type { PhaseLaunch, PhaseLauncher, PhaseRun } from "./launch.ts";
import { launchWithQuotaWaits } from "./quota-wait.ts";
import type { Stall } from "./stall-watch.ts";

const done = { status: "done" as const, summary: "Finished" };
const valid: Partial<PhaseRun> = { result: { ok: true, result: done } };
const LIMIT = (minutes: number) =>
  `You have hit your ChatGPT usage limit. Try again in ~${minutes} min.`;
const AGAIN =
  "The usage limit is reached again without progress. Patchmill does not wait again.";
const reply = { content: [], stopReason: "stop" };
const abortedReply = { content: [], stopReason: "aborted" };
const quota = (errorMessage = LIMIT(5)) => ({
  content: [],
  stopReason: "error",
  errorMessage,
});
type Call = { entries?: object[]; run?: Partial<PhaseRun>; throws?: string };
type Answer = HumanChannel["awaitQuotaReset"];

async function setup(
  t: TestContext,
  calls: Call[],
  options: {
    answer?: Answer;
    phase?: PhaseLaunch["phase"];
    signal?: AbortSignal;
    sleep?: (
      ms: number,
      signal: AbortSignal,
      sessionDir: string,
      advance: () => void,
    ) => Promise<void>;
  } = {},
) {
  const dir = await fs.mkdtemp(join(tmpdir(), "quota-wait-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const sessionDir = join(dir, "sessions");
  await fs.mkdir(sessionDir);
  const start = new Date(2026, 10, 29, 12, 0);
  const clock = new Date(start);
  const launches: PhaseLaunch[] = [];
  const guidance: string[] = [];
  const lines: string[] = [];
  const sleeps: number[] = [];
  let entryCount = 0;
  const launcher: PhaseLauncher = async (launch) => {
    const call = calls[launches.length];
    launches.push(launch);
    assert.ok(call, `unexpected launch ${launches.length}`);
    for (const message of call.entries ?? [])
      await fs.appendFile(
        join(sessionDir, "s.jsonl"),
        `${JSON.stringify({
          type: "message",
          timestamp: new Date(clock.getTime() + ++entryCount).toISOString(),
          message: { role: "assistant", ...message },
        })}\n`,
      );
    if (call.throws) throw new Error(call.throws);
    return {
      result: { ok: false, reason: "No result block.", missing: true },
      session: { exitCode: 1, timedOut: false, aborted: false },
      ...call.run,
    };
  };
  const launch: PhaseLaunch = {
    phase: options.phase ?? "implementation",
    envelope: "envelope",
    promptPath: join(dir, "prompt.md"),
    worktree: dir,
    skillPath: "/skill",
    sessionDir,
    logPath: join(dir, "session-1.log"),
    aggregateLogPath: join(dir, "pi.log"),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const human = options.answer && {
    runPlanning: launcher,
    runImplementation: launcher,
    resumeImplementation: (next: PhaseLaunch, text: string) => {
      guidance.push(text);
      return launcher(next);
    },
    awaitQuotaReset: options.answer,
  };
  const run = await launchWithQuotaWaits({
    launch,
    launcher,
    ...(human ? { human: human as unknown as HumanChannel } : {}),
    now: () => new Date(clock),
    sleep: async (ms, signal) => {
      const advance = () => void clock.setTime(clock.getTime() + ms);
      if (options.sleep) return options.sleep(ms, signal, sessionDir, advance);
      sleeps.push(ms);
      advance();
    },
    report: async (line) => {
      lines.push(line);
    },
  });
  const waited = (clock.getTime() - start.getTime()) / 60_000;
  return { run, launch, launches, guidance, lines, sleeps, waited };
}

/** A sleep that ends only with its signal, and records that it did. */
function openSleep() {
  let aborted = 0;
  return {
    aborted: () => aborted,
    sleep: async (_ms: number, signal: AbortSignal) => {
      if (!signal.aborted) await once(signal, "abort");
      aborted++;
    },
  };
}

test("waits 1 minute past the reset and continues the same session", async (t) => {
  const s = await setup(t, [{ entries: [reply, quota()] }, { run: valid }]);
  assert.deepEqual(s.run.result, { ok: true, result: done });
  assert.equal(s.waited, 6);
  assert.ok(Math.max(...s.sleeps) <= 30_000);
  assert.equal(s.launches.length, 2);
  const [first, second] = [s.launches[0]!, s.launches[1]!];
  assert.equal(second.sessionFile, join(s.launch.sessionDir, "s.jsonl"));
  assert.equal(second.appendLogs, true);
  assert.equal(second.sessionDir, first.sessionDir);
  assert.notEqual(second.promptPath, first.promptPath);
  assert.match(
    await fs.readFile(second.promptPath, "utf8"),
    /^The model provider's usage limit stopped this session\./,
  );
  assert.match(
    s.lines[0]!,
    /^The model provider's usage limit is reached\. Patchmill waits until \d\d:\d\d and then continues the same session\.$/,
  );
  assert.equal(s.lines[1], "Patchmill continues the session.");
  assert.equal(s.lines.length, 2);
});

test("a second limit after progress waits again", async (t) => {
  const s = await setup(t, [
    { entries: [quota()] },
    { entries: [reply, quota()] },
    { run: valid },
  ]);
  assert.equal(s.launches.length, 3);
  assert.equal(s.run.result.ok, true);
  assert.equal(s.waited, 12);
});

for (const [name, entries] of [
  ["a second limit without progress stops", [quota()]],
  ["an aborted reply is not progress", [abortedReply, quota()]],
] as const)
  test(name, async (t) => {
    const s = await setup(t, [
      { entries: [reply, quota()] },
      { entries: [...entries] },
    ]);
    assert.equal(s.launches.length, 2);
    assert.equal(s.run.result.ok, false);
    assert.equal(s.lines.at(-1), AGAIN);
  });

test("a different failure after the wait is returned", async (t) => {
  const s = await setup(t, [
    { entries: [quota()] },
    { entries: [quota("Overloaded")] },
  ]);
  assert.equal(s.launches.length, 2);
  assert.equal(s.run.result.ok, false);
  assert.deepEqual(s.run.providerFailure, {
    kind: "other",
    message: "Overloaded",
  });
  assert.equal(s.lines.length, 2);
});

test("a launch that throws stops with the first run", async (t) => {
  const s = await setup(t, [
    { entries: [quota()], run: { session: failedSession(7) } },
    // It wrote another message before it failed.
    { entries: [reply], throws: "spawn failed" },
  ]);
  assert.equal(s.launches.length, 2);
  assert.equal(s.run.session.exitCode, 7);
  assert.deepEqual(s.run.providerFailure, {
    kind: "quota",
    message: LIMIT(5),
  });
  assert.equal(s.lines.at(-1), "The session could not continue: spawn failed");
});

test("a launch without a new message names its reason", async (t) => {
  const s = await setup(t, [
    { entries: [quota()], run: { session: failedSession(7) } },
    { run: { result: { ok: false, reason: "pi-subagents: gone" } } },
  ]);
  assert.equal(s.launches.length, 2);
  assert.equal(s.run.session.exitCode, 7);
  assert.equal(s.run.providerFailure?.kind, "quota");
  assert.equal(
    s.lines.at(-1),
    "The session could not continue: pi-subagents: gone",
  );
});

test("a launch without a message or a reason names the log", async (t) => {
  const s = await setup(t, [{ entries: [quota()] }, {}]);
  assert.equal(s.launches.length, 2);
  assert.equal(s.run.providerFailure?.kind, "quota");
  assert.equal(
    s.lines.at(-1),
    `The session could not continue: see ${s.launch.logPath}`,
  );
});

test("a deleted session file does not start a new session", async (t) => {
  let deleted = false;
  const s = await setup(t, [{ entries: [quota()] }], {
    sleep: async (_ms, _signal, sessionDir, advance) => {
      await fs.rm(join(sessionDir, "s.jsonl"), { force: true });
      deleted = true;
      advance();
    },
  });
  assert.ok(deleted);
  assert.equal(s.launches.length, 1);
  assert.deepEqual(s.run.providerFailure, { kind: "quota", message: LIMIT(5) });
  assert.match(s.lines.at(-1)!, /^The session could not continue: ENOENT/);
});

test("a continuation that times out is returned as it is", async (t) => {
  const s = await setup(t, [
    { entries: [quota()] },
    { run: { session: { exitCode: null, timedOut: true, aborted: false } } },
  ]);
  assert.equal(s.run.session.timedOut, true);
  assert.equal(s.run.providerFailure, undefined);
});

test("no wait without a reset time", async (t) => {
  const s = await setup(t, [
    { entries: [quota("Codex error: The usage limit has been reached")] },
  ]);
  assert.equal(s.launches.length, 1);
  assert.equal(s.run.result.ok, false);
  assert.deepEqual(s.lines, []);
});

test("waits for a reset 6 hours away", async (t) => {
  const s = await setup(t, [{ entries: [quota(LIMIT(360))] }, { run: valid }]);
  assert.equal(s.launches.length, 2);
  assert.equal(s.run.result.ok, true);
  assert.equal(s.waited, 361);
});

test("no wait for a reset more than 6 hours away", async (t) => {
  const s = await setup(t, [{ entries: [quota(LIMIT(361))] }]);
  assert.equal(s.launches.length, 1);
  assert.equal(s.run.result.ok, false);
  assert.equal(s.waited, 0);
});

test("no sleep when the wait is already over", async (t) => {
  const s = await setup(t, [
    { entries: [quota("usage limit: resets 11:58:00 AM")] },
    { run: valid },
  ]);
  assert.equal(s.launches.length, 2);
  assert.equal(s.run.result.ok, true);
  assert.deepEqual(s.sleeps, []);
});

test("no wait after a timeout, an abort, or a Stall limit", async (t) => {
  const session = { exitCode: null, timedOut: false, aborted: false };
  const cases: [string, Partial<PhaseRun>][] = [
    ["timeout", { session: { ...session, timedOut: true } }],
    ["abort", { session: { ...session, aborted: true } }],
    ["Stall limit", { session, stallBlock: "stalled" }],
  ];
  for (const [name, run] of cases)
    await t.test(name, async (t) => {
      const s = await setup(t, [{ entries: [quota()], run }]);
      assert.equal(s.launches.length, 1);
      assert.deepEqual(s.run.session, run.session);
      assert.deepEqual(s.lines, []);
    });
});

test("a stop signal during the wait returns an abort", async (t) => {
  const stop = new AbortController();
  const s = await setup(t, [{ entries: [quota()] }], {
    signal: stop.signal,
    sleep: async () => stop.abort(),
  });
  assert.equal(s.launches.length, 1);
  assert.equal(s.run.session.aborted, true);
  assert.equal(s.lines.length, 1);
});

test("the Stalls of both parts are added", async (t) => {
  const stall: Stall = {
    number: 1,
    kind: "stall-stop",
    calls: [],
    quietMs: 1,
    tried: [],
  };
  const s = await setup(t, [
    { entries: [quota()], run: { stalls: [stall] } },
    { run: { ...valid, stalls: [stall] } },
  ]);
  assert.equal(s.launches.length, 2);
  assert.equal(s.run.stalls?.length, 2);

  const failed = await setup(t, [
    { entries: [quota()], run: { stalls: [stall] } },
    { run: { stalls: [stall] } },
  ]);
  assert.match(failed.lines.at(-1)!, /^The session could not continue/);
  assert.equal(failed.run.providerFailure?.kind, "quota");
  assert.equal(failed.run.stalls?.length, 2);
});

test("interactive planning never waits", async (t) => {
  const s = await setup(t, [{ entries: [quota()] }], {
    phase: "planning",
    answer: async () => assert.fail("no dialog"),
  });
  assert.equal(s.launches.length, 1);
  assert.equal(s.run.result.ok, false);
});

test("unattended planning waits", async (t) => {
  const s = await setup(t, [{ entries: [quota()] }, { run: valid }], {
    phase: "planning",
  });
  assert.equal(s.launches.length, 2);
});

test("Try now can be repeated without progress", async (t) => {
  const open = openSleep();
  let answers = 0;
  const s = await setup(
    t,
    [{ entries: [quota()] }, { entries: [quota()] }, { run: valid }],
    {
      sleep: open.sleep,
      answer: async ({ signal }) => {
        assert.equal(signal.aborted, false);
        answers++;
        return "continue";
      },
    },
  );
  assert.equal(s.launches.length, 3);
  assert.equal(s.run.result.ok, true);
  assert.equal(answers, 2);
  assert.equal(open.aborted(), 2);
  assert.equal(s.launches[1]!.appendLogs, true);
  assert.match(s.guidance[0]!, /^The model provider's usage limit stopped/);
});

test("Stop returns the failed run", async (t) => {
  const open = openSleep();
  const s = await setup(t, [{ entries: [quota()] }], {
    sleep: open.sleep,
    answer: async () => "stop",
  });
  assert.equal(s.launches.length, 1);
  assert.equal(s.run.result.ok, false);
  assert.equal(s.run.session.aborted, false);
  assert.equal(open.aborted(), 1);
});

test("every stop keeps the usage limit that Patchmill read", async (t) => {
  const failure = { kind: "quota", message: LIMIT(5) };
  const stopped = await setup(t, [{ entries: [quota()] }], {
    sleep: openSleep().sleep,
    answer: async () => "stop",
  });
  assert.deepEqual(stopped.run.providerFailure, failure);
  const again = await setup(t, [
    { entries: [quota()] },
    { entries: [quota()] },
  ]);
  assert.equal(again.lines.at(-1), AGAIN);
  assert.deepEqual(again.run.providerFailure, failure);
  const far = await setup(t, [{ entries: [quota(LIMIT(361))] }]);
  assert.deepEqual(far.run.providerFailure, {
    kind: "quota",
    message: LIMIT(361),
  });
});

test("Quit returns an abort", async (t) => {
  const open = openSleep();
  const s = await setup(t, [{ entries: [quota()] }], {
    sleep: open.sleep,
    answer: async () => "quit",
  });
  assert.equal(s.launches.length, 1);
  assert.equal(s.run.session.aborted, true);
  assert.equal(open.aborted(), 1);
});

test("the worker continues at the end of the wait", async (t) => {
  let until: Date | undefined;
  const s = await setup(t, [{ entries: [quota()] }, { entries: [quota()] }], {
    answer: async (input) => {
      until = input.until;
      if (!input.signal.aborted) await once(input.signal, "abort");
      return "continue";
    },
  });
  assert.equal(s.launches.length, 2);
  assert.equal(s.guidance.length, 1);
  assert.deepEqual(until, new Date(2026, 10, 29, 12, 6));
  // The wait completed, so a limit without progress stops the run.
  assert.equal(s.lines.at(-1), AGAIN);
});

function failedSession(exitCode: number): PhaseRun["session"] {
  return { exitCode, timedOut: false, aborted: false };
}
