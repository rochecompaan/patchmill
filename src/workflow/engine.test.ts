import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  choose,
  scriptedParticipant,
  setupWorkflow,
  untilAborted,
} from "../../test-support/workflow-fixture.ts";
import type { WorkflowState } from "../kernel/workflow-state.ts";
import type { WorkflowEngineInput } from "./engine.ts";
import type { PromptEnd } from "./participant.ts";
import { readRunState, writeRunState } from "./state.ts";

const flow = (steps: string) =>
  `name: flow\ndescription: A test.\nsteps:\n${steps}`;

type Script = Parameters<typeof scriptedParticipant>[0];

/** Starts the workflow `steps` and advances it once. */
async function go(
  t: TestContext,
  steps: string,
  script: Script = {},
  over: Partial<WorkflowEngineInput> = {},
) {
  const f = await setupWorkflow(t, { yaml: flow(steps) });
  const people = scriptedParticipant(script);
  const engine = f.engine(people.participant, over);
  await engine.start("flow");
  return { f, people, engine, result: await engine.advance() };
}

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail("the condition did not become true");
}

const stops: [name: string, steps: string, reason: RegExp, script?: Script][] =
  [
    [
      "an exit code that the step does not list",
      "  - { id: one, run: 'echo broken >&2; exit 7' }\n",
      /code 7[\s\S]*broken/,
    ],
    [
      "a cwd without a value",
      "  - { id: one, run: 'true', cwd: $PATCHMILL_NOPE }\n",
      /PATCHMILL_NOPE has no value/,
    ],
    [
      "a cwd that does not exist",
      "  - { id: one, run: 'true', cwd: missing/folder }\n",
      /missing\/folder/,
    ],
    [
      "a missing sets value with code 0",
      "  - { id: one, run: echo A=1, sets: [A, B] }\n",
      /no value for B/,
    ],
    [
      "a guard that refuses the exit of a script",
      "  - id: one\n    run: 'true'\n    exit_codes:\n      0: { name: ok, guard: 'echo not yet >&2; exit 1', end: done }\n",
      /guard refused[\s\S]*not yet/,
    ],
    [
      "a failed session",
      "  - { id: one, prompt: Work. }\n",
      /Session cap reached/,
      {
        prompt: [
          async () => ({ kind: "failed", reason: "Session cap reached" }),
        ],
      },
    ],
    [
      "a question that nobody can answer",
      "  - id: one\n    ask: Really?\n    maintainer_chooses:\n      yes: { label: Y, end: done }\n",
      /Really\?/,
      { ask: [async () => ({ kind: "no-answer" })] },
    ],
  ];
for (const [name, steps, reason, script] of stops)
  test(`the run stops on its step: ${name}`, async (t) => {
    const { f, result } = await go(t, steps, script);
    assert.ok(result.kind === "stopped", JSON.stringify(result));
    assert.equal(result.step, "one");
    assert.match(result.reason, reason);
    assert.deepEqual(f.statuses, ["inProgress", "needsInfo"]);
    const state = await f.state();
    assert.deepEqual([state.step, state.visit], ["one", 1]);
    assert.deepEqual(state.history, []);
  });

test("the run stops when a script reaches its limit", async (t) => {
  const { result } = await go(
    t,
    "  - { id: one, run: sleep 20 }\n",
    {},
    { timeoutMinutes: 0.005 },
  );
  assert.ok(result.kind === "stopped");
  assert.match(result.reason, /limit of 0.005 minutes/);
});

test("a stopped run starts its step again as a new visit", async (t) => {
  const { f, engine } = await go(
    t,
    "  - { id: one, run: test -e $PATCHMILL_RUN_DIR/ok }\n",
  );
  await fs.writeFile(join(await f.runFolder(), "ok"), "");
  await engine.start("flow");
  assert.deepEqual(await engine.advance(), { kind: "ended", status: "done" });
  assert.equal((await f.state()).history[0]!.visit, 2);
  assert.deepEqual(f.statuses, [
    "inProgress",
    "needsInfo",
    "inProgress",
    "done",
  ]);
});

