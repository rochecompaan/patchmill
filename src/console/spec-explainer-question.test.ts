import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { fakeExtensionApi } from "../../test-support/fake-extension-api.ts";
import type { PhaseLaunch } from "../kernel/launch.ts";
import { ConsoleController } from "./controller.ts";
import {
  registerConsoleTools,
  SPEC_EXPLAINER_MESSAGE,
  SPEC_EXPLAINER_NO,
  SPEC_EXPLAINER_NOT_PLANNING,
  SPEC_EXPLAINER_YES,
} from "./tools.ts";

const launch: PhaseLaunch = {
  phase: "planning",
  envelope: "plan",
  promptPath: "p",
  worktree: "/nonexistent",
  skillPath: "s",
  sessionDir: "/nonexistent",
  logPath: "l",
  aggregateLogPath: "a",
  planningReview: {
    issue: { number: 6, title: "Persist polls locally" },
    stage: "spec",
    branch: "agent/issue-6--spec",
    specsDir: "docs/specs",
    plansDir: "docs/plans",
  },
};

function setup() {
  const pi = fakeExtensionApi();
  const controller = new ConsoleController({
    pi,
    startRun: async () => ({ status: "no-work" }),
    workers: {} as never,
  });
  registerConsoleTools(pi, () => controller);
  const asked: { title: string; message: string; opts: unknown }[] = [];
  const ask = async (answer: boolean) => {
    const ctx = {
      ui: {
        select: async () => {
          throw new Error("Unexpected select: the question is a confirm");
        },
        confirm: async (title: string, message: string, opts: unknown) => {
          asked.push({ title, message, opts });
          return answer;
        },
      },
    } as unknown as ExtensionToolContext;
    const result = await pi.tools
      .get("patchmill_ask_spec_explainer")!
      .execute("id", {}, undefined, undefined, ctx);
    return (result.content[0] as { text: string }).text;
  };
  return { controller, ask, asked };
}

// Yes makes the page; No, Esc, and a closed dialog all make none.
test("the question asks once per call and maps the answer", async () => {
  const { controller, ask, asked } = setup();
  void controller.runPlanning(launch);
  assert.equal(await ask(true), SPEC_EXPLAINER_YES);
  assert.equal(await ask(false), SPEC_EXPLAINER_NO);
  assert.deepEqual(asked, [
    {
      title: "Make a spec explainer for issue #6?",
      message: SPEC_EXPLAINER_MESSAGE,
      opts: { blockedKind: "question" },
    },
    {
      title: "Make a spec explainer for issue #6?",
      message: SPEC_EXPLAINER_MESSAGE,
      opts: { blockedKind: "question" },
    },
  ]);
  assert.equal(
    SPEC_EXPLAINER_YES,
    "The maintainer wants a spec explainer. Make it as the planning skill's Spec explainer section says.",
  );
  assert.equal(
    SPEC_EXPLAINER_NO,
    "The maintainer does not want a spec explainer. Do not make one, and say so in the summary.",
  );
});

test("without a Planning launch the question shows no dialog", async () => {
  const { ask, asked } = setup();
  assert.equal(await ask(true), SPEC_EXPLAINER_NOT_PLANNING);
  assert.deepEqual(asked, []);
});
