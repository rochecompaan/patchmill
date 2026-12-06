import { loadConfig } from "../../../config/config.ts";
import {
  holdTriageLock,
  type HeldTriageLock,
  type TriageLockClock,
} from "../../../control-plane/triage-lock-holder.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { createHost } from "../../../host/factory.ts";
import { createWorkflowState } from "../../../kernel/workflow-factory.ts";
import { runTriage, type TriageOptions } from "../../../kernel/triage.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import type { CliOutput } from "../../main.ts";
import { operatorName } from "../../operator-name.ts";
import { resolveBundledPiCommand } from "../../pi-cli.ts";
import { createTriageProgressReporter } from "./progress-output.ts";

const HELP = `Usage: patchmill triage [--issue N] [--dry-run]
Classify candidate issues. Use --issue to triage any issue without a linked open pull request.
Use --dry-run to print the label and comment without applying them.`;

type Options = {
  runner?: CommandRunner;
  output?: CliOutput;
  repoRoot?: string;
  runTriage?: typeof runTriage;
  env?: NodeJS.ProcessEnv;
  clock?: TriageLockClock;
  holdTriageLock?: typeof holdTriageLock;
};

const LOST = "Triage stopped: the triage lock was lost.";

function parseArgs(args: string[]): TriageOptions {
  const options: TriageOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--issue") {
      const value = args[++i];
      if (
        options.issue !== undefined ||
        !/^[1-9]\d*$/.test(value ?? "") ||
        !Number.isSafeInteger(Number(value))
      )
        throw new Error("Use --issue N with a positive integer issue number.");
      options.issue = Number(value);
    } else throw new Error(`Unknown argument: ${arg}. Use --help for options.`);
  }
  return options;
}

export async function main(
  args: string[] = process.argv.slice(2),
  options: Options = {},
): Promise<number> {
  const output = options.output ?? {
    stdout: console.log,
    stderr: console.error,
  };
  if (args.length === 1 && ["--help", "-h", "help"].includes(args[0]!)) {
    output.stdout(HELP);
    return 0;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  let lock: HeldTriageLock | undefined;
  let finished = false;
  try {
    const runOptions = parseArgs(args);
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const mode = stateTrackingMode(config);
    const gate = mode.triage;
    if (!gate.allowed) {
      output.stderr(gate.reason);
      return 1;
    }
    const runner = options.runner ?? runCommand;
    const host = createHost(config, runner, repoRoot);
    const check = await host.checkCli();
    if (!check.ok) throw new Error(check.message);
    const now = () => new Date();
    const stateInput = {
      config,
      host,
      repoRoot,
      now,
      warn: (message: string) => output.stderr(`Warning: ${message}`),
      runner,
      env: options.env ?? process.env,
    };
    const workflow = createWorkflowState(stateInput);
    const deps = {
      host,
      workflow,
      piCommand: resolveBundledPiCommand(),
      repoRoot,
      now,
      output,
    };
    const reporter = createTriageProgressReporter({
      command: ["patchmill", "triage", ...args].join(" "),
      dryRun: runOptions.dryRun ?? false,
      writeLine: output.stdout,
    });
    process.on("SIGINT", abort);
    process.on("SIGTERM", abort);
    // A dry run writes nothing, so it needs no triage lock.
    const lockClient = runOptions.dryRun
      ? undefined
      : mode.triageLockClient(stateInput);
    if (lockClient) {
      const taken = await (options.holdTriageLock ?? holdTriageLock)({
        client: lockClient,
        holder: operatorName(),
        requireDue: false,
        ...(options.clock ? { clock: options.clock } : {}),
      });
      if (taken.kind === "busy") {
        output.stderr(
          `Triage is running: ${taken.holder} holds the triage lock since ${taken.since}.`,
        );
        return 1;
      }
      if (taken.kind === "none")
        throw new Error(
          "The control plane did not give the triage lock to a take that does not need triage to be due.",
        );
      lock = taken.lock;
      if (controller.signal.aborted) {
        reporter.finish(0, true);
        return 0;
      }
    }
    const signal = lock
      ? AbortSignal.any([controller.signal, lock.signal])
      : controller.signal;
    const outcomes = await (options.runTriage ?? runTriage)(config, deps, {
      ...runOptions,
      signal,
      onProgress: reporter.onProgress,
      ...(lock ? { beforeWrite: lock.beforeWrite } : {}),
    });
    if (lock?.signal.aborted) {
      output.stderr(LOST);
      return 1;
    }
    // With --issue, other due issues may still wait for triage.
    finished = !signal.aborted && runOptions.issue === undefined;
    reporter.finish(outcomes.length, signal.aborted);
    return 0;
  } catch (error) {
    output.stderr(
      lock?.signal.aborted
        ? LOST
        : error instanceof Error
          ? error.message
          : String(error),
    );
    return 1;
  } finally {
    // The handlers stay until the release ends, so Ctrl-C cannot cut it off.
    if (lock) {
      const warning = await lock.release(finished);
      if (warning) output.stderr(`Warning: ${warning}`);
    }
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
