import { WORKFLOW_STATUS_TITLES } from "../kernel/workflow-state.ts";
import type { Target } from "./definition.ts";
import type { ScriptResult } from "./script.ts";

export function described(target: Target): string {
  return "end" in target
    ? `The run ended: ${WORKFLOW_STATUS_TITLES[target.end]}.`
    : `The run is now at step "${target.goto}".`;
}

/** Why a script gave no usable exit code. */
export function scriptFailure(result: ScriptResult): string | undefined {
  if (result.kind === "aborted") return "the run paused.";
  if (result.kind === "timed-out")
    return `the script reached its limit of ${result.minutes} minutes.${shown(result)}`;
  return result.code < 0
    ? `the script did not finish.${shown(result)}`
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
