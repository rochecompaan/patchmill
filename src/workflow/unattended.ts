import fs from "node:fs/promises";
import { join } from "node:path";
import type { PiCommandSpec } from "../cli/pi-cli.ts";
import { BACKGROUND_WORK_EXTENSION_PATH } from "../kernel/launch.ts";
import type { PiSession } from "../kernel/pi-supervisor.ts";
import {
  lastProviderFailure,
  newestSessionFile,
} from "../kernel/provider-failure.ts";
import { superviseStalls } from "../kernel/stall-supervisor.ts";
import { durationText } from "../kernel/stall-text.ts";
import type { StallLimits } from "../kernel/stall-watch.ts";
import { COMMAND_TIMEOUT_EXTENSION_PATH } from "../pi/command-timeout-extension.ts";
import {
  STEP_DONE_EXTENSION_PATH,
  stepDoneEnv,
} from "../pi/step-done-extension.ts";
import type { Participant, PromptEnd, PromptVisit } from "./participant.ts";
import { STEP_DONE_TOOL } from "./prompt-text.ts";

const REMINDER = `This workflow step is not over. Call \`${STEP_DONE_TOOL}\` with one of its exits and a short summary. If you cannot finish the work, choose the exit that fits best and say why in the summary.`;
const CANNOT_CONTINUE = `If you cannot continue, call \`${STEP_DONE_TOOL}\` with the exit that fits best and say why in the summary.`;
const CAP_WARNING = `Patchmill ends this session in 5 minutes. Start no new work. Wait for running subagents, save your work, and call \`${STEP_DONE_TOOL}\`.`;
const RESUMED =
  "Patchmill stopped during this step and now continues the same session. Check what is already done, and then finish the step. The step was:";

/** Runs each prompt step in a new Pi session, and asks nobody. */
export function unattendedParticipant(input: {
  command: PiCommandSpec;
  agentDir: string;
  extensionPaths: string[];
  /** Added to Pi's environment, for example the Command timeout limits. */
  env: Record<string, string>;
  limits: StallLimits;
  /** The Session cap. Without it, no deadline applies. */
  timeoutMs?: number;
}): Participant {
  const { timeoutMs } = input;

  async function runPrompt(
    step: PromptVisit,
    signal: AbortSignal,
  ): Promise<PromptEnd> {
    const { sessionDir } = step;
    await fs.mkdir(sessionDir, { recursive: true });
    const sessionFile = await newestSessionFile(sessionDir);
    const resumed = sessionFile !== undefined;
    const promptPath = join(sessionDir, "prompt.md");
    await fs.writeFile(
      promptPath,
      resumed ? `${RESUMED}\n\n${step.text}` : step.text,
    );
    let reminded = false;
    const { session, block } = await superviseStalls({
      rpc: {
        command: input.command,
        cwd: step.cwd,
        agentDir: input.agentDir,
        sessionDir,
        promptPath,
        logPath: join(sessionDir, "pi.log"),
        appendLogs: true,
        ...(step.skill !== undefined ? { skillPath: step.skill } : {}),
        ...(resumed ? { sessionFile } : {}),
        // First, so its shutdown handler runs before pi-subagents removes its bridge.
        extensionPaths: [
          BACKGROUND_WORK_EXTENSION_PATH,
          COMMAND_TIMEOUT_EXTENSION_PATH,
          STEP_DONE_EXTENSION_PATH,
          ...input.extensionPaths,
        ],
        env: { ...input.env, ...stepDoneEnv(step) },
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        capWarning: CAP_WARNING,
        onOutput: () => {},
        remind: () => {
          if (reminded || step.ended()) return undefined;
          reminded = true;
          return REMINDER;
        },
        signal,
      },
      limits: input.limits,
      phase: "step",
      cannotContinue: CANNOT_CONTINUE,
      onStall: async () => {},
    });
    if (step.ended()) return { kind: "ended" };
    if (session.aborted) return { kind: "left" };
    // The details have commands of the agent, which can hold private values.
    if (block)
      return {
        kind: "failed",
        reason: "the session reached the Stall limit.",
        output: `\n\n${block.reason}`,
      };
    return { kind: "failed", reason: await failure(session, sessionDir) };
  }

  /** The issue shows this text, so it has no message of the provider. */
  async function failure(session: PiSession, sessionDir: string) {
    if (session.timedOut)
      return `the session reached the Session cap of ${durationText(timeoutMs ?? 0)}.`;
    const provider = await lastProviderFailure(sessionDir);
    if (provider)
      return provider.kind === "signIn"
        ? "the model provider refused the sign-in. Run `patchmill auth` in the repository, then start the run again."
        : "the model request failed. The log of the session has the provider's message.";
    if (session.exitCode !== 0)
      return `Pi stopped with ${session.signal ?? `exit code ${session.exitCode}`}.`;
    return "the agent chose no exit, also after a reminder.";
  }

  return {
    runPrompt,
    ask: async ({ unattended }) =>
      unattended === undefined
        ? { kind: "no-answer" }
        : { kind: "chosen", exit: unattended, by: "unattended" },
    checkAgain: async () => "leave",
  };
}
