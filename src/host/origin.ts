import { CommandFailedError, type CommandRunner } from "../process/command.ts";

type Origin = {
  text: string;
  host?: string | undefined;
  path?: string | undefined;
};

async function readOrigin(
  runner: CommandRunner,
  repoRoot: string,
): Promise<Origin> {
  const args = ["remote", "get-url", "origin"];
  const result = await runner("git", args, { cwd: repoRoot });
  if (result.code !== 0) throw new CommandFailedError("git", args, result);
  const text = result.stdout.trim();
  if (/^(?:https?|ssh):\/\//u.test(text)) {
    try {
      const url = new URL(text);
      if (url.hostname && !url.search && !url.hash)
        return { text, host: url.hostname, path: url.pathname.slice(1) };
    } catch {
      /* Report the same origin error for every unsupported URL. */
    }
    return { text };
  }
  const match = /^(?:[^@\s]+@)?([^:\s/]+):([^\s]+)$/u.exec(text);
  return { text, host: match?.[1], path: match?.[2] };
}

/** Reads origin's owner/repo, the repository issue branches are pushed to. */
export async function originRepository(
  runner: CommandRunner,
  repoRoot: string,
): Promise<string> {
  const origin = await readOrigin(runner, repoRoot);
  const path = origin.path?.replace(/\.git$/u, "");
  if (
    !path ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(path) ||
    path.split("/").some((part) => part === "." || part === "..")
  )
    throw new Error(`Cannot parse origin as owner/repo: ${origin.text}`);
  return path;
}

/** Reads the lowercase host name of origin, without a port or user. */
export async function originHost(
  runner: CommandRunner,
  repoRoot: string,
): Promise<string> {
  const origin = await readOrigin(runner, repoRoot);
  if (!origin.host || !/^[A-Za-z0-9.-]+$/u.test(origin.host))
    throw new Error(`Cannot parse origin host: ${origin.text}`);
  return origin.host.toLowerCase();
}
