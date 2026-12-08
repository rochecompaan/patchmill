import { spawn } from "node:child_process";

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
    const stopGroup = options.processGroup
      ? groupKiller(child, options.signal)
      : () => false;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      errorMessage = error.message;
    });
    child.on("close", (code, signal) => {
      const aborted = stopGroup();
      if (errorMessage)
        stderr += `${stderr && !stderr.endsWith("\n") ? "\n" : ""}${errorMessage}\n`;
      resolve({
        code:
          aborted || errorMessage || signal || code === null || code < 0
            ? -1
            : code,
        stdout,
        stderr,
      });
    });
    if (options.stdin !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.stdin);
    }
  });

/**
 * Kill the process group of `child` when `signal` aborts. The returned function
 * removes the listener and tells whether the abort happened.
 */
function groupKiller(
  child: ReturnType<typeof spawn>,
  signal: AbortSignal | undefined,
): () => boolean {
  if (signal === undefined) return () => false;
  const kill = () => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  if (signal.aborted) kill();
  else signal.addEventListener("abort", kill, { once: true });
  return () => {
    signal.removeEventListener("abort", kill);
    return signal.aborted;
  };
}
