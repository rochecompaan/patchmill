import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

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

/**
 * Throw when a component of `relative` below `root` is a symbolic link, so a
 * write or a removal there cannot leave `root`. Stop at the first component
 * that does not exist: nothing below it exists either.
 */
export async function assertNoLinkBelow(
  root: string,
  relative: string,
): Promise<void> {
  let path = root;
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue;
    path = join(path, part);
    try {
      if ((await lstat(path)).isSymbolicLink())
        throw new Error(`Refusing to use ${path}: it is a symbolic link.`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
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

/** The files of the entries, as package source and tree path, sorted by path. */
async function plannedFiles(entries: ManagedEntry[]): Promise<ManagedEntry[]> {
  const files: ManagedEntry[] = [];
  async function walk(source: string, path: string): Promise<void> {
    if (!(await stat(source)).isDirectory()) {
      files.push({ source, path });
      return;
    }
    for (const entry of await readdir(source, { withFileTypes: true }))
      await walk(join(source, entry.name), join(path, entry.name));
  }
  for (const { source, path } of entries) await walk(source, path);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Install the entries into `root`/`dir`, then write the manifest. Remove the
 * `retire` paths first, so the old manifest keeps them managed until their
 * removal succeeds. Every path this writes or removes is checked for a
 * symbolic link before the first change; other entries of the tree are left
 * alone.
 */
export async function installManagedTree({
  root,
  dir,
  manifestName,
  sources,
  entries,
  retire = [],
}: {
  root: string;
  dir: string;
  manifestName: string;
  sources: ManagedManifest["sources"];
  entries: ManagedEntry[];
  retire?: string[];
}): Promise<{ written: number; unchanged: number; removed: number }> {
  const destination = join(root, dir);
  const planned = await plannedFiles(entries);
  for (const path of [
    ...planned.map((file) => file.path),
    ...retire,
    manifestName,
  ])
    await assertNoLinkBelow(root, join(dir, path));
  const counts = { written: 0, unchanged: 0, removed: 0 };
  const files: ManagedManifest["files"] = [];
  for (const { source, path } of planned)
    files.push({ path, sha256: (await fileHash(source))! });
  await mkdir(destination, { recursive: true });
  const manifestPath = join(destination, manifestName);
  const old = await readOptional(manifestPath).then((bytes) => {
    try {
      return bytes && (JSON.parse(bytes.toString()) as ManagedManifest);
    } catch {
      return undefined; // Replace an invalid managed manifest.
    }
  });
  const oldFiles = Array.isArray(old?.files) ? old.files : [];
  // Before any change, list every path this run touches: a run that stops
  // part way leaves each file it wrote listed, so the next run finishes it.
  const pending = new Map(oldFiles.map((file) => [file.path, file.sha256]));
  for (const file of files)
    if (!pending.has(file.path)) pending.set(file.path, file.sha256);
  if (pending.size > oldFiles.length)
    await writeAtomic(
      manifestPath,
      manifestText({
        installedAt: new Date().toISOString(),
        sources: old?.sources ?? sources,
        files: [...pending]
          .map(([path, sha256]) => ({ path, sha256 }))
          .sort((x, y) => x.path.localeCompare(y.path)),
      }),
      0o644,
    );
  for (const path of retire) {
    if (await removeManagedFile(destination, path)) counts.removed++;
  }
  for (const { source, path } of planned) {
    const bytes = await readFile(source);
    const to = join(destination, path);
    await mkdir(dirname(to), { recursive: true });
    const current = await readOptional(to);
    const mode = ((await stat(source)).mode & 0o777) | 0o600;
    const modeChanged =
      current !== undefined && ((await stat(to)).mode & 0o777) !== mode;
    if (current?.equals(bytes) && !modeChanged) counts.unchanged++;
    else {
      await writeAtomic(to, bytes, mode);
      counts.written++;
    }
  }
  if (
    old &&
    JSON.stringify(old.sources) === JSON.stringify(sources) &&
    JSON.stringify(old.files) === JSON.stringify(files)
  ) {
    counts.unchanged++;
  } else {
    await writeAtomic(
      manifestPath,
      manifestText({ installedAt: new Date().toISOString(), sources, files }),
      0o644,
    );
    counts.written++;
  }
  return counts;
}

function manifestText(manifest: ManagedManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Write a file as a new inode, then rename it into place. A reader never sees
 * part of the file, a failed write leaves the old file, and no other hard
 * link to the old file changes.
 */
async function writeAtomic(
  path: string,
  bytes: Buffer | string,
  mode: number,
): Promise<void> {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temporary, bytes, { mode, flag: "wx" });
    await chmod(temporary, mode);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** A managed file whose bytes differ from its manifest entry. */
export type ManagedFileChange = { path: string; missing: boolean };

/** The SHA-256 of a file, or undefined when it does not exist. */
export async function fileHash(path: string): Promise<string | undefined> {
  const bytes = await readOptional(path);
  return bytes && createHash("sha256").update(bytes).digest("hex");
}

/**
 * The manifest files that are missing or whose bytes differ. A read error
 * other than a missing file throws, so a file that cannot be read is never
 * taken as missing.
 */
export async function changedManagedFiles(
  destination: string,
  manifest: ManagedManifest,
): Promise<ManagedFileChange[]> {
  const changes: ManagedFileChange[] = [];
  for (const file of manifest.files) {
    const hash = await fileHash(join(destination, file.path));
    if (hash === undefined) changes.push({ path: file.path, missing: true });
    else if (hash !== file.sha256)
      changes.push({ path: file.path, missing: false });
  }
  return changes;
}

export async function editedManagedFiles(
  destination: string,
  manifest: ManagedManifest,
): Promise<string[]> {
  return (await changedManagedFiles(destination, manifest)).map(
    ({ path, missing }) => (missing ? `${path} (missing)` : path),
  );
}

/**
 * Remove a dropped file and any directories it leaves empty. Return false when
 * the file was already gone.
 */
export async function removeManagedFile(
  destination: string,
  path: string,
): Promise<boolean> {
  if (!isSafeRelativePath(path))
    throw new Error(`Refusing to remove ${path}: it is not inside the tree.`);
  await assertNoLinkBelow(destination, path);
  const existed = await lstat(join(destination, path)).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  await rm(join(destination, path), { force: true });
  for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) {
    try {
      await rmdir(join(destination, dir));
    } catch {
      break;
    }
  }
  return existed;
}
