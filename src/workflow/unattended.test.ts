import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setupWorkflow } from "../../test-support/workflow-fixture.ts";
import type { StallLimits } from "../kernel/stall-watch.ts";
import { STEP_DONE_EXTENSION_PATH } from "../pi/step-done-extension.ts";
import type { StepAnswer } from "./engine.ts";
import { statusOf } from "./state.ts";
import { unattendedParticipant } from "./unattended.ts";

const fakePi = new URL("../../test-support/fake-pi.mjs", import.meta.url)
  .pathname;
const YAML = `name: flow
description: Fix it.
steps:
  - id: fix
    prompt: Fix the bug.
    agent_chooses:
      fixed:
        when: The tests pass.
        guard: test -e $PATCHMILL_RUN_DIR/ok || { echo "No ok file" >&2; exit 1; }
        end: done
      again: { when: Start over., goto: fix }
      unclear: { when: The issue is unclear., end: needs-info }
`;
const unclear = { exit: "unclear", summary: "Which bug?" };
const failedReply = {
  type: "message",
  message: {
    role: "assistant",
    stopReason: "error",
    errorMessage: "401 secret text",
  },
};

async function setup(
  t: TestContext,
  steps: unknown[],
  over: { limits?: Partial<StallLimits>; timeoutMs?: number } = {},
) {
  const f = await setupWorkflow(t, { yaml: YAML });
  const script = join(f.dir, "script.json");
  await fs.writeFile(script, JSON.stringify(steps));
  const engine = f.engine(
    unattendedParticipant({
      command: { command: process.execPath, argsPrefix: [fakePi] },
      agentDir: join(f.dir, "agent"),
      extensionPaths: [],
      env: { PATCHMILL_FAKE_PI_SCRIPT: script },
      limits: {
        stopAfterMs: 0,
        maxStalls: 1,
        command: { defaultSeconds: 0, maxSeconds: 0 },
        ...over.limits,
      },
      ...(over.timeoutMs !== undefined ? { timeoutMs: over.timeoutMs } : {}),
    }),
  );
  await engine.start("flow");
  const lines = async <T>(name: string): Promise<T[]> =>
    (await fs.readFile(`${script}.${name}.log`, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as T);
  return {
    f,
    engine,
    prompts: async () =>
      (await lines<{ type: string; message: string }>("commands"))
        .filter((command) => command.type === "prompt")
        .map((command) => command.message),
    answers: () => lines<StepAnswer>("answers"),
    args: () => lines<string[]>("args"),
    pid: () => fs.readFile(`${script}.pid`, "utf8"),
  };
}

const noPhaseText = (text: string) => {
  assert.doesNotMatch(text, /needs-input|JSON|with the result/);
  assert.match(text, /patchmill_step_done/);
};

test("the agent ends its step, and gets a refused guard in the same session", async (t) => {
  const s = await setup(t, [
    { stepDone: [{ exit: "fixed", summary: "Done." }, unclear] },
  ]);
  assert.deepEqual(await s.engine.advance(), {
    kind: "ended",
    status: "needsInfo",
  });
  const [refused, accepted] = await s.answers();
  assert.equal(refused!.ok, false);
  assert.match((refused as { reason: string }).reason, /No ok file/);
  assert.deepEqual(accepted, {
    ok: true,
    now: "The run ended: Needs Info.",
  });
  const args = await s.args();
  assert.equal(args.length, 1);
  assert.ok(args[0]!.includes(STEP_DONE_EXTENSION_PATH));
  assert.ok(!args[0]!.includes("--session"));
  // An ended step gets no reminder.
  assert.equal((await s.prompts()).length, 1);
  const [entry] = (await s.f.state()).history;
  assert.equal(entry!.by, "agent");
  assert.equal(entry!.note, "Which bug?");
});

test("a silent agent gets one reminder, and can still end the step", async (t) => {
  const s = await setup(t, [
    { stdout: "I am done.", reminder: { stepDone: [unclear] } },
  ]);
  assert.equal((await s.engine.advance()).kind, "ended");
  const prompts = await s.prompts();
  assert.equal(prompts.length, 2);
  noPhaseText(prompts[1]!);
});

test("an agent that ignores the reminder stops the run", async (t) => {
  const s = await setup(t, [{ stdout: "Done.", reminder: { stdout: "Yes." } }]);
  const end = await s.engine.advance();
  assert.equal(end.kind, "stopped");
  assert.match(
    (end as { reason: string }).reason,
    /chose no exit, also after a reminder/,
  );
  assert.equal((await s.prompts()).length, 2);
});

test("the Session cap, a stall, and a Provider failure stop the run", async (t) => {
  const cases = [
    {
      step: { hang: true },
      over: { timeoutMs: 400 },
      reason: /reached the Session cap/,
    },
    {
      step: { hang: true },
      over: { limits: { stopAfterMs: 200 } },
      reason: /The step session stopped after 1 stalls/,
    },
    {
      step: { stopReason: "error", sessionEntries: [failedReply] },
      over: {},
      reason: /refused the sign-in/,
    },
  ];
  for (const { step, over, reason } of cases) {
    const s = await setup(t, [step], over);
    const end = await s.engine.advance();
    assert.equal(end.kind, "stopped");
    assert.match((end as { reason: string }).reason, reason);
    assert.doesNotMatch((end as { reason: string }).reason, /secret text/);
  }
});

test("the issue status of a stall has no command of the agent", async (t) => {
  const s = await setup(
    t,
    [
      {
        hang: true,
        sessionEntries: [
          {
            type: "message",
            message: {
              role: "assistant",
              stopReason: "toolUse",
              content: [
                {
                  type: "toolCall",
                  id: "call-1",
                  name: "bash",
                  arguments: { command: "curl -H token-123 example.invalid" },
                },
              ],
            },
          },
        ],
      },
    ],
    { limits: { stopAfterMs: 500 } },
  );
  const end = await s.engine.advance();
  assert.ok(end.kind === "stopped");
  assert.match(end.reason, /token-123/);
  const { summary } = statusOf(await s.f.state());
  assert.match(summary!, /Step "fix" stopped/);
  assert.doesNotMatch(summary!, /token-123/);
});

test("a resumed visit continues its session, and a new visit does not", async (t) => {
  const s = await setup(t, [
    { hang: true },
    { stepDone: [{ exit: "again", summary: "Once more." }] },
    { stepDone: [unclear] },
  ]);
  const pause = new AbortController();
  const first = s.engine.advance(pause.signal);
  while (!(await s.pid().catch(() => "")))
    await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 100));
  pause.abort();
  assert.deepEqual(await first, { kind: "paused", step: "fix" });
  assert.equal((await s.engine.advance()).kind, "ended");
  const sessions = join(await s.f.runFolder(), "sessions");
  const continued = (await s.args()).map((args) => {
    const at = args.indexOf("--session");
    return at < 0 ? undefined : args[at + 1];
  });
  assert.deepEqual(continued, [
    undefined,
    join(sessions, "1", "fake.jsonl"),
    undefined,
  ]);
  const prompts = await s.prompts();
  assert.match(prompts[1]!, /continues the same session/);
  assert.match(prompts[1]!, /Fix the bug\./);
  assert.doesNotMatch(prompts[2]!, /continues the same session/);
});

test("a stall recovery and the Cap warning tell the agent how to end the step", async (t) => {
  const stalled = await setup(
    t,
    [{ hang: true, recovery: { stepDone: [unclear] } }],
    { limits: { stopAfterMs: 1500, maxStalls: 3 } },
  );
  assert.equal((await stalled.engine.advance()).kind, "ended");
  const recovery = (await stalled.prompts())[1]!;
  assert.match(recovery, /This is stall 1 of 3/);
  noPhaseText(recovery);

  // The warning comes 5 minutes before the cap: here after 0.2 seconds.
  const capped = await setup(t, [{ sleepMs: 600, stepDone: [unclear] }], {
    timeoutMs: 300_200,
  });
  assert.equal((await capped.engine.advance()).kind, "ended");
  const warning = (await capped.prompts())[1]!;
  assert.match(warning, /ends this session in 5 minutes/);
  noPhaseText(warning);
});
