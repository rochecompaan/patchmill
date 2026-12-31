import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../../../config/config.ts";
import { createHost } from "../../../host/factory.ts";
import { acquireLock, LockHeldError } from "../../../kernel/lock.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { createWorkflowState } from "../../../kernel/workflow-factory.ts";
import { setupTimeoutMinutes } from "../../../kernel/worktree-setup.ts";
import type { EventLedger } from "../../../ledger/types.ts";
import {
  CommandFailedError,
  runCommand,
  type CommandRunner,
} from "../../../process/command.ts";
import {
  createWorkflowEngine,
  type StepAnswer,
} from "../../../workflow/engine.ts";
import {
  claimRequest,
  requestsFolder,
  sendRequest,
  type StepRequest,
} from "../../../workflow/requests.ts";
import { readRunState } from "../../../workflow/state.ts";
import { DEFAULT_OUTPUT, type CliOutput } from "../../output.ts";
import { errorText, isHelp, issueMessage, issueNumber } from "../issue-args.ts";

const HELP = `Usage: patchmill step done <issue> <exit> [--note TEXT | --note=TEXT]
       patchmill step set <issue> <step> [--note TEXT | --note=TEXT]
End the current workflow step of an issue with one of its exits, or move the run to any step.
step done runs the guard of the exit. step set skips guards and can reopen an ended run.
Run the command in the clone that has the run. It does not run the next step.
When the exit ends the run, the issue can show the note. Do not write private values in it.`;

export type StepOptions = {
  repoRoot?: string;
  output?: CliOutput;
  runner?: CommandRunner;
  createWorkflowState?: typeof createWorkflowState;
  /** For tests: how long a request waits for the live process. */
  takeMs?: number;
};

type Parsed = {
  action: "done" | "set";
  issue: number;
  name: string;
  note?: string;
};

function parse(args: string[]): Parsed | string {
  let note: string | undefined;
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--note" || arg.startsWith("--note=")) {
      if (note !== undefined) return "Use --note once.";
      const literal = arg.startsWith("--note=");
      note = literal ? arg.slice("--note=".length) : args[++i];
      if (note === undefined || !note.trim())
        return "Use --note TEXT with a text that is not empty.";
      if (!literal && note.startsWith("-"))
        return "Use --note=TEXT for a note that starts with -.";
    } else if (arg.startsWith("-")) return `Unexpected argument: ${arg}`;
    else words.push(arg);
  }
  const [action, number, name, ...rest] = words;
  if (action !== "done" && action !== "set")
    return "Use step done or step set.";
  const issue = issueNumber(number);
  if (issue === undefined) return "Use a positive integer issue number.";
  if (name === undefined)
    return `Missing the name of ${action === "done" ? "an exit" : "a step"}.`;
  if (rest.length > 0) return `Unexpected argument: ${rest[0]}`;
  return { action, issue, name, ...(note !== undefined ? { note } : {}) };
}

/** The main checkout has the state, also when `cwd` is a linked worktree. */
async function mainCheckout(
  runner: CommandRunner,
  cwd: string,
): Promise<string> {
  const args = ["worktree", "list", "--porcelain"];
  const result = await runner("git", args, { cwd });
  if (result.code !== 0) throw new CommandFailedError("git", args, result);
  // Git lists the main worktree first.
  return result.stdout.split("\n")[0]!.slice("worktree ".length);
}

/** `patchmill step`. Returns the exit code. */
export async function main(
  args: string[] = process.argv.slice(2),
  options: StepOptions = {},
): Promise<number> {
  const output = options.output ?? DEFAULT_OUTPUT;
  if (isHelp(args)) {
    output.stdout(HELP);
    return 0;
  }
  const parsed = parse(args);
  if (typeof parsed === "string") {
    output.stderr(parsed);
    output.stderr(HELP);
    return 1;
  }
  try {
    const answer = await changeStep(parsed, options, output);
    if (answer.ok) {
      output.stdout(`Issue #${parsed.issue}: ${answer.now}`);
      return 0;
    }
    output.stderr(`Issue #${parsed.issue}: ${answer.reason}`);
  } catch (error) {
    output.stderr(issueMessage(parsed.issue, errorText(error)));
  }
  return 1;
}

async function changeStep(
  parsed: Parsed,
  options: StepOptions,
  output: CliOutput,
): Promise<StepAnswer> {
  const { action, issue, name, note } = parsed;
  const runner = options.runner ?? runCommand;
  const repoRoot = await mainCheckout(
    runner,
    options.repoRoot ?? process.cwd(),
  );
  const config = await loadConfig(repoRoot);
  const issueDir = resolve(repoRoot, config.paths.runsDir, `issue-${issue}`);
  const dir = join(issueDir, "workflow");
  const state = await readRunState(dir);
  if (!state)
    return {
      ok: false,
      reason: "The issue has no workflow run in this clone.",
    };

  const id = randomUUID();
  const common = {
    runId: state.runId,
    visit: state.visit,
    request: id,
    ...(note !== undefined ? { note } : {}),
  };
  const request: StepRequest & { request: string } =
    action === "done"
      ? { ...common, kind: "end", exit: name, by: "maintainer" }
      : { ...common, kind: "set", step: name };

  const warn = (message: string) => output.stderr(`Warning: ${message}`);
  /** Needs the Issue lock. */
  const settle = async (): Promise<StepAnswer> => {
    const mode = stateTrackingMode(config);
    const host = createHost(config, runner, repoRoot);
    const now = () => new Date();
    let ledger: EventLedger | undefined;
    try {
      ledger = await mode.openEventLedger({ repoRoot, runner, now });
    } catch (error) {
      // The event stays in the state file until a ledger opens.
      warn(errorText(error));
    }
    try {
      return await createWorkflowEngine({
        dir,
        repoRoot,
        ...(state.issue !== undefined ? { issue: state.issue } : {}),
        facts: {
          host: config.host.provider,
          repo: async () => {
            const { owner, repo } = await host.repository();
            return `${owner}/${repo}`;
          },
          base:
            config.git.baseBranch ??
            (async () => (await host.repository()).defaultBranch),
        },
        interactive: false,
        participant: NOBODY,
        runner,
        ...(ledger ? { ledger } : {}),
        workflowState: (options.createWorkflowState ?? createWorkflowState)({
          config,
          host,
          repoRoot,
          now,
          warn,
          runner,
        }),
        trusted: [],
        runnerIdentity: { name: hostname(), instanceId: randomUUID() },
        timeoutMinutes: setupTimeoutMinutes(config.pi),
        now,
        report: output.stderr,
      }).settle(request);
    } finally {
      await ledger?.close();
    }
  };

  return sendRequest(requestsFolder(dir), request, {
    ...(options.takeMs !== undefined ? { takeMs: options.takeMs } : {}),
    async own() {
      let lock;
      try {
        lock = await acquireLock(join(issueDir, "lock"));
      } catch (error) {
        if (error instanceof LockHeldError) return undefined;
        throw error;
      }
      try {
        return (
          (await claimRequest(requestsFolder(dir), id)) ?? (await settle())
        );
      } finally {
        await lock.release();
      }
    },
  });
}

/** This command changes a step. It never runs one. */
const NOBODY = {
  runPrompt: async () => ({ kind: "left" as const }),
  ask: async () => ({ kind: "left" as const }),
  checkAgain: async () => "leave" as const,
};
