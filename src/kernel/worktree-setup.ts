import fs from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import type { CommandResult, CommandRunner } from "../process/command.ts";

/** The result of the Setup hook in one issue worktree. */
export type WorktreeSetup =
  | { status: "succeeded"; hook: string }
  | { status: "failed"; hook: string; reason: string; logPath: string };

export type WorktreeSetupDeps = {
  runner: CommandRunner;
  hook: string;
  /** 0 means no timeout. */
  timeoutMinutes: number;
  /** The log file of this Run attempt. */
  logPath: string;
  signal?: AbortSignal;
  report: (line: string) => Promise<void>;
};

const MARKER = "patchmill-setup.json";

/**
 * The shell command that runs `hook` from the worktree root, as agents should
 * type it. It opens the same file as setup: never an option, never from PATH.
 */
export function hookCommand(hook: string): string {
  // Bash searches PATH for a name without a slash, and reads "-x" as an option.
  const path = hook.startsWith("-") || !hook.includes("/") ? `./${hook}` : hook;
  const quoted = /^[\w@%+=:,./-]+$/.test(path)
    ? path
    : `'${path.replaceAll("'", "'\\''")}'`;
  return `bash ${quoted}`;
}

/**
 * The time limit of the Setup hook: the Command timeout cap, else the default
 * Command timeout, else 0 (no limit).
 */
export function setupTimeoutMinutes(pi: PatchmillConfig["pi"]): number {
  return pi.maxCommandTimeoutMinutes || pi.commandTimeoutMinutes || 0;
}

/**
 * Runs the Setup hook once in each issue worktree. A success is recorded in a
 * marker in the worktree's Git admin directory, so later Run attempts skip the
 * hook. A failure is cached for this instance only, so each new Run attempt
 * tries again. A hook failure is a result; only a run abort throws.
 */
export function createWorktreeSetup(deps: WorktreeSetupDeps): {
  ensure(worktree: string): Promise<WorktreeSetup>;
} {
  const results = new Map<string, WorktreeSetup>();
  return {
    async ensure(worktree) {
      const cached = results.get(worktree);
      if (cached) return cached;
      const result = await setUp(deps, worktree);
      results.set(worktree, result);
      return result;
    },
  };
}

async function setUp(
  deps: WorktreeSetupDeps,
  worktree: string,
): Promise<WorktreeSetup> {
  const { hook } = deps;
  const marker = await markerPath(deps.runner, worktree);
  if ((await markedHook(marker)) === hook) return { status: "succeeded", hook };
  // A marker for another hook no longer holds once this hook starts.
  await fs.rm(marker, { force: true });
  await deps.report(`Worktree setup: running ${hookCommand(hook)}`);
  const limit = deps.timeoutMinutes > 0 ? deps.timeoutMinutes : undefined;
  const timeout =
    limit !== undefined
      ? AbortSignal.timeout(Math.max(1, Math.ceil(limit * 60_000)))
      : undefined;
  const signals = [deps.signal, timeout].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  // Resolve the script in the worktree, so Bash neither reads it as an option
  // nor looks it up on PATH.
  const result = await deps.runner("bash", ["--", resolve(worktree, hook)], {
    cwd: worktree,
    processGroup: true,
    ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
  });
  await appendLog(deps.logPath, worktree, hook, result);
  if (deps.signal?.aborted)
    throw new Error(`Worktree setup stopped: bash ${hook} was aborted`);
  if (result.code === 0) {
    await fs.writeFile(marker, JSON.stringify({ version: 1, hook }) + "\n");
    await deps.report("Worktree setup: done");
    return { status: "succeeded", hook };
  }
  // The runner reports a kill as -1; a real exit code is never a timeout.
  const reason =
    result.code === -1 && timeout?.aborted
      ? `timed out after ${limit} minutes`
      : `exit code ${result.code}`;
  await deps.report(`Worktree setup failed: ${reason}. Log: ${deps.logPath}`);
  return { status: "failed", hook, reason, logPath: deps.logPath };
}

async function markerPath(
  runner: CommandRunner,
  worktree: string,
): Promise<string> {
  const args = ["-C", worktree, "rev-parse", "--git-path", MARKER];
  const result = await runner("git", args);
  if (result.code !== 0)
    throw new Error(
      `git ${args.join(" ")} exited with code ${result.code}: ${result.stderr.trim()}`,
    );
  return resolve(worktree, result.stdout.trim());
}

/** The hook of a valid marker, or undefined when it is absent or corrupt. */
async function markedHook(marker: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await fs.readFile(marker, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const hook = (parsed as { hook?: unknown } | null)?.hook;
    return typeof hook === "string" ? hook : undefined;
  } catch {
    return undefined;
  }
}

async function appendLog(
  logPath: string,
  worktree: string,
  hook: string,
  result: CommandResult,
): Promise<void> {
  await fs.mkdir(dirname(logPath), { recursive: true });
  await fs.appendFile(
    logPath,
    [
      `worktree: ${worktree}`,
      `command: ${hookCommand(hook)}`,
      `exit code: ${result.code}`,
      "--- stdout ---",
      result.stdout,
      "--- stderr ---",
      result.stderr,
      "",
    ].join("\n"),
  );
}
