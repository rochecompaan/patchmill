import { loadConfig } from "../../../config/config.ts";
import type { ControlPlaneClient } from "../../../control-plane/client.ts";
import { createHost } from "../../../host/factory.ts";
import { stateTrackingMode } from "../../../kernel/state-tracking-mode.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import type { CliOutput } from "../../main.ts";
import { operatorName } from "../../operator-name.ts";

const USAGE = "Usage: patchmill control-plane triage release --reason <text>";
const HELP = `${USAGE}
Release the triage lock whoever holds it, and make triage due. Use it when a
runner stopped without releasing the lock.`;

type Options = {
  repoRoot?: string;
  output?: CliOutput;
  runner?: CommandRunner;
  env?: NodeJS.ProcessEnv;
  client?: Pick<ControlPlaneClient, "forceReleaseTriageLock">;
};

/** The reason of `triage release --reason <text>`, or an error message. */
function parseRelease(args: string[]): { reason: string } | { error: string } {
  if (args[0] !== "triage" || args[1] !== "release") return { error: USAGE };
  const rest = args.slice(2);
  if (rest.length !== 2 || rest[0] !== "--reason")
    return { error: `Use --reason <text>.\n${USAGE}` };
  const reason = rest[1]!;
  if (!reason.trim()) return { error: "The --reason text must not be blank." };
  return { reason };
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
  const parsed = parseRelease(args);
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
    if (!client) throw new Error("This mode has no triage lock.");
    const answer = await client.forceReleaseTriageLock({
      requester: operatorName(),
      reason: parsed.reason,
    });
    output.stdout(
      answer.result === "free"
        ? "No one holds the triage lock."
        : `Released the triage lock held by ${answer.holder ?? "an unknown holder"}. Triage is due.`,
    );
    return 0;
  } catch (error) {
    output.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
