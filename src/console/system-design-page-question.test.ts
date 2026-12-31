import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { fakeExtensionApi } from "../../test-support/fake-extension-api.ts";
import type { PhaseLaunch } from "../kernel/launch.ts";
import { ConsoleController } from "./controller.ts";
import {
  registerConsoleTools,
  SYSTEM_DESIGN_PAGE_MESSAGE,
  SYSTEM_DESIGN_PAGE_NO,
  SYSTEM_DESIGN_PAGE_NOT_PLANNING,
  SYSTEM_DESIGN_PAGE_YES,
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
      .get("patchmill_ask_system_design_page")!
      .execute("id", {}, undefined, undefined, ctx);
    return (result.content[0] as { text: string }).text;
  };
  return { controller, ask, asked };
}

// Yes makes the page; No, Esc, and a closed dialog all make none.
test("the question maps Yes and No", async () => {
  const { controller, ask, asked } = setup();
  void controller.runPlanning(launch);
  const yes = await ask(true);
  const no = await ask(false);
  assert.equal(yes, SYSTEM_DESIGN_PAGE_YES);
  assert.equal(no, SYSTEM_DESIGN_PAGE_NO);
  // A swap of the two texts must fail.
  assert.match(yes, /wants a system design page/);
  assert.match(no, /does not want a system design page/);
  const dialog = {
    title: "Make a system design page for issue #6?",
    message: SYSTEM_DESIGN_PAGE_MESSAGE,
    opts: { blockedKind: "question" },
  };
  assert.deepEqual(asked, [dialog, dialog]);
});

test("without a Planning launch the question shows no dialog", async () => {
  const { ask, asked } = setup();
  assert.equal(await ask(true), SYSTEM_DESIGN_PAGE_NOT_PLANNING);
  assert.deepEqual(asked, []);
});