const WAIT = `  - id: one
    wait: test -e $PATCHMILL_RUN_DIR/ok
    exit_codes:
      0: { name: ok, end: done }
      1: { name: open, keep_waiting: true }
`;

test("25 checks keep the visit and the loop count", async (t) => {
  const check = async () => "check" as const;
  const { f, people } = await go(t, WAIT, { wait: Array(11).fill(check) });
  assert.equal(people.waited.length, 12);
  for (let i = 0; i < 13; i++)
    assert.deepEqual(await f.engine().advance(), {
      kind: "waiting",
      step: "one",
    });
  const state = await f.state();
  assert.deepEqual([state.visit, state.entries], [1, {}]);
  assert.deepEqual(f.statuses, ["inProgress"]);
});

test("a step that leads to itself stops at the 21st entry", async (t) => {
  const { f, engine, result } = await go(
    t,
    "  - id: one\n    run: echo x >>$PATCHMILL_RUN_DIR/log\n    exit_codes:\n      0: { name: again, goto: one }\n",
  );
  const runs = async () =>
    (await fs.readFile(join(await f.runFolder(), "log"), "utf8")).length / 2;
  assert.ok(result.kind === "stopped");
  assert.match(result.reason, /21 times/);
  // The first visit has no entry by an exit.
  assert.equal(await runs(), 21);
  const stopped = await f.state();
  assert.deepEqual([stopped.visit, stopped.entries], [22, { one: 21 }]);
  assert.equal((await engine.advance()).kind, "stopped");
  assert.equal(await runs(), 42);
});

const ASK = `  - id: one
    ask: Go on?
    maintainer_chooses:
      yes: { label: Yes, goto: two }
      no: { label: No, end: needs-info }
  - { id: two, run: 'true' }
`;

test("visits and counts follow who changed the step", async (t) => {
  const f = await setupWorkflow(t, { yaml: flow(ASK) });
  const people = scriptedParticipant({
    ask: [choose("yes", "unattended"), choose("yes")],
  });
  const engine = f.engine(people.participant);
  await engine.start("flow");
  await engine.advance();
  let state = await f.state();
  assert.deepEqual([state.visit, state.entries], [2, { two: 1 }]);
  await engine.setStep({ visit: 2, step: "one" });
  state = await f.state();
  assert.deepEqual([state.visit, state.entries], [3, {}]);
  await engine.advance();
  state = await f.state();
  assert.deepEqual([state.visit, state.entries], [4, {}]);
});

test("needs-info keeps the step, and done starts a new run", async (t) => {
  const { f, engine, result } = await go(t, ASK, {
    ask: [choose("no"), choose("yes")],
  });
  assert.deepEqual(result, { kind: "ended", status: "needsInfo" });
  assert.equal((await f.state()).step, "one");
  // A second answer to the same visit must not end it again.
  const late = await engine.endStep({
    visit: 1,
    exit: "yes",
    by: "maintainer",
  });
  assert.ok(!late.ok);
  assert.match(late.reason, /is over/);
  assert.equal((await f.state()).history.length, 1);
  const { runId } = await f.state();
  await engine.start("flow");
  assert.equal((await f.state()).runId, runId);
  assert.deepEqual(await engine.advance(), { kind: "ended", status: "done" });
  await engine.start("flow");
  assert.notEqual((await f.state()).runId, runId);
  const old = await readRunState(join(f.workflowDir, runId));
  assert.deepEqual(old!.status, { kind: "ended", status: "done" });
});

test("another workflow cannot replace an unfinished run", async (t) => {
  const { engine } = await go(t, WAIT);
  await assert.rejects(engine.start("other"), /is not finished/);
});

