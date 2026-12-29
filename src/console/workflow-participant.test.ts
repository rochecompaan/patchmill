import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fakeExtensionApi } from "../../test-support/fake-extension-api.ts";
import {
  setupWorkflow,
  untilAborted,
} from "../../test-support/workflow-fixture.ts";
import { QUESTION_CLOSED_STATUS } from "../kernel/pi-rpc-protocol.ts";
import type { Advance, WorkflowEngine } from "../workflow/engine.ts";
import type { ConsoleController } from "./controller.ts";
import { createPatchmillExtension } from "./extension.ts";
import { consoleWorkflow, followParentTurn } from "./workflow-participant.ts";

const TOOL = "patchmill_step_done";
const PROMPTS = `name: flow
description: Two prompt steps with the same exit.
steps:
  - id: one
    prompt: Do one.
    agent_chooses:
      ready: { when: It is ready., goto: two }
  - id: two
    prompt: Do two.
    agent_chooses:
      ready:
        when: It is ready.
        guard: test -e $PATCHMILL_RUN_DIR/ok || { echo "No ok file" >&2; exit 1; }
        end: done
`;
const ASK = `name: flow
description: Two questions.
steps:
  - id: first
    ask: Is it good?
    maintainer_chooses:
      yes:
        label: "Yes, go on"
        guard: test -e $PATCHMILL_RUN_DIR/ok || { echo "No ok file" >&2; exit 1; }
        goto: second
      no: { label: "No, stop", end: unsuitable }
  - id: second
    ask: Is it still good?
    maintainer_chooses:
      yes: { label: "Yes", end: done }
      no: { label: "No", end: unsuitable }
`;
const WAIT = `name: flow
description: Wait for a file.
steps:
  - id: check
    wait: test -e $PATCHMILL_RUN_DIR/ready || { echo "Not merged yet"; exit 1; }
    exit_codes:
      0: { name: merged, end: done }
      1: { name: open, keep_waiting: true }
`;

