import { main as authMain } from "./commands/auth/main.ts";
import { main as doctorMain } from "./commands/doctor/main.ts";
import { main as initMain } from "./commands/init/main.ts";
import { main as triageMain } from "./commands/triage/main.ts";
import { main as runOnceMain } from "./commands/run-once/main.ts";
import { main as runMain } from "./commands/run/main.ts";
import { main as releaseMain } from "./commands/release/main.ts";
import { main as statusMain } from "./commands/status/main.ts";
import { main as labelsMain } from "./commands/labels/main.ts";
import { main as setupTestRepoMain } from "./commands/setup-test-repo/main.ts";
import { main as skillsMain } from "./commands/skills/main.ts";
import { main as versionMain } from "./commands/version/main.ts";
import { main as serveMain } from "./commands/serve/main.ts";
import { main as controlPlaneMain } from "./commands/control-plane/main.ts";
import { main as stepMain } from "./commands/step/main.ts";
import { main as costMain } from "./commands/cost/main.ts";
import { main as retroMain } from "./commands/retro/main.ts";
import { DEFAULT_OUTPUT, type CliOutput } from "./output.ts";

export type { CliOutput } from "./output.ts";

export const HELP_TEXT = `Usage:
  patchmill <command> [options]

Commands:
  init        Create a minimal patchmill.config.json.
  auth        Configure or repair repo-local Pi provider authentication.
  doctor      Perform readiness checks (--fix restores the managed agents).
  labels      Manage repository labels.
  triage      Classify repository issues for agent readiness.
  run-once    Advance one issue.
  run         Triage and run issues until stopped.
  release     Reset an issue from in-progress to ready.
  status      Show or set the workflow status of issues.
  step        End or move the current workflow step of an issue.
  cost        Print the run cost report of an issue.
  retro       Print the Retro source map of an issue.
  skills      Update the managed project-local skill pack.
  version     Print the Patchmill CLI version.
  serve       Serve the view-only sample board and issue pages.
  control-plane  Operate the control plane (control-plane mode).
  setup-test-repo  Create or reset a disposable Patchmill demo repository.
`;

export type CommandHandler = (args: string[]) => number | Promise<number>;

export type ResolvedCommand = {
  command: string;
  args: string[];
};

export function resolveCommand(
  argv: string[],
  commandNames: Iterable<string>,
): ResolvedCommand | "help" {
  const command = argv[0];
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    command === "help"
  ) {
    return "help";
  }

  if (!new Set(commandNames).has(command)) {
    throw new Error(`Unknown command: ${command}`);
  }

  return { command, args: argv.slice(1) };
}

export function createCliMain(
  commands: ReadonlyMap<string, CommandHandler>,
  output: CliOutput = DEFAULT_OUTPUT,
): (argv?: string[]) => Promise<number> {
  return async (argv = process.argv.slice(2)): Promise<number> => {
    let resolved: ResolvedCommand | "help";
    try {
      resolved = resolveCommand(argv, commands.keys());
    } catch (error) {
      output.stderr(error instanceof Error ? error.message : String(error));
      output.stderr(HELP_TEXT);
      return 1;
    }

    if (resolved === "help") {
      output.stdout(HELP_TEXT);
      return 0;
    }

    const handler = commands.get(resolved.command);
    if (!handler) {
      output.stderr(`Unknown command: ${resolved.command}`);
      output.stderr(HELP_TEXT);
      return 1;
    }

    try {
      return await handler(resolved.args);
    } catch (error) {
      output.stderr(error instanceof Error ? error.message : String(error));
      return 1;
    }
  };
}

const COMMANDS = new Map<string, CommandHandler>([
  ["init", initMain],
  ["auth", authMain],
  ["doctor", doctorMain],
  ["triage", triageMain],
  ["run-once", runOnceMain],
  ["run", runMain],
  ["release", releaseMain],
  ["status", statusMain],
  ["step", stepMain],
  ["cost", costMain],
  ["retro", retroMain],
  ["labels", labelsMain],
  ["skills", skillsMain],
  ["version", versionMain],
  ["serve", serveMain],
  ["control-plane", controlPlaneMain],
  ["setup-test-repo", setupTestRepoMain],
]);

export const main = createCliMain(COMMANDS);