test("an old visit, an unknown exit, and keep_waiting change nothing", async (t) => {
  const { f, engine } = await go(t, WAIT);
  const before = await f.state();
  for (const [visit, exit, reason] of [
    [9, "ok", /Visit 9 is over/],
    [1, "nope", /Exits: ok\./],
    [1, "open", /Exits: ok\./],
  ] as const) {
    const answer = await engine.endStep({ visit, exit, by: "maintainer" });
    assert.ok(!answer.ok);
    assert.match(answer.reason, reason);
  }
  const answer = await engine.setStep({ visit: 1, step: "nope" });
  assert.ok(!answer.ok);
  assert.match(answer.reason, /Steps: one\./);
  assert.deepEqual(await f.state(), before);
});

test("endStep stops a running script, and a late end is refused", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: flow(
      "  - id: one\n    run: touch $PATCHMILL_RUN_DIR/started; sleep 30; echo A=late\n    sets: [A]\n  - { id: two, run: 'true' }\n",
    ),
  });
  const engine = f.engine();
  await engine.start("flow");
  const folder = await f.runFolder();
  const started = Date.now();
  const advancing = engine.advance();
  await until(() =>
    fs.access(join(folder, "started")).then(
      () => true,
      () => false,
    ),
  );
  const end = { visit: 1, exit: "done", by: "maintainer" } as const;
  assert.ok((await engine.endStep(end)).ok);
  assert.ok(!(await engine.endStep(end)).ok);
  assert.deepEqual(await advancing, { kind: "ended", status: "done" });
  assert.ok(Date.now() - started < 20_000);
  const { history, values } = await f.state();
  assert.deepEqual(
    history.map((entry) => entry.by),
    ["maintainer", "script"],
  );
  assert.deepEqual(values, {});
});

const PROMPT = `  - id: one
    prompt: Work.
    agent_chooses:
      ok: { when: It works., goto: two }
  - { id: two, run: 'true' }
`;

test("the next step waits until a stopped prompt has settled", async (t) => {
  const order: string[] = [];
  const { f, people, engine } = await (async () => {
    const f = await setupWorkflow(t, { yaml: flow(PROMPT) });
    const people = scriptedParticipant({
      prompt: [
        async (step, signal): Promise<PromptEnd> => {
          assert.equal(step.ended(), false);
          await untilAborted(signal);
          assert.equal(step.ended(), true);
          await delay(50);
          order.push("settled");
          return { kind: "ended" };
        },
      ],
    });
    const engine = f.engine(people.participant, {
      report: (line) => order.push(line),
    });
    return { f, people, engine };
  })();
  await engine.start("flow");
  const advancing = engine.advance();
  await until(() => people.prompted.length === 1);
  assert.ok((await engine.setStep({ visit: 1, step: "two" })).ok);
  assert.ok(!(await engine.endStep({ visit: 1, exit: "ok", by: "agent" })).ok);
  assert.deepEqual(await advancing, { kind: "ended", status: "done" });
  assert.ok(order.indexOf("settled") < order.indexOf('Step "two"'));
  assert.equal((await f.state()).history[0]!.guard, "skipped");
});

test("an agent that ends its own step finishes its turn", async (t) => {
  const f = await setupWorkflow(t, { yaml: flow(PROMPT) });
  let aborted: boolean | undefined;
  const people = scriptedParticipant({
    prompt: [
      async (step, signal) => {
        const answer = await engine.endStep({
          visit: step.visit,
          exit: "ok",
          by: "agent",
          note: "It works now.",
        });
        assert.ok(answer.ok);
        assert.equal(step.ended(), true);
        aborted = signal.aborted;
        return { kind: "ended" };
      },
    ],
  });
  const engine = f.engine(people.participant);
  await engine.start("flow");
  assert.deepEqual(await engine.advance(), { kind: "ended", status: "done" });
  assert.equal(aborted, false);
  const [entry] = (await f.state()).history;
  assert.deepEqual([entry!.by, entry!.note], ["agent", "It works now."]);
  assert.match(people.prompted[0]!.text, /Add login/);
});

