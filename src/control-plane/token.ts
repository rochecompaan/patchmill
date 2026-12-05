import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** `~/.local/state/patchmill`, where the token file and database live. */
export const DEFAULT_STATE_DIR = (env: NodeJS.ProcessEnv = process.env) =>
  join(env.HOME || homedir(), ".local", "state", "patchmill");

export const DEFAULT_TOKEN_PATH = (env: NodeJS.ProcessEnv = process.env) =>
  join(DEFAULT_STATE_DIR(env), "control-plane.token");

async function readToken(path: string): Promise<string | undefined> {
  try {
    const text = (await readFile(path, "utf8")).trim();
    if (!text)
      throw new Error(`The control-plane token file ${path} is empty.`);
    return text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Creates a directory with mode 0700 when it is missing. */
export async function ensurePrivateDir(dir: string): Promise<void> {
  try {
    await stat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }
}

/**
 * The control-plane token: `PATCHMILL_CONTROL_PLANE_TOKEN`, or else the token
 * file. With `create`, which only `serve` uses, a missing file is created.
 */
export async function resolveControlPlaneToken(input: {
  env: NodeJS.ProcessEnv;
  create: boolean;
  path?: string;
}): Promise<string> {
  const fromEnv = input.env.PATCHMILL_CONTROL_PLANE_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const path = input.path ?? DEFAULT_TOKEN_PATH(input.env);
  const existing = await readToken(path);
  if (existing) return existing;
  if (!input.create)
    throw new Error(
      `No control-plane token. Set PATCHMILL_CONTROL_PLANE_TOKEN, or start patchmill serve to create ${path}.`,
    );
  await ensurePrivateDir(dirname(path));
  const token = randomBytes(32).toString("hex");
  try {
    await writeFile(path, `${token}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const raced = await readToken(path);
    if (raced) return raced;
    throw error;
  }
  return token;
}
