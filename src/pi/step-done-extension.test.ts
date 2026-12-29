import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fakeExtensionApi } from "../../test-support/fake-extension-api.ts";
import {
  scriptedParticipant,
  setupWorkflow,
} from "../../test-support/workflow-fixture.ts";
import type { PromptVisit } from "../workflow/participant.ts";
import stepDoneExtension, { stepDoneEnv } from "./step-done-extension.ts";

const YAML = `name: flow
description: Two steps with the same exit.
steps:
  - id: one
    prompt: Do one.
    agent_chooses:
      ready:
        when: It is ready.
        guard: test -e $PATCHMILL_RUN_DIR/ok || { echo "No ok file" >&2; exit 1; }
        goto: two
  - id: two
    prompt: Do two.
    agent_chooses:
      ready: { when: It is ready., end: done }
`;

/** Loads the extension as the session of one visit does. */
function load(step: PromptVisit) {
  const env = stepDoneEnv(step);
  const before = Object.keys(env).map(
    (name) => [name, process.env[name]] as const,
  );
  Object.assign(process.env, env);
  const api = fakeExtensionApi();
  try {
    stepDoneExtension(api);
  } finally {
    for (const [name, value] of before)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
  return (summary: string) =>
    api.callTool("patchmill_step_done", { exit: "ready", summary });
}

test("the tool ends its own visit, and gets the output of a refused guard", async (t) => {
  const f = await setupWorkflow(t, { yaml: YAML });
  let old: ReturnType<typeof load> | undefined;
  const { participant } = scriptedParticipant({
    prompt: [
      async (step) => {
        old = load(step);
        const refused = await old("First try.");
        assert.match(refused, /The step is not over/);
        assert.match(refused, /No ok file/);
        await fs.writeFile(join(await f.runFolder(), "ok"), "");
        assert.match(await old("Second try."), /now at step "two"/);
        return { kind: "ended" };
      },
      async (step) => {
        assert.match(await old!("Late."), /Visit 1 is over/);
        assert.match(await load(step)("Fine."), /The run ended: Done/);
        return { kind: "ended" };
      },
    ],
  });
  const engine = f.engine(participant);
  await engine.start("flow");
  assert.deepEqual(await engine.advance(), { kind: "ended", status: "done" });
  assert.deepEqual(
    (await f.state()).history.map(({ step, note, by }) => [step, note, by]),
    [
      ["one", "Second try.", "agent"],
      ["two", "Fine.", "agent"],
    ],
  );
});

test("the extension needs a visit", () => {
  assert.throws(() => stepDoneExtension(fakeExtensionApi()), /must name/);
});