test("the guard gets the new values, and only an accepted exit stores them", async (t) => {
  const { f } = await go(
    t,
    `  - id: one
    run: echo A=new
    sets: [A]
    exit_codes:
      0: { name: ok, guard: 'test "$PATCHMILL_A" = new', goto: two }
  - id: two
    run: echo B=partial; exit 1
    sets: [B, C]
    exit_codes:
      1: { name: partly, goto: three }
  - id: three
    run: echo A=refused
    sets: [A]
    exit_codes:
      0: { name: ok, guard: 'false', end: done }
`,
  );
  const state = await f.state();
  assert.equal(state.step, "three");
  assert.deepEqual(state.values, { A: "new", B: "partial" });
});

test("a check that keeps waiting and an exit by hand store no values", async (t) => {
  const { f, engine } = await go(
    t,
    `  - id: one
    wait: echo A=1; exit 1
    sets: [A]
    exit_codes:
      0: { name: ok, end: done }
      1: { name: open, keep_waiting: true }
`,
  );
  assert.deepEqual((await f.state()).values, {});
  await engine.endStep({ visit: 1, exit: "ok", by: "maintainer" });
  assert.deepEqual((await f.state()).values, {});
});

test("a changed copy stops the run before the next script", async (t) => {
  const { f, result } = await go(
    t,
    "  - { id: one, run: 'echo x >>$PATCHMILL_WORKFLOW/workflow.yaml' }\n  - { id: two, run: touch $PATCHMILL_RUN_DIR/two }\n",
  );
  assert.ok(result.kind === "stopped");
  assert.equal(result.step, "two");
  assert.match(result.reason, /changed since the run started/);
  await assert.rejects(fs.access(join(await f.runFolder(), "two")));
});

test("a pause keeps the step, and it runs again later", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: flow(
      "  - { id: one, run: 'echo x >>$PATCHMILL_RUN_DIR/log; test -e $PATCHMILL_RUN_DIR/go || sleep 30' }\n",
    ),
  });
  const engine = f.engine();
  await engine.start("flow");
  const folder = await f.runFolder();
  const log = () => fs.readFile(join(folder, "log"), "utf8").catch(() => "");
  const stop = new AbortController();
  const advancing = engine.advance(stop.signal);
  await until(async () => (await log()) !== "");
  stop.abort();
  assert.deepEqual(await advancing, { kind: "paused", step: "one" });
  assert.deepEqual((await f.state()).status, { kind: "active" });
  await fs.writeFile(join(folder, "go"), "");
  assert.deepEqual(await f.engine().advance(), {
    kind: "ended",
    status: "done",
  });
  assert.equal(await log(), "x\nx\n");
  assert.equal((await f.state()).history[0]!.visit, 1);
});

test("a crash before the status of an ended run sets it once and runs no step", async (t) => {
  const { f } = await go(
    t,
    "  - { id: one, run: echo x >>$PATCHMILL_RUN_DIR/log }\n",
  );
  const down = {
    issue: () => Promise.reject(new Error("offline")),
  } as unknown as WorkflowState;
  // The same run again, with a status that never arrives.
  await writeRunState(f.workflowDir, {
    ...(await f.state()),
    status: { kind: "active" },
  });
  await f.engine(undefined, { workflowState: down }).advance();
  assert.equal((await f.state()).statusSent, false);
  await f.workflowState.setStatus(1, { status: "inProgress" });
  f.statuses.length = 0;
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await f.engine().advance(), {
      kind: "ended",
      status: "done",
    });
  assert.deepEqual(f.statuses, ["done"]);
  assert.equal(
    await fs.readFile(join(await f.runFolder(), "log"), "utf8"),
    "x\nx\n",
  );
});

