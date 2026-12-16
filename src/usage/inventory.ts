import fs from "node:fs/promises";
import { join } from "node:path";
import type { UsageSource } from "./source.ts";

/** The size and modification time of one input of a source. */
export type FileStamp =
  | { path: string; size: number; mtimeMs: number }
  /** A named child file that is gone. */
  | { path: string; missing: true };

export type StatFn = (
  path: string,
) => Promise<{ size: number; mtimeMs: number }>;

export const defaultStat: StatFn = (path) => fs.stat(path);

/** The files in a source directory that recording reads, apart from sessions. */
export const SOURCE_FILES = [
  "history.jsonl",
  "result.json",
  "retro.json",
  "source.json",
];

export type SessionFolder = { entry: string; dir: string };

function isNumber(name: string): boolean {
  return /^\d+$/u.test(name);
}

/**
 * The session folders of a source: `sessions/<n>/`, or `sessions/` for a
 * Retro. Throws when `sessions/` exists and cannot be read.
 */
export async function sessionFolders(
  source: UsageSource,
): Promise<SessionFolder[]> {
  const sessions = join(source.dir, "sessions");
  if (source.kind === "retro") {
    try {
      await fs.access(sessions);
    } catch {
      return [];
    }
    return [{ entry: "sessions", dir: sessions }];
  }
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(sessions, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isDirectory() && isNumber(entry.name))
    .sort((a, b) => Number(a.name) - Number(b.name))
    .map((entry) => ({
      entry: `sessions/${entry.name}`,
      dir: join(sessions, entry.name),
    }));
}

/** The top-level file names of a folder, sorted. Throws when it cannot be read. */
export async function folderFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** The Console folder whose notices an interactive planning launch can use. */
export function consoleDir(source: UsageSource): string {
  return join(source.dir, "..", "console");
}

/**
 * The top-level `*.jsonl` files of the issue's Console folder. A missing
 * folder has none; any other listing failure throws.
 */
export async function consoleFiles(source: UsageSource): Promise<string[]> {
  try {
    return (await folderFiles(consoleDir(source)))
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => join(consoleDir(source), name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function stamp(
  path: string,
  stat: StatFn = defaultStat,
): Promise<FileStamp> {
  try {
    const { size, mtimeMs } = await stat(path);
    return { path, size, mtimeMs };
  } catch {
    return { path, missing: true };
  }
}

/**
 * The inputs of a source now. It lists the source files and session folders
 * again, and stats every path of the previous inventory, so that a new,
 * changed, missing, or restored file differs. It is undefined when a folder
 * cannot be listed, because then a new file could be missed.
 */
export async function currentInventory(
  source: UsageSource,
  previous: readonly FileStamp[],
): Promise<FileStamp[] | undefined> {
  const paths = new Set(previous.map((entry) => entry.path));
  for (const name of SOURCE_FILES) {
    const path = join(source.dir, name);
    if (!("missing" in (await stamp(path)))) paths.add(path);
  }
  try {
    for (const folder of await sessionFolders(source))
      for (const name of await folderFiles(folder.dir))
        paths.add(join(folder.dir, name));
  } catch {
    return undefined;
  }
  const console = consoleDir(source);
  if (
    previous.some(
      (entry) => entry.path === console || entry.path.startsWith(`${console}/`),
    )
  )
    try {
      for (const path of await consoleFiles(source)) paths.add(path);
    } catch {
      return undefined;
    }
  const stamps: FileStamp[] = [];
  for (const path of paths) stamps.push(await stamp(path));
  return sortInventory(stamps);
}

export function sortInventory(stamps: Iterable<FileStamp>): FileStamp[] {
  return [...stamps].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

export function sameInventory(
  a: readonly FileStamp[],
  b: readonly FileStamp[],
): boolean {
  return JSON.stringify(sortInventory(a)) === JSON.stringify(sortInventory(b));
}
