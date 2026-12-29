import { prepareInteractiveRun } from "../../../kernel/interactive-start.ts";
import { formatRunResult } from "../../../kernel/console.ts";
import { startConsole } from "../../../console/start.ts";
import { loadConfig } from "../../../config/config.ts";
import { selectionSkillWarning } from "../../../kernel/issue-ranking.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { runOneIssue, type RunOnceOptions } from "../../../kernel/run-once.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import { DEFAULT_OUTPUT, type CliOutput } from "../../output.ts";
import type { sweepMergedIssues } from "../../../kernel/merged-cleanup-sweep.ts";
import { createRunOnceDeps } from "./deps.ts";

const HELP = `Usage: patchmill run-once [--issue N] [--dry-run] [--plan-only] [--interactive]
Advance one issue. Use --dry-run to show the next phase without claiming it.
Use --plan-only to stop after planning.
Use --interactive to open the interactive chat.`;

type Options = {
  runner?: CommandRunner;
  output?: CliOutput;
  repoRoot?: string;
  runOneIssue?: typeof runOneIssue;
  startConsole?: typeof startConsole;
  sweepMergedIssues?: typeof sweepMergedIssues;
  exit?: (code: number) => void;
};

function parseArgs(args: string[]): RunOnceOptions & { interactive?: boolean } {
  const options: RunOnceOptions & { interactive?: boolean } = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--interactive") options.interactive = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--plan-only") options.planOnly = true;
    else if (arg === "--issue") {
      const value = args[++i];
      if (
        options.issue !== undefined ||
        !/^[1-9]\d*$/.test(value ?? "") ||
        !Number.isSafeInteger(Number(value))
      ) {
        throw new Error("Use --issue N with a positive integer issue number.");
      }
      options.issue = Number(value);
    } else throw new Error(`Unknown argument: ${arg}. Use --help for options.`);
  }
  if (options.interactive) {
    if (options.dryRun || options.planOnly)
      throw new Error(
        "--interactive cannot be combined with --dry-run or --plan-only.",
      );
  }
  return options;
}

export async function main(
  args: string[] = process.argv.slice(2),
  options: Options = {},
): Promise<number> {
  const output = options.output ?? DEFAULT_OUTPUT;
  if (args.length === 1 && ["--help", "-h", "help"].includes(args[0]!)) {
    output.stdout(HELP);
    return 0;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  try {
    const runOptions = parseArgs(args);
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const mode = stateTrackingMode(config);
    const gate = runOptions.interactive
      ? mode.interactiveRunOnce
      : mode.runOnce;
    if (!gate.allowed) {
      output.stderr(gate.reason);
      return 1;
    }
    const deprecated = selectionSkillWarning(config);
    if (deprecated !== undefined) output.stderr(`Warning: ${deprecated}`);
    const runner = options.runner ?? runCommand;
    const deps = createRunOnceDeps({ config, repoRoot, runner, output });
    if (runOptions.interactive) {
      process.on("SIGINT", abort);
      process.on("SIGTERM", abort);
      let start;
      try {
        start = await prepareInteractiveRun({
          config,
          deps,
          ...(runOptions.issue !== undefined
            ? { issue: runOptions.issue }
            : {}),
          report: output.stderr,
          signal: controller.signal,
          ...(options.sweepMergedIssues
            ? { sweep: options.sweepMergedIssues }
            : {}),
        });
      } finally {
        process.off("SIGINT", abort);
        process.off("SIGTERM", abort);
      }
      if (start.kind === "cancelled") {
        output.stderr("Run cancelled before interactive selection.");
        return 1;
      }
      if (start.kind === "refused") {
        output.stderr(start.reason);
        return 1;
      }
      if (start.kind === "none") {
        output.stdout(
          formatRunResult({ label: "No eligible issue", severity: "success" }),
        );
        return 0;
      }
      const code = await (options.startConsole ?? startConsole)({
        config,
        deps,
        issue: start.issue,
      });
      // Pi's normal quit also exits after awaited cleanup. A stopped console
      // can retain Pi-owned handles (for example custom-theme file watchers).
      // Flush queued terminal output before exiting, especially the error hint.
      await Promise.all(
        [process.stdout, process.stderr].map(
          (stream) =>
            new Promise<void>((resolve) => stream.write("", () => resolve())),
        ),
      );
      (options.exit ?? process.exit)(code);
      return code;
    }
    process.on("SIGINT", abort);
    process.on("SIGTERM", abort);
    const outcome = await (options.runOneIssue ?? runOneIssue)(config, deps, {
      ...runOptions,
      signal: controller.signal,
    });
    if (outcome.status === "refused") output.stderr(outcome.reason);
    if (outcome.status === "claimed-elsewhere")
      output.stderr(`Issue #${outcome.issue} was claimed elsewhere.`);
    // Publication errors leave remote labels or comments for an operator to fix.
    return outcome.status === "refused" ||
      outcome.status === "claimed-elsewhere" ||
      "publicationErrors" in outcome
      ? 1
      : 0;
  } catch (error) {
    output.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
