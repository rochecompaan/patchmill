import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  DRAFT_PLANNING_PR,
  PLANNING_PR,
  renderPlanningDialog,
} from "./planning-dialog.ts";
import { Type } from "typebox";
import type { ConsoleController } from "./controller.ts";

export const RUN_RETRO = "Run retro";
export const SKIP_RETRO = "Skip";
export const SYSTEM_DESIGN_PAGE_MESSAGE =
  "One HTML page beside the spec, with tabs for the system design, domain model, business rules, files and decisions. It helps a developer to read the spec, the plan and the code. A small change seldom needs one.";
export const SYSTEM_DESIGN_PAGE_YES =
  "The maintainer wants a system design page. Make it as the planning skill's System design page section says.";
export const SYSTEM_DESIGN_PAGE_NO =
  "The maintainer does not want a system design page. Do not make one, and do not read its skill.";
export const SYSTEM_DESIGN_PAGE_NOT_PLANNING =
  "Patchmill is not running Planning. Do not make a system design page.";

/** The result of a console tool that answers with text. */
export const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
  details: {},
});

export function registerConsoleTools(
  pi: ExtensionAPI,
  controller: () => ConsoleController,
) {
  pi.registerTool({
    name: "patchmill_submit_planning_result",
    label: "Submit planning result",
    description:
      "Submit the planning outcome for maintainer review. Supply 2–5 single-line highlights (at most 72 characters each) of the document’s main decisions, with no file paths, branch, commit or check results. Keep the full result in summary (not displayed in the dialog).",
    parameters: Type.Object({
      status: Type.Union([
        Type.Literal("done"),
        Type.Literal("needs-input"),
        Type.Literal("failed"),
      ]),
      summary: Type.String(),
      highlights: Type.Array(Type.String({ maxLength: 72 }), {
        minItems: 2,
        maxItems: 5,
      }),
    }),
    async execute(_id, params, _signal, _update, ctx) {
      const current = controller();
      const gate = current.planningGate();
      const facts = await current.planningDialogFacts();
      if (!facts)
        return text("Patchmill is not waiting for a planning result.");
      const dimension = (value: number | undefined, fallback: number) =>
        typeof value === "number" && Number.isFinite(value) && value > 0
          ? value
          : fallback;
      // The web app scrolls, and finds the system design page in the question.
      const viewport = current.terminalOnly
        ? {
            columns: dimension(process.stdout.columns, 80),
            rows: dimension(process.stdout.rows, 24),
          }
        : { columns: 80, rows: Infinity };
      const dialog = renderPlanningDialog(
        facts,
        gate,
        params.highlights,
        viewport,
      );
      if (dialog.notification) ctx.ui.notify(dialog.notification, "info");
      const choice = await current.withDialogWait("Approve planning", () =>
        ctx.ui.select(dialog.title, dialog.options),
      );
      if (
        !choice ||
        choice === "Request changes" ||
        !dialog.options.includes(choice)
      )
        return text("Not submitted. Ask the maintainer what to change.");
      // An ungated review is a chat approval too: Patchmill then pushes.
      const approval = !gate?.required
        ? "no-pr"
        : choice === PLANNING_PR
          ? "pr"
          : choice === DRAFT_PLANNING_PR
            ? "pr-draft"
            : "no-pr";
      return text(await current.submitPlanning(params, approval));
    },
  });
  pi.registerTool({
    name: "patchmill_continue_issue_run",
    label: "Continue Issue run",
    description: "Recheck a waiting merge and continue the Issue run.",
    promptGuidelines: [
      "In a review wait, the maintainer reviews and merges the pull request. Patchmill does not detect the merge by itself. Call `patchmill_continue_issue_run` when the maintainer says that the pull request is merged or asks you to check again.",
      "When the maintainer asks for pull request changes during a review wait, make them yourself. Never tell the maintainer to edit the code. Get the worktree, branch and pull request from `patchmill_run_status` (`snapshot.facts`). Work only in that worktree.",
      "For those changes, follow the rules of the patchmill-implementation skill for a revision of a ready pull request. Run the repository checks, commit, and push to the issue branch. Never force-push. Keep the pull request's current state, ready or draft, and keep its closing reference. Never merge the pull request.",
      "A draft pull request stays a draft until the maintainer asks you to mark it ready. Then run `gh pr ready <number>` on GitHub, or remove the `WIP:` title prefix with `tea pulls edit <number> --title <title>` on Forgejo. Never mark a draft ready on your own.",
      "After you push, tell the maintainer what changed. Then tell them to merge the pull request and tell you to continue.",
      "After the run ends, use `ended` from `patchmill_run_status` to say what to do next. Do not call `patchmill_continue_issue_run` for a run that has ended.",
      "When an end-of-run message says that you explain the problem, do it at once. Read the summary and the messages before it. Say in plain words what went wrong and how you can resolve it, and offer to do it. Do not only tell the maintainer to read the summary.",
      "Resolve a problem after the run only when the maintainer agrees. Work only in the issue worktree. Never discard uncommitted changes, and never remove a worktree or branch that Patchmill kept, unless the maintainer has seen exactly what would be lost. Never merge, force-push, or push the base branch. Never change issue labels: the kernel owns the run state.",
      "After the fix, tell the maintainer the next step. For a run whose `patchmill_run_status` has `ended` with a stop or a failure: quit, and run `patchmill run-once --interactive --issue <N>`. For a cleanup that did not finish: Patchmill tries cleanup again at its next run start.",
    ],
    parameters: Type.Object({}),
    async execute() {
      return text(await controller().continueRun());
    },
  });
  pi.registerTool({
    name: "patchmill_run_status",
    label: "Issue run status",
    description:
      "Show the current or ended Issue run, worker, wait and estimated cost.",
    promptGuidelines: [
      "When you answer a Patchmill worker's supervisor request with `subagent_reply`, never tell the worker to yield, to end its turn, or to end without its JSON result. A worker runs as a subagent: its run ends with its turn, and nothing wakes it later.",
      "Tell the worker to wait for its own subagent runs in the same turn with `subagent_wait({ id })`, and then to finish with its JSON result.",
    ],
    parameters: Type.Object({}),
    async execute() {
      return text(JSON.stringify(controller().status(), null, 2));
    },
  });
  pi.registerTool({
    name: "patchmill_offer_retro",
    label: "Offer a Retro",
    description:
      "Ask the maintainer whether to run a Retro on the ended Issue run. Returns the Retro instructions when they accept.",
    promptGuidelines: [
      "When an end-of-run message offers a Retro, call `patchmill_offer_retro` after any explanation. Follow the returned instructions with the patchmill-retro skill.",
    ],
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, ctx) {
      const current = controller();
      if (!current.retroOffer())
        return text("No Issue run end offers a Retro.");
      const choice = await ctx.ui.select("Run a retro on this Issue run?", [
        RUN_RETRO,
        SKIP_RETRO,
      ]);
      if (choice === RUN_RETRO) return text(await current.startRetro());
      if (choice === SKIP_RETRO) return text(await current.skipRetro());
      return text("No choice was made. No Retro was started.");
    },
  });
  pi.registerTool({
    name: "patchmill_ask_system_design_page",
    label: "Ask about a system design page",
    description:
      "Ask the maintainer whether Planning makes a system design page for the spec. Call it only when the envelope's System design page fact says to ask.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, ctx) {
      const current = controller();
      const issue = current.planningIssue();
      if (issue === undefined) return text(SYSTEM_DESIGN_PAGE_NOT_PLANNING);
      // No, Esc, and a closed dialog all return false.
      const yes = await current.withDialogWait("System design page?", () =>
        ctx.ui.confirm(
          `Make a system design page for issue #${issue}?`,
          SYSTEM_DESIGN_PAGE_MESSAGE,
          { blockedKind: "question" },
        ),
      );
      return text(yes ? SYSTEM_DESIGN_PAGE_YES : SYSTEM_DESIGN_PAGE_NO);
    },
  });
  pi.registerTool({
    name: "patchmill_finish_retro",
    label: "Finish the Retro",
    description:
      "Mark the running Retro as done, after the findings file is written and any issue URLs are confirmed.",
    parameters: Type.Object({ summary: Type.String() }),
    async execute(_id, { summary }) {
      return text(await controller().finishRetro(summary));
    },
  });
  pi.registerTool({
    name: "patchmill_confirm_block_guidance",
    label: "Confirm block guidance",
    description:
      "Send the maintainer's agreed answer to the blocked implementation worker. The worker resumes in the same Issue run.",
    promptGuidelines: [
      "When a Patchmill message says that the implementation worker is blocked, or `patchmill_run_status` shows `waiting.kind` `guidance`, the Issue run is still open. It waits for the maintainer's answer. The latest `patchmill_run_status` wins over an older message: without `waiting.kind` `guidance`, the wait is over.",
      "Discuss the worker's question with the maintainer. Then send the agreed answer with `patchmill_confirm_block_guidance`. The worker resumes in the same run and the same session.",
      "During a Guidance wait, never tell the maintainer to quit, to restart, or to run `patchmill run-once`. The run has not ended.",
    ],
    parameters: Type.Object({ guidance: Type.String() }),
    async execute(_id, { guidance }, _signal, _update, ctx) {
      const current = controller();
      const ok = await current.withDialogWait("Confirm guidance", () =>
        ctx.ui.confirm("Send guidance to the worker?", guidance),
      );
      if (!ok) return text("Not submitted.");
      return text(await current.confirmGuidance(guidance));
    },
  });
}
