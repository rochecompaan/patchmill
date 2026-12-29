import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadConfig } from "../../../config/config.ts";
import { errorMessage } from "../../../kernel/errors.ts";
import { selectionSkillWarning } from "../../../kernel/issue-ranking.ts";
import { runOneIssue } from "../../../kernel/run-once.ts";
import {
  acquireLifetimeLock,
  LifetimeLockHeldError,
} from "../../../kernel/runner/lifetime-lock.ts";
import { runRunnerShell } from "../../../kernel/runner/shell.ts";
import {
  stateTrackingMode,
  type StateTrackingMode,
} from "../../../kernel/state-tracking-mode.ts";
import { runTriage } from "../../../kernel/triage.ts";
import { EventLedgerError, type EventLedger } from "../../../ledger/types.ts";
import { createUsageRecorder } from "../../../usage/recorder.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import { DEFAULT_OUTPUT, type CliOutput } from "../../output.ts";
import { createRunOnceDeps } from "../run-once/deps.ts";
import { createTriageProgressReporter } from "../triage/progress-output.ts";

const HELP = `Usage: patchmill run [--runner <name>]
Triage and run issues one at a time until stopped.
In control-plane mode, --runner <name> or PATCHMILL_RUNNER names this runner.
Send SIGINT or SIGTERM once to stop after the active run pauses; send it
again to force an exit. Exit codes: 0 clean stop, 1 error, 2 another runner
owns this clone.`;

const PREFIX = "patchmill run:";
const SIGNALS = ["SIGINT", "SIGTERM"] as const;

type Options = {
  runner?: CommandRunner;
  output?: CliOutput;
  repoRoot?: string;
  now?: () => Date;
  runOneIssue?: typeof runOneIssue;
  runTriage?: typeof runTriage;
  runRunnerShell?: typeof runRunnerShell;
  acquireLifetimeLock?: typeof acquireLifetimeLock;
  stateTrackingMode?: typeof stateTrackingMode;
  openEventLedger?: StateTrackingMode["openEventLedger"];
  createUsageRecorder?: typeof createUsageRecorder;
  exit?: (code: number) => void;
  env?: NodeJS.ProcessEnv;
};

const RUNNER_NAME = /^[A-Za-z0-9._-]{1,200}$/u;

/** The `--runner` value, or an error text. */
function parseArgs(args: string[]): { runner?: string } | { error: string } {
  if (args.length === 0) return {};
  if (args[0] === "--runner" && args.length === 2) return { runner: args[1]! };
  if (args[0] === "--runner" && args.length === 1)
    return { error: "--runner needs a name." };
  return { error: `Unknown argument: ${args[0]}. Use --help for options.` };
}

