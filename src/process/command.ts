import { spawn } from "node:child_process";
import { signalGroup } from "./process-group.ts";

export type CommandResult = { code: number; stdout: string; stderr: string };
export type CommandRunOptions = {
  cwd?: string;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  stdin?: string;
  /**
   * Run the command as the leader of a new process group. An abort then kills
   * the whole group, so a grandchild cannot keep the call open.
   */
  processGroup?: boolean;
  /**
   * Keep only this many characters from the start of stdout, and of stderr, and
   * drop the rest. The command still runs to its end.
   */
  outputLimit?: number;
};
export type CommandRunner = (
  command: string,
  args: string[],
  options?: CommandRunOptions,
) => Promise<CommandResult>;

export const commandOutput = (result: CommandResult): string =>
  result.stderr.trim() || result.stdout.trim() || "no output";

export class CommandFailedError extends Error {
  readonly command: string;
  readonly args: string[];
  readonly result: CommandResult;
  constructor(command: string, args: string[], result: CommandResult) {
    super(
      `${command} ${args.join(" ")} exited with code ${result.code}: ${commandOutput(result)}`,
    );
    this.name = "CommandFailedError";
    this.command = command;
    this.args = args;
    this.result = result;
  }
}

export const runCommand: CommandRunner = (command, args, options = {}) =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        shell: false,
        stdio: [
          options.stdin === undefined ? "ignore" : "pipe",
          "pipe",
          "pipe",
        ],
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        ...(options.env !== undefined ? { env: options.env } : {}),
        ...(options.processGroup === true
          ? { detached: true }
          : options.signal !== undefined
            ? { signal: options.signal }
            : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      resolve({ code: -1, stdout: "", stderr: `${message}\n` });
      return;
    }
    let stdout = "";
    let stderr = "";
    let errorMessage = "";
    const limit = options.outputLimit ?? Infinity;
    const append = (text: string, chunk: string) =>
      text.length < limit ? text + chunk.slice(0, limit - text.length) : text;
    const stopGroup = options.processGroup
      ? groupKiller(child, options.signal)
      : () => {};
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = append(stderr, chunk);
    });
    child.on("error", (error) => {
      errorMessage = error.message;
    });
    child.on("close", (code, signal) => {
      stopGroup();
      if (errorMessage)
        stderr += `${stderr && !stderr.endsWith("\n") ? "\n" : ""}${errorMessage}\n`;
      resolve({
        code: errorMessage || signal || code === null || code < 0 ? -1 : code,
        stdout,
        stderr,
      });
    });
    if (options.stdin !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.stdin);
    }
  });

/** How long an abort waits for the output pipes to close after the kill. */
const PIPE_GRACE_MS = 1000;

/**
 * Kill the process group of `child` when `signal` aborts. A process that left
 * the group can still hold the output pipes, so after a short grace period the
 * pipes are closed too. The result keeps the child's own exit status: a child
 * that exited before the kill keeps its exit code. The returned function
 * removes the listener and the timer.
 */
function groupKiller(
  child: ReturnType<typeof spawn>,
  signal: AbortSignal | undefined,
): () => void {
  if (signal === undefined) return () => {};
  let grace: ReturnType<typeof setTimeout> | undefined;
  const kill = () => {
    if (child.pid !== undefined) signalGroup(child.pid, "SIGKILL");
    grace = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, PIPE_GRACE_MS);
  };
  if (signal.aborted) kill();
  else signal.addEventListener("abort", kill, { once: true });
  return () => {
    signal.removeEventListener("abort", kill);
    clearTimeout(grace);
  };
}
