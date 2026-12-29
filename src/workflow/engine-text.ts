import { errorMessage } from "../kernel/errors.ts";
import { WORKFLOW_STATUS_TITLES } from "../kernel/workflow-state.ts";
import type { Target } from "./definition.ts";
import type { ScriptResult } from "./script.ts";

export function described(target: Target): string {
  return "end" in target
    ? `The run ended: ${WORKFLOW_STATUS_TITLES[target.end]}.`
    : `The run is now at step "${target.goto}".`;
}

/** The output can hold private values, so an issue comment never has it. */
export type Failure = { reason: string; output?: string };

export const failureText = ({ reason, output = "" }: Failure) =>
  `${reason}${output}`;

/** An error message can have a path or a value, so it counts as output. */
export const thrown = (error: unknown): Failure => ({
  reason: "Patchmill could not run it.",
  output: ` ${errorMessage(error)}`,
});

/** Why a script gave no usable exit code. */
export function scriptFailure(result: ScriptResult): Failure | undefined {
  if (result.kind === "aborted") return { reason: "the run paused." };
  const output = shown(result);
  if (result.kind === "timed-out")
    return {
      reason: `the script reached its limit of ${result.minutes} minutes.`,
      output,
    };
  return result.code < 0
    ? { reason: "the script did not finish.", output }
    : undefined;
}

const MAX_SHOWN = 4000;

type Output = { stdout: string; stderr: string };
export const outputOf = (output: Output) =>
  output.stderr.trim() || output.stdout.trim();

/** The end of the output, as a Markdown block that the output cannot close. */
export function shown(output: Output): string {
  const text = outputOf(output).slice(-MAX_SHOWN);
  if (!text) return "";
  const longest = Math.max(
    2,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  return `\n\n${fence}text\n${text}\n${fence}`;
}