/** Resolves after `ms`, or at once when `signal` aborts. */
/** The one stderr line for an Event ledger that cannot be used. */
function ledgerFailure(error: EventLedgerError): string {
  const advice =
    error.code === "unsupported-ledger"
      ? "Use a newer Patchmill."
      : "Patchmill does not replace an existing ledger. Move the file aside to start a new ledger.";
  const message = error.message.replace(/\.$/, "");
  return `${PREFIX} cannot use the Event ledger ${error.path ?? "(unknown path)"}: ${message}. ${advice}`;
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    if ((error as Error).name !== "AbortError") throw error;
  }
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
  const parsed = parseArgs(args);
  if ("error" in parsed) {
    output.stderr(parsed.error);
    return 1;
  }
  const env = options.env ?? process.env;
  const controller = new AbortController();
  let signals = 0;
  const onSignal = () => {
    signals += 1;
    if (signals === 1) {
      output.stderr(
        `${PREFIX} stopping; send the signal again to force an exit`,
      );
      controller.abort();
      return;
    }
    output.stderr(`${PREFIX} forced exit`);
    (options.exit ?? process.exit)(1);
  };
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const mode = (options.stateTrackingMode ?? stateTrackingMode)(config);
    if (!mode.run.allowed) {
      output.stderr(mode.run.reason);
      return 1;
    }
    const fromEnv = env.PATCHMILL_RUNNER;
    let runnerName: string | undefined;
    if (mode.run.needsRunnerName) {
      runnerName = parsed.runner ?? (fromEnv || undefined);
      if (runnerName === undefined) {
        output.stderr(
          "patchmill run needs a runner name: use --runner <name> or PATCHMILL_RUNNER.",
        );
        return 1;
      }
      if (!RUNNER_NAME.test(runnerName)) {
        output.stderr(
          `Invalid runner name: ${runnerName}. Use 1 to 200 letters, digits, dots, underscores, or hyphens.`,
        );
        return 1;
      }
    } else if (parsed.runner !== undefined) {
      output.stderr("--runner works only in control-plane mode.");
      return 1;
    } else if (fromEnv) {
      output.stderr("PATCHMILL_RUNNER works only in control-plane mode.");
      return 1;
    }
    const deprecated = selectionSkillWarning(config);
    if (deprecated !== undefined) output.stderr(`Warning: ${deprecated}`);
    const runner = options.runner ?? runCommand;
    const now = options.now ?? (() => new Date());
    // One set of dependencies, so that triage and runs share one state.
    const deps = {
      ...createRunOnceDeps({ config, repoRoot, runner, output }),
      now,
    };
    const check = await deps.host.checkCli();
    if (!check.ok) {
      output.stderr(check.message);
      return 1;
    }
    let lock;
    try {
      lock = await (options.acquireLifetimeLock ?? acquireLifetimeLock)({
        repoRoot,
        runner,
        now,
        log: output.stderr,
      });
    } catch (error) {
      if (error instanceof LifetimeLockHeldError) {
        output.stderr(`${PREFIX} ${error.message}`);
        return 2;
      }
      throw error;
    }
    let ledger: EventLedger | undefined;
    try {
      try {
        ledger = await (options.openEventLedger ?? mode.openEventLedger)({
          repoRoot,
          runner,
          now,
          onCreate: ({ path, ledgerId }) =>
            output.stderr(
              `${PREFIX} created a new Event ledger ${path} (ledger ${ledgerId})`,
            ),
        });
      } catch (error) {
        if (error instanceof EventLedgerError) {
          output.stderr(ledgerFailure(error));
          return 1;
        }
        throw error;
      }
      for (const signal of SIGNALS) process.on(signal, onSignal);
      output.stderr(
        `${PREFIX} started (${runnerName !== undefined ? `runner ${runnerName}, ` : ""}instance ${lock.record.instanceId}, lock ${lock.path})`,
      );
      if (ledger) {
        const recorder = (options.createUsageRecorder ?? createUsageRecorder)({
          ledger,
          runsDir: resolve(repoRoot, config.paths.runsDir),
          runner: {
            name: lock.record.host,
            instanceId: lock.record.instanceId,
          },
          host: lock.record.host,
          now,
          log: output.stderr,
        });
        deps.usage = {
          sourceEnded: (dir) => recorder.sourceEnded(dir),
          beforeSelection: () => recorder.catchUp(),
        };
        // Usage of earlier runs that is not in the ledger yet.
        await recorder.catchUp();
      }
      const triage = options.runTriage ?? runTriage;
      const result = await (options.runRunnerShell ?? runRunnerShell)({
        workSource: mode.run.createWorkSource({
          config,
          deps,
          runOneIssue: options.runOneIssue ?? runOneIssue,
          ...(runnerName !== undefined ? { runnerName } : {}),
          env,
          random: Math.random,
          sleep,
        }),
        triageGate: mode.run.createTriageGate({
          intervalMs: config.run.triageIntervalMinutes * 60_000,
          now,
        }),
        async triage(grant, signal) {
          const reporter = createTriageProgressReporter({
            command: "patchmill triage",
            dryRun: false,
            writeLine: output.stdout,
          });
          const outcomes = await triage(config, deps, {
            signal,
            onProgress: reporter.onProgress,
            ...(grant.beforeWrite ? { beforeWrite: grant.beforeWrite } : {}),
          });
          reporter.finish(outcomes.length, signal.aborted);
        },
        backoff: {
          idle: config.run.idleBackoff,
          error: config.run.errorBackoff,
        },
        signal: controller.signal,
        sleep,
        random: Math.random,
        log: output.stderr,
      });
      if (result.kind === "fatal") {
        output.stderr(`${PREFIX} exit 1: ${result.reason}`);
        return 1;
      }
      output.stderr(`${PREFIX} exit 0`);
      return 0;
    } finally {
      try {
        // Nothing appends yet; #236 records runner and Run attempt events.
        await ledger?.close();
      } finally {
        await lock.release();
      }
    }
  } catch (error) {
    output.stderr(`${PREFIX} ${errorMessage(error)}`);
    return 1;
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
}