async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`no ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** One Issue run whose kernel is a workflow engine in the parent session. */
async function setup(t: TestContext, yaml: string) {
  const f = await setupWorkflow(t, { yaml });
  const api = fakeExtensionApi();
  let engine!: WorkflowEngine;
  const end = Promise.withResolvers<Advance>();
  end.promise.catch(() => {});
  await createPatchmillExtension({
    firstIssue: 1,
    startRun: async (_issue, human) => {
      const { workflow } = human as ConsoleController;
      engine = f.engine(workflow!.participant, { interactive: true });
      await engine.start("flow");
      await workflow!.advance(engine).then(end.resolve, end.reject);
      return { status: "no-work" };
    },
  })(api);
  t.after(() => api.fire("session_shutdown"));
  const open = async () => {
    await api.fire("session_start");
  };
  return {
    f,
    api,
    open,
    end: end.promise,
    engine: () => engine,
    prompt: (n: number) =>
      until(() => api.userMessages.length === n, `prompt ${n}`),
    done: (summary = "Fine.") => api.callTool(TOOL, { exit: "ready", summary }),
    allow: async () => fs.writeFile(join(await f.runFolder(), "ok"), ""),
    toolIsActive: () => api.getActiveTools().includes(TOOL),
    closed: () =>
      api.statusCalls
        .filter(([key]) => key === QUESTION_CLOSED_STATUS)
        .map(([, text]) => text),
  };
}

test("prompt steps run in the parent session, one turn after the other", async (t) => {
  const s = await setup(t, PROMPTS);
  await s.open();
  await s.prompt(1);
  assert.match(String(s.api.userMessages[0]!.text), /Do one\./);
  assert.match(
    String(s.api.userMessages[0]!.text),
    /Confirm the exit with the maintainer/,
  );
  assert.deepEqual(s.api.userMessages[0]!.options, { deliverAs: "followUp" });
  assert.equal(s.toolIsActive(), true);
  await s.api.fire("agent_start");
  assert.match(await s.done("One."), /now at step "two"/);

  // The old turn still runs: it cannot end the next step.
  assert.match(await s.done("Late."), /No workflow prompt step runs now/);
  await until(() => !s.toolIsActive(), "inactive tool");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.api.userMessages.length, 1);
  await s.api.fire("agent_settled");
  await s.prompt(2);
  assert.match(String(s.api.userMessages[1]!.text), /Do two\./);
  assert.match(String(s.api.userMessages[1]!.text), /One\./);
  assert.equal(s.toolIsActive(), true);

  await s.api.fire("agent_start");
  assert.match(await s.done(), /No ok file/);
  assert.equal(s.toolIsActive(), true);
  await s.allow();
  assert.match(await s.done(), /The run ended: Done/);
  await s.api.fire("agent_settled");
  assert.deepEqual(await s.end, { kind: "ended", status: "done" });
  assert.equal(s.toolIsActive(), false);
  assert.equal(s.api.aborts, 0);
});

test("moving a prompt step stops its turn before the next step starts", async (t) => {
  const s = await setup(t, PROMPTS);
  s.api.onAbort = () => {};
  await s.open();
  await s.prompt(1);
  await s.api.fire("agent_start");
  const answer = await s.engine().setStep({ visit: 1, step: "two" });
  assert.equal(answer.ok, true);
  await until(() => s.api.aborts === 1, "abort");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.api.userMessages.length, 1);
  await s.api.fire("agent_settled", { aborted: true });
  await s.prompt(2);
  assert.match(String(s.api.userMessages[1]!.text), /Do two\./);
});

test("a shutdown leaves the run on its step", async (t) => {
  for (const yaml of [PROMPTS, ASK, WAIT]) {
    const s = await setup(t, yaml);
    s.api.onSelect = async (_title, _options, signal) => {
      await untilAborted(signal!);
      return undefined;
    };
    await s.open();
    await until(
      () =>
        s.api.userMessages.length > 0 ||
        s.api.selections.length > 0 ||
        s.api.messages.length > 0,
      "open step",
    );
    await s.api.fire("session_shutdown");
    const end = await s.end;
    assert.match(end.kind, /paused|waiting/);
    const state = await s.f.state();
    assert.equal(state.visit, 1);
    assert.equal(state.status.kind, "active");
  }
});

test("an ask step shows its labels, and asks again after a refused guard or a closed dialog", async (t) => {
  const s = await setup(t, ASK);
  const answers: (string | undefined)[] = [
    undefined,
    "Yes, go on",
    "Yes, go on",
    "Yes",
  ];
  s.api.onSelect = async (title) => {
    if (title.includes("No ok file")) await s.allow();
    return answers.shift();
  };
  await s.open();
  await until(() => s.api.messages.length === 1, "wait");
  assert.match(
    s.api.messages[0]!.message.content,
    /question of workflow step "first" is still open/,
  );
  assert.match(
    await s.api.callTool("patchmill_continue_issue_run", {}),
    /The workflow step continues/,
  );
  assert.deepEqual(await s.end, { kind: "ended", status: "done" });
  assert.deepEqual(s.api.selections[0], {
    title: "Is it good?",
    options: ["Yes, go on", "No, stop"],
  });
  assert.deepEqual(
    s.api.selections.map(({ title }) => title.includes("No ok file")),
    [false, false, true, false],
  );
  assert.deepEqual(s.closed(), []);
});

test("an ask step that ends another way closes its question once", async (t) => {
  for (const how of ["set", "command"]) {
    const s = await setup(t, ASK);
    const statusesAtSelect: number[] = [];
    s.api.onSelect = async (title, _options, signal) => {
      statusesAtSelect.push(s.closed().length);
      if (title !== "Is it good?") return "Yes";
      await untilAborted(signal!);
      return undefined;
    };
    await s.open();
    await until(() => statusesAtSelect.length === 1, "question");
    if (how === "set") await s.engine().setStep({ visit: 1, step: "second" });
    else {
      await s.allow();
      await s.api.runCommand("patchmill-step", "yes Seen it.");
    }
    assert.deepEqual(await s.end, { kind: "ended", status: "done" });
    assert.deepEqual(s.closed(), ["Is it good?", undefined]);
    assert.deepEqual(statusesAtSelect, [0, 2]);
    assert.ok(
      s.api.messages.some(({ message }) =>
        /question of step "first" is closed.* step "second"/.test(
          message.content,
        ),
      ),
    );
  }
});

test("/patchmill-step ends a prompt step, and shows a refused guard", async (t) => {
  const s = await setup(t, PROMPTS);
  await s.open();
  await s.prompt(1);
  await s.api.fire("agent_start");
  await s.api.runCommand("patchmill-step", "ready The agent is done.");
  assert.match(s.api.notifications.at(-1)!, /now at step "two"/);
  await s.prompt(2);
  assert.equal(s.api.aborts, 1);
  await s.api.fire("agent_start");
  await s.api.runCommand("patchmill-step", "ready");
  assert.match(s.api.notifications.at(-1)!, /No ok file/);
  // The guard ran after the turn stopped, so the step starts again.
  await s.prompt(3);
  assert.equal(s.api.aborts, 2);
  await s.api.fire("agent_start");
  await s.api.runCommand("patchmill-step", "");
  assert.match(s.api.notifications.at(-1)!, /^Use \/patchmill-step/);
  await s.allow();
  await s.api.runCommand("patchmill-step", "ready");
  assert.deepEqual(await s.end, { kind: "ended", status: "done" });
  assert.deepEqual(
    (await s.f.state()).history.map(({ step, by, note }) => [step, by, note]),
    [
      ["one", "maintainer", "The agent is done."],
      ["two", "maintainer", undefined],
    ],
  );
});

test("a wait step checks again on request, and /patchmill-step ends it", async (t) => {
  const s = await setup(t, WAIT);
  await s.open();
  await until(() => s.api.messages.length === 1, "wait");
  assert.match(s.api.messages[0]!.message.content, /Not merged yet/);
  assert.match(
    await s.api.callTool("patchmill_run_status", {}),
    /"kind": "step"/,
  );
  await s.api.callTool("patchmill_continue_issue_run", {});
  await until(() => s.api.messages.length === 2, "second wait");
  await s.api.runCommand("patchmill-step", "merged");
  assert.deepEqual(await s.end, { kind: "ended", status: "done" });
  assert.equal((await s.f.state()).history[0]!.by, "maintainer");
});

test("/patchmill-step says when no step is active", async () => {
  const api = fakeExtensionApi();
  await createPatchmillExtension({
    startRun: async () => ({ status: "no-work" }),
  })(api);
  await api.runCommand("patchmill-step", "ready");
  await api.fire("session_start");
  await api.runCommand("patchmill-step", "ready");
  assert.deepEqual(api.notifications, [
    "No workflow step is active.",
    "No workflow step is active.",
  ]);
  assert.ok(!api.getActiveTools().includes(TOOL));
  await api.fire("session_shutdown");
});

test("an abort waits for the turn of a prompt that is just sent", async () => {
  let stops = 0;
  const turn = followParentTurn(() => stops++);
  turn.sending();
  turn.abort();
  let settled = false;
  const over = turn.settled().then(() => {
    settled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([stops, settled], [0, false]);
  turn.started();
  assert.equal(stops, 1);
  turn.ended();
  await over;

  assert.equal(await turn.settled(), true);
});

test("a prompt that Pi does not start in time pauses the run", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: `name: flow
description: A prompt and a script.
steps:
  - { id: one, prompt: Do one. }
  - { id: two, run: touch $PATCHMILL_RUN_DIR/two }
