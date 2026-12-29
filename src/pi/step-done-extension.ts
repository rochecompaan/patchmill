import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { StepAnswer } from "../workflow/engine.ts";
import { STEP_DONE_TOOL } from "../workflow/prompt-text.ts";
import { sendRequest } from "../workflow/requests.ts";

/**
 * The Pi extension that ends the prompt step of an unattended session. It has
 * the extension of this module: `.ts` from source, `.js` from `dist`.
 */
export const STEP_DONE_EXTENSION_PATH = fileURLToPath(
  new URL(
    `./step-done-extension${extname(fileURLToPath(import.meta.url))}`,
    import.meta.url,
  ),
);

const REQUESTS_ENV = "PATCHMILL_STEP_REQUESTS";
const RUN_ENV = "PATCHMILL_RUN_ID";
const VISIT_ENV = "PATCHMILL_STEP_VISIT";

/** The environment that tells the tool which visit it ends. */
export function stepDoneEnv(step: {
  requestsDir: string;
  runId: string;
  visit: number;
}): Record<string, string> {
  return {
    [REQUESTS_ENV]: step.requestsDir,
    [RUN_ENV]: step.runId,
    [VISIT_ENV]: String(step.visit),
  };
}

type EndPromptStep = (
  exit: string,
  summary: string,
  signal: AbortSignal | undefined,
) => Promise<StepAnswer>;

/** The same tool for an unattended session and for the parent session. */
export function registerStepDoneTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  end: EndPromptStep,
  options: { defaultActive: boolean },
): void {
  pi.registerTool({
    name: STEP_DONE_TOOL,
    label: "End the workflow step",
    description:
      "End the current workflow step with one of its exits. Patchmill can refuse the exit and then says why.",
    defaultActive: options.defaultActive,
    parameters: Type.Object({
      exit: Type.String({ description: "The name of the exit." }),
      summary: Type.String({
        description:
          "What you did and what the next step must know, in a few sentences. The issue can show this text, so write no passwords or other private values.",
      }),
    }),
    async execute(_id, { exit, summary }, signal) {
      const answer = await end(exit, summary, signal);
      const text = answer.ok
        ? `The step is over. ${answer.now} End your turn now.`
        : `The step is not over. ${answer.reason}`;
      return {
        content: [{ type: "text" as const, text }],
        details: {},
        ...(answer.ok ? { terminate: true } : {}),
      };
    },
  });
}

export default function stepDoneExtension(pi: ExtensionAPI): void {
  const { env } = process;
  const dir = env[REQUESTS_ENV];
  const runId = env[RUN_ENV];
  const visit = Number(env[VISIT_ENV]);
  if (!dir || !runId || !Number.isSafeInteger(visit) || visit < 1)
    throw new Error(
      `${REQUESTS_ENV}, ${RUN_ENV}, and ${VISIT_ENV} must name a workflow step.`,
    );
  registerStepDoneTool(
    pi,
    (exit, note, signal) =>
      sendRequest(
        dir,
        {
          kind: "end",
          runId,
          visit,
          exit,
          note,
          by: "agent",
          request: randomUUID(),
        },
        signal ? { signal } : {},
      ),
    { defaultActive: true },
  );
}
