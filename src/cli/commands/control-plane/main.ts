import { loadConfig } from "../../../config/config.ts";
import { createHost } from "../../../host/factory.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import type { CliOutput } from "../../main.ts";
import { operatorName } from "../../operator-name.ts";
import {
  parseCommand,
  runCommand as runControlPlaneCommand,
  USAGE,
  type CommandClient,
} from "./assignments.ts";

const HELP = `${USAGE}
list prints the active assignments. abandon makes an issue ready again; stop a
runner that is still running the issue first. pause stops an assignment from
starting, and resume undoes it. triage release frees the triage lock whoever
holds it, and makes triage due; use it when a runner stopped without releasing
the lock.`;

type Options = {
  repoRoot?: string;
  output?: CliOutput;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  client?: CommandClient;
};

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
  const parsed = parseCommand(args);
  if ("error" in parsed) {
    output.stderr(parsed.error);
    return 1;
  }
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const config = await loadConfig(repoRoot);
    const mode = stateTrackingMode(config);
    if (!mode.controlPlaneCommands.allowed) {
      output.stderr(mode.controlPlaneCommands.reason);
      return 1;
    }
    const runner = options.runner ?? runCommand;
    const client =
      options.client ??
      mode.triageLockClient({
        config,
        host: createHost(config, runner, repoRoot),
        repoRoot,
        now: () => new Date(),
        warn: (message) => output.stderr(`Warning: ${message}`),
        runner,
        env: options.env ?? process.env,
      });
    if (!client) throw new Error("This mode has no control plane.");
    for (const line of await runControlPlaneCommand(
      parsed,
      client,
      operatorName(),
    ))
      output.stdout(line);
    return 0;
  } catch (error) {
    output.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