`,
  });
  let stops = 0;
  const turn = followParentTurn(() => stops++, 300);
  let sent = 0;
  const notes: string[] = [];
  const workflow = consoleWorkflow({
    pi: {
      sendUserMessage: () => void sent++,
      getActiveTools: () => [],
      setActiveTools: () => {},
    },
    turn,
    select: async () => undefined,
    awaitContinue: async () => "quit",
    setStatus: () => {},
    notify: (line) => notes.push(line),
    closing: new AbortController().signal,
  });
  const engine = f.engine(workflow.participant);
  await engine.start("flow");
  const alive = setTimeout(() => {}, 30_000);
  t.after(() => clearTimeout(alive));
  const first = workflow.advance(engine);
  await until(() => sent === 1, "prompt");
  await engine.setStep({ visit: 1, step: "two" });
  await until(() => notes.length === 1, "note");
  assert.match(notes[0]!, /Restart the console/);
  // The caller keeps the Issue lock until the late turn is over.
  let returned = false;
  void first.then(() => (returned = true));
  const stillHeld = async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(returned, false);
  };
  await stillHeld();
  const answer = await workflow.maintainerDone("done");
  assert.ok(!answer.ok);
  assert.match(answer.reason, /Restart the console/);
  turn.started();
  assert.equal(stops, 1);
  await stillHeld();
  const two = join(await f.runFolder(), "two");
  await assert.rejects(fs.access(two));

  // The late turn stops, and then the run can go on.
  turn.ended();
  assert.deepEqual(await first, { kind: "paused", step: "two" });
  assert.deepEqual(await workflow.advance(engine), {
    kind: "ended",
    status: "done",
  });
  await fs.access(two);
});

test("/patchmill-step changes nothing after the run stopped", async (t) => {
  const s = await setup(
    t,
    `name: flow
description: A broken script.
steps:
  - { id: one, run: exit 7 }
`,
  );
  await s.open();
  assert.equal((await s.end).kind, "stopped");
  await s.api.runCommand("patchmill-step", "done");
  assert.match(s.api.notifications.at(-1)!, /No workflow step is active/);
  assert.deepEqual((await s.f.state()).history, []);
});

test("no guard approves a prompt that can still start", async (t) => {
  const f = await setupWorkflow(t, {
    yaml: `name: flow
description: A prompt with a guard.
steps:
  - id: one
    prompt: Do one.
    agent_chooses:
      ready: { when: It is ready., guard: "true", end: done }
`,
  });
  const closing = new AbortController();
  let sent = 0;
  const workflow = consoleWorkflow({
    pi: {
      sendUserMessage: () => void sent++,
      getActiveTools: () => [],
      setActiveTools: () => {},
    },
    turn: followParentTurn(() => {}, 300),
    select: async () => undefined,
    awaitContinue: async () => "quit",
    setStatus: () => {},
    notify: () => {},
    closing: closing.signal,
  });
  const engine = f.engine(workflow.participant);
  await engine.start("flow");
  const alive = setTimeout(() => {}, 30_000);
  t.after(() => clearTimeout(alive));
  const advancing = workflow.advance(engine);
  await until(() => sent === 1, "prompt");
  const answer = await workflow.maintainerDone("ready");
  assert.ok(!answer.ok);
  assert.match(answer.reason, /can still start/);
  closing.abort();
  assert.deepEqual(await advancing, { kind: "paused", step: "one" });
  assert.deepEqual((await f.state()).history, []);
});
