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
import { settleLivenessLine } from "../kernel/liveness-display.ts";

export const HELP_TEXT = `Usage:
  patchmill <command> [options]

Commands:
  init        Create a minimal patchmill.config.json.
  auth        Configure or repair repo-local Pi provider authentication.
  doctor      Perform readiness checks (--fix restores the managed reviewer).
  labels      Manage repository labels.
  triage      Classify repository issues for agent readiness.
  run-once    Advance one issue.
  run         Triage and run issues until stopped.
  release     Reset an issue from in-progress to ready.
  status      Show local workflow state (local state mode).
  skills      Update the managed project-local skill pack.
  version     Print the Patchmill CLI version.
  serve       Serve the view-only sample board and issue pages.
  setup-test-repo  Create or reset a disposable Patchmill demo repository.
`;

export type CommandHandler = (args: string[]) => number | Promise<number>;

export type CliOutput = {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  /** Raw stderr write for the in-place liveness line; a TTY only. */
  stderrRaw?: (text: string) => void;
  /** The terminal width of the stderr stream. */
  stderrColumns?: () => number;
};

export type ResolvedCommand = {
  command: string;
  args: string[];
};

type RawStream = {
  write(text: string, done?: (error?: Error | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

/**
 * A raw writer for the in-place liveness line. A terminal that goes away
 * reports the failure after write() returns, as an error event; that must
 * not end the process. After the first failure it stops writing.
 */
export function rawStreamWriter(stream: RawStream): (text: string) => void {
  let broken = false;
  let listening = false;
  const fail = () => {
    broken = true;
  };
  return (text) => {
    if (broken) return;
    if (!listening) {
      listening = true;
      stream.on("error", fail);
    }
    try {
      stream.write(text, (error) => {
        if (error) fail();
      });
    } catch {
      fail();
    }
  };
}

export const DEFAULT_OUTPUT: CliOutput = {
  stdout: (line) => {
    // A printed line never glues onto the in-place liveness line.
    settleLivenessLine();
    console.log(line);
  },
  stderr: (line) => {
    // A stderr line never glues onto the in-place liveness line.
    settleLivenessLine();
    console.error(line);
  },
  ...(process.stderr.isTTY
    ? {
        stderrRaw: rawStreamWriter(process.stderr),
        stderrColumns: () => process.stderr.columns ?? 80,
      }
    : {}),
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
  ["labels", labelsMain],
  ["skills", skillsMain],
  ["version", versionMain],
  ["serve", serveMain],
  ["setup-test-repo", setupTestRepoMain],
]);

export const main = createCliMain(COMMANDS);
