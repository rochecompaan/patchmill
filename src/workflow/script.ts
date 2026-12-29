import fs from "node:fs/promises";
import { resolve } from "node:path";
import type { CommandRunner } from "../process/command.ts";
import { FIXED_VARIABLES } from "./definition.ts";

export type ScriptResult =
  | { kind: "exited"; code: number; stdout: string; stderr: string }
  | { kind: "timed-out"; minutes: number; stdout: string; stderr: string }
  | { kind: "aborted" };

/** Runs `text` with Bash, without input, in its own process group. */
export async function runScript(input: {
  runner: CommandRunner;
  text: string;
  cwd: string;
  /** The `PATCHMILL_` variables. Only these override the environment. */
  env: Record<string, string>;
  /** 0 means no limit. */
  timeoutMinutes: number;
  signal?: AbortSignal;
}): Promise<ScriptResult> {
  const minutes = input.timeoutMinutes;
  const timeout =
    minutes > 0
      ? AbortSignal.timeout(Math.max(1, Math.ceil(minutes * 60_000)))
      : undefined;
  const signals = [input.signal, timeout].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  // An outer run must not lend its issue or run to this script.
  const inherited: Record<string, string | undefined> = { ...process.env };
  for (const name of FIXED_VARIABLES) delete inherited[`PATCHMILL_${name}`];
  const { code, stdout, stderr } = await input.runner(
    "bash",
    ["-c", "--", input.text],
    {
      cwd: input.cwd,
      env: { ...inherited, ...input.env },
      processGroup: true,
      ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
    },
  );
  if (input.signal?.aborted) return { kind: "aborted" };
  // The runner reports a kill as -1; a real exit code is never a timeout.
  if (code === -1 && timeout?.aborted)
    return { kind: "timed-out", minutes, stdout, stderr };
  return { kind: "exited", code, stdout, stderr };
}

/** The last `NAME=value` line of each name. An empty value is also missing. */
export function readSets(
  names: string[],
  stdout: string,
): { values: Record<string, string>; missing: string[] } {
  const values: Record<string, string> = {};
  for (const line of stdout.split("\n")) {
    const split = line.indexOf("=");
    const name = line.slice(0, Math.max(split, 0));
    if (names.includes(name))
      values[name] = line.slice(split + 1).replace(/\r$/, "");
  }
  return { values, missing: names.filter((name) => !values[name]) };
}

/** Throws when the variable has no value or the folder does not exist. */
export async function resolveCwd(
  cwd: string | undefined,
  repoRoot: string,
  env: Record<string, string>,
): Promise<string> {
  const path = resolve(
    repoRoot,
    (cwd ?? ".").replace(/^\$([A-Z0-9_]+)/, (_match, name: string) => {
      const value = env[name];
      if (!value) throw new Error(`cwd ${cwd}: ${name} has no value`);
      return value;
    }),
  );
  const isFolder = await fs.stat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!isFolder) throw new Error(`cwd ${cwd ?? "."}: ${path} is not a folder`);
  return path;
}
