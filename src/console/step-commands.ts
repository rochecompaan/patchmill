import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerStepDoneTool } from "../pi/step-done-extension.ts";
import type { StepAnswer } from "../workflow/engine.ts";
import type { ConsoleWorkflow } from "./workflow-participant.ts";

const NO_STEP: StepAnswer = {
  ok: false,
  reason: "No workflow step is active.",
};

/** How the agent and the maintainer end a workflow step in this session. */
export function registerStepCommands(
  pi: ExtensionAPI,
  workflow: () => ConsoleWorkflow | undefined,
): void {
  registerStepDoneTool(
    pi,
    async (exit, summary) =>
      (await workflow()?.agentDone(exit, summary)) ?? NO_STEP,
    // The participant turns it on during a prompt step.
    { defaultActive: false },
  );
  pi.registerCommand("patchmill-step", {
    description:
      "End the current workflow step: /patchmill-step <exit> [note]. The issue can show the note.",
    async handler(args, ctx) {
      const [, exit, note] = /^(\S+)\s*([\s\S]*)$/.exec(args.trim()) ?? [];
      if (!exit) {
        ctx.ui.notify("Use /patchmill-step <exit> [note].", "warning");
        return;
      }
      const answer =
        (await workflow()?.maintainerDone(exit, note || undefined)) ?? NO_STEP;
      if (answer.ok) ctx.ui.notify(answer.now, "info");
      else ctx.ui.notify(answer.reason, "error");
    },
  });
}