test("a run without an issue sets no status and no PATCHMILL_ISSUE", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: flow("  - { id: one, run: 'test -z \"${PATCHMILL_ISSUE+set}\"' }\n"),
  });
  const engine = f.engine(undefined, { issue: undefined } as never);
  await engine.start("flow");
  assert.deepEqual(await engine.advance(), { kind: "ended", status: "done" });
  assert.deepEqual(f.statuses, []);
});

test("a script cannot change the guard of its own exit", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: flow(
      "  - id: one\n    run: echo 'exit 0' >$PATCHMILL_WORKFLOW/check\n    exit_codes:\n      0: { name: ok, guard: $PATCHMILL_WORKFLOW/check, end: done }\n",
    ),
    files: { check: "exit 1\n" },
  });
  const engine = f.engine();
  await engine.start("flow");
  const result = await engine.advance();
  assert.ok(result.kind === "stopped", JSON.stringify(result));
  assert.match(result.reason, /changed since the run started/);
});

test("the issue comment of a stop has no script output", async (t) => {
  const secret = "token-123";
  for (const step of [
    `run: echo ${secret} >&2; exit 7`,
    `run: echo KEY=${secret}; exit 7`,
    `run: echo A=${secret}\n    sets: [A, B]`,
    `run: 'true'\n    exit_codes:\n      0: { name: ok, guard: 'echo ${secret}; exit 1', end: done }`,
  ]) {
    const f = await setupWorkflow(t, {
      yaml: flow(`  - id: one\n    ${step}\n`),
      mode: "labels",
    });
    const engine = f.engine();
    await engine.start("flow");
    const result = await engine.advance();
    assert.ok(result.kind === "stopped");
    assert.match(result.reason, /token-123/);
    const issue = JSON.stringify(f.host.state());
    assert.match(issue, /Step \\"one\\" stopped/);
    assert.doesNotMatch(issue, /token-123/);
  }
});

test("a failed status record does not turn a stored change into a refusal", async (t) => {
  const { f } = await go(t, WAIT);
  const probe = await fs.open(join(f.dir, "probe"), "w");
  const prototype = Object.getPrototypeOf(probe) as fs.FileHandle;
  await probe.close();
  const engine = f.engine(undefined, {
    workflowState: {
      issue: (n: number) => f.workflowState.issue(n),
      setStatus: async (...args: Parameters<WorkflowState["setStatus"]>) => {
        const warnings = await f.workflowState.setStatus(...args);
        t.mock.method(prototype, "writeFile", async () => {
          throw new Error("ENOSPC: no space left on device");
        });
        return warnings;
      },
    } as unknown as WorkflowState,
  });
  const answer = await engine.endStep({
    visit: 1,
    exit: "ok",
    by: "maintainer",
  });
  t.mock.restoreAll();
  assert.deepEqual(answer, { ok: true, now: "The run ended: Done." });
  assert.ok(f.lines.some((line) => /Warning: .*ENOSPC/.test(line)));
  assert.deepEqual((await f.state()).status, { kind: "ended", status: "done" });
});

test("a prompt can start in a fixed folder", async (t) => {
  const { f, people } = await go(
    t,
    "  - { id: one, prompt: Work., cwd: $PATCHMILL_RUN_DIR }\n",
  );
  assert.equal(people.prompted[0]?.cwd, await f.runFolder());
});

test("the issue comment of a missing cwd has no stored value", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: flow(
      "  - { id: one, run: echo A=/token-123, sets: [A] }\n  - { id: two, run: 'true', cwd: $PATCHMILL_A }\n",
    ),
    mode: "labels",
  });
  const engine = f.engine();
  await engine.start("flow");
  const result = await engine.advance();
  assert.ok(result.kind === "stopped");
  assert.match(result.reason, /token-123 is not a folder/);
  const issue = JSON.stringify(f.host.state());
  assert.match(issue, /Step \\"two\\" stopped/);
  assert.doesNotMatch(issue, /token-123/);
});

