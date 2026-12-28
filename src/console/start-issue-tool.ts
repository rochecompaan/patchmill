import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** Lets the Console agent start an Issue run, as `/patchmill-issue N` does. */
export function registerStartIssueTool(
  pi: ExtensionAPI,
  startRefusal: () => string | undefined,
): void {
  let requested: number | undefined;
  const text = (value: string) => ({
    content: [{ type: "text" as const, text: value }],
    details: {},
  });
  pi.registerTool({
    name: "patchmill_start_issue_run",
    label: "Start an Issue run",
    description:
      "Start the Issue run of an issue. The console switches to that issue's session when your turn ends, as /patchmill-issue N does.",
    promptGuidelines: [
      "Call `patchmill_start_issue_run` only after the maintainer agrees in this chat to start that specific issue. Never call it only because an issue exists or is ready.",
      "When `patchmill_start_issue_run` refuses, tell the maintainer the reason.",
    ],
    parameters: Type.Object({
      issue: Type.Number({ description: "The issue number." }),
    }),
    async execute(_id, { issue }) {
      if (!Number.isSafeInteger(issue) || issue <= 0)
        return text("The issue number must be a positive integer.");
      const refusal = startRefusal();
      if (refusal) return text(refusal);
      requested = issue;
      return {
        ...text(
          `Issue run #${issue} starts when this turn ends. The console then switches to the session of issue #${issue}. If the maintainer interrupts this turn, the run does not start.`,
        ),
        terminate: true,
      };
    },
  });
  // A session switch waits for the turn to end, so a tool cannot switch during
  // its own turn. Pi runs this command after the agent settles.
  pi.on("agent_settled", (event) => {
    const issue = requested;
    requested = undefined;
    if (issue === undefined || event.aborted) return;
    pi.sendUserMessage(`/patchmill-issue ${issue}`, {
      expandPromptTemplates: true,
    });
  });
}
