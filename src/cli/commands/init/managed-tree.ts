import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

export type ManagedManifest = {
  installedAt: string;
  sources: Record<string, string>;
  files: Array<{ path: string; sha256: string }>;
};

type ManagedEntry = { source: string; path: string };

async function readOptional(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** A normalized relative path below the tree root: no `.`, `..`, or empty part. */
export function isSafeRelativePath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith("/") &&
    path
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/** Throw when the tree root or any entry below it is a symbolic link. */
export async function assertNoSymlinks(root: string): Promise<void> {
  try {
    if ((await lstat(root)).isSymbolicLink())
      throw new Error(`Refusing to use ${root}: it is a symbolic link.`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink())
        throw new Error(`Refusing to use ${path}: it is a symbolic link.`);
      if (entry.isDirectory()) await walk(path);
    }
  }
  await walk(root);
}

function isManagedManifest(value: unknown): value is ManagedManifest {
  if (typeof value !== "object" || value === null) return false;
  const { sources, files } = value as Record<string, unknown>;
  return (
    typeof sources === "object" &&
    sources !== null &&
    !Array.isArray(sources) &&
    Array.isArray(files) &&
    files.every(
      (file: unknown) =>
        typeof file === "object" &&
        file !== null &&
        typeof (file as Record<string, unknown>).path === "string" &&
        isSafeRelativePath(String((file as Record<string, unknown>).path)) &&
        typeof (file as Record<string, unknown>).sha256 === "string",
    )
  );
}

/** Read a manifest. Absent is undefined; an invalid manifest throws. */
export async function readManagedManifest(
  path: string,
): Promise<ManagedManifest | undefined> {
  const bytes = await readOptional(path);
  if (!bytes) return undefined;
  const value: unknown = JSON.parse(bytes.toString());
  if (!isManagedManifest(value))
    throw new Error(`Invalid managed manifest at ${path}`);
  return value;
}

/** The relative paths of the files under a directory, sorted. */
export async function listTreeFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(relative: string): Promise<void> {
    const entries = await readdir(join(root, relative), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      const path = relative ? join(relative, entry.name) : entry.name;
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  }
  await walk("");
  return files.sort();
}

export async function readPackageVersion(root: string): Promise<string> {
  return (
    JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      version: string;
    }
  ).version;
}

export async function installManagedTree({
  destination,
  manifestName,
  sources,
  entries,
}: {
  destination: string;
  manifestName: string;
  sources: ManagedManifest["sources"];
  entries: ManagedEntry[];
}): Promise<{ written: number; unchanged: number }> {
  // A link in the tree could send a write outside it.
  await assertNoSymlinks(destination);
  const counts = { written: 0, unchanged: 0 };
  const files: ManagedManifest["files"] = [];
  async function copyFile(source: string, path: string): Promise<void> {
    const bytes = await readFile(source);
    files.push({
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    const to = join(destination, path);
    const old = await readOptional(to);
    const mode = ((await stat(source)).mode & 0o777) | 0o600;
    const modeChanged =
      old !== undefined && ((await stat(to)).mode & 0o777) !== mode;
    if (old?.equals(bytes) && !modeChanged) counts.unchanged++;
    else {
      if (old) await chmod(to, mode);
      if (!old?.equals(bytes)) await writeFile(to, bytes, { mode });
      await chmod(to, mode);
      counts.written++;
    }
  }
  async function copyDirectory(
    source: string,
    relative: string,
  ): Promise<void> {
    await mkdir(join(destination, relative), { recursive: true });
    const entries = await readdir(source, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const from = join(source, entry.name);
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await copyDirectory(from, path);
      else await copyFile(from, path);
    }
  }
  await mkdir(destination, { recursive: true });
  for (const { source, path } of entries) {
    if ((await stat(source)).isDirectory()) await copyDirectory(source, path);
    else {
      await mkdir(join(destination, dirname(path)), { recursive: true });
      await copyFile(source, path);
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const manifestPath = join(destination, manifestName);
  const previous = await readOptional(manifestPath);
  let old: ManagedManifest | undefined;
  try {
    if (previous) old = JSON.parse(previous.toString()) as ManagedManifest;
  } catch {
    // Replace an invalid managed manifest.
  }
  if (
    old &&
    JSON.stringify(old.sources) === JSON.stringify(sources) &&
    JSON.stringify(old.files) === JSON.stringify(files)
  ) {
    counts.unchanged++;
  } else {
    const manifest: ManagedManifest = {
      installedAt: new Date().toISOString(),
      sources,
      files,
    };
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    counts.written++;
  }
  return counts;
}

export async function editedManagedFiles(
  destination: string,
  manifest: ManagedManifest,
): Promise<string[]> {
  const edited: string[] = [];
  for (const file of manifest.files) {
    let bytes: Buffer;
    try {
      bytes = await readFile(join(destination, file.path));
    } catch {
      edited.push(`${file.path} (missing)`);
      continue;
    }
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256)
      edited.push(file.path);
  }
  return edited;
}

// Remove a dropped file and any directories it leaves empty.
export async function removeManagedFile(
  destination: string,
  path: string,
): Promise<void> {
  if (!isSafeRelativePath(path))
    throw new Error(`Refusing to remove ${path}: it is not inside the tree.`);
  await rm(join(destination, path), { force: true });
  for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) {
    try {
      await rmdir(join(destination, dir));
    } catch {
      return;
    }
  }
}