test("a guard of the maintainer's exit runs after the script has stopped", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: flow(
      `  - id: one
    run: |
      cd $PATCHMILL_RUN_DIR
      echo $$ >pid; echo started >>log
      test -e allow || while :; do sleep 0.05; done
    exit_codes:
      0: { name: ok, guard: 'cd $PATCHMILL_RUN_DIR; kill -0 $(<pid) && echo alive >>log || echo stopped >>log; test -e allow', end: done }
`,
    ),
  });
  const engine = f.engine();
  await engine.start("flow");
  const folder = await f.runFolder();
  const log = async () =>
    (await fs.readFile(join(folder, "log"), "utf8").catch(() => ""))
      .trim()
      .split("\n");
  const advancing = engine.advance();
  await until(
    async () => (await log()).length === 1 && (await log())[0] !== "",
  );
  const end = { visit: 1, exit: "ok", by: "maintainer" } as const;
  const answer = await engine.endStep(end);
  assert.ok(!answer.ok);
  assert.match(answer.reason, /guard refused/);
  assert.deepEqual(await log(), ["started", "stopped"]);
  // The same visit starts again.
  await until(async () => (await log()).length === 3);
  assert.equal((await f.state()).visit, 1);
  await fs.writeFile(join(folder, "allow"), "");
  assert.ok((await engine.endStep(end)).ok);
  assert.deepEqual(await advancing, { kind: "ended", status: "done" });
  assert.deepEqual((await log()).slice(2), ["started", "stopped"]);
});

test("a new run that cannot be stored leaves the old run in place", async (t) => {
  const { f, engine } = await go(t, "  - { id: one, run: 'true' }\n");
  const old = await f.state();
  const probe = await fs.open(join(f.dir, "probe"), "w");
  const prototype = Object.getPrototypeOf(probe) as fs.FileHandle;
  await probe.close();
  const write = prototype.writeFile;
  t.mock.method(
    prototype,
    "writeFile",
    async function (this: fs.FileHandle, data: string) {
      if (!data.includes(old.runId)) throw new Error("ENOSPC: disk full");
      return write.call(this, data);
    },
  );
  await assert.rejects(engine.start("flow"), /ENOSPC/);
  t.mock.restoreAll();
  assert.deepEqual(await f.state(), old);
  assert.ok((await engine.setStep({ visit: 1, step: "one" })).ok);
  assert.deepEqual(await engine.advance(), { kind: "ended", status: "done" });
  await engine.start("flow");
  const archived = await readRunState(join(f.workflowDir, old.runId));
  assert.equal(archived!.history.length, 3);
});

test("a guard after a move waits until the work of the old step has stopped", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: flow(
      `  - { id: one, prompt: Do one. }
  - id: two
    prompt: Do two.
    agent_chooses:
      ready: { when: Ready., guard: touch $PATCHMILL_RUN_DIR/guarded, end: done }
`,
    ),
  });
  for (const settles of [true, false]) {
    const sent = Promise.withResolvers<void>();
    const over = Promise.withResolvers<void>();
    const { participant } = scriptedParticipant({
      prompt: [
        async () => {
          sent.resolve();
          await over.promise;
          return settles ? { kind: "left" } : { kind: "unsettled" };
        },
      ],
    });
    const engine = f.engine(participant);
    await engine.start("flow");
    const advancing = engine.advance();
    await sent.promise;
    assert.ok((await engine.setStep({ visit: 1, step: "two" })).ok);
    const answer = engine.endStep({
      visit: 2,
      exit: "ready",
      by: "maintainer",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const guarded = join(await f.runFolder(), "guarded");
    await assert.rejects(fs.access(guarded));
    over.resolve();
    assert.equal((await answer).ok, settles);
    if (settles) {
      await fs.access(guarded);
      assert.deepEqual(await advancing, { kind: "ended", status: "done" });
    } else {
      await assert.rejects(fs.access(guarded));
      assert.deepEqual(await advancing, { kind: "paused", step: "two" });
    }
  }
});
