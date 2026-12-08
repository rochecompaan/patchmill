// Sync and check this repository's installed skill pack (.patchmill/skills).
// The sources (skills/ and the pinned upstream npm packages) are the source of
// truth. The installer in the same checkout decides what the pack contains.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SKILL_DIR = ".patchmill/skills";
const MANIFEST = "patchmill-skill-pack.json";

async function loadInstaller(root) {
  return import(
    pathToFileURL(join(root, "src/cli/commands/init/skill-installer.ts")).href
  );
}

async function install(root, repoRoot) {
  const { installSkills } = await loadInstaller(root);
  return installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot: root });
}

function isMissing(error) {
  return error?.code === "ENOENT";
}

/** List files below `dir` as "/"-separated paths, without the manifest. */
async function listFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"),
    )
    .filter((path) => path !== MANIFEST);
}

async function readTree(dir) {
  const tree = new Map();
  for (const path of await listFiles(dir)) {
    const file = join(dir, path);
    const [bytes, info] = await Promise.all([readFile(file), stat(file)]);
    tree.set(path, {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      exec: info.mode & 0o111,
    });
  }
  return tree;
}

async function readManifest(dir) {
  let value;
  try {
    value = JSON.parse(await readFile(join(dir, MANIFEST), "utf8"));
  } catch {
    return undefined;
  }
  if (
    !value ||
    typeof value !== "object" ||
    !value.sources ||
    typeof value.sources !== "object" ||
    !Array.isArray(value.files) ||
    !value.files.every(
      (file) =>
        file &&
        typeof file === "object" &&
        typeof file.path === "string" &&
        typeof file.sha256 === "string",
    )
  )
    return undefined;
  return value;
}

async function removeEmptyDirectories(dir, isTop = true) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  for (const entry of entries)
    if (entry.isDirectory())
      await removeEmptyDirectories(join(dir, entry.name), false);
  if (!isTop && (await readdir(dir)).length === 0) await rmdir(dir);
}

/** Refresh <rootDir>/.patchmill/skills from the sources of <rootDir>. */
export async function syncSkillPack(rootDir) {
  const root = resolve(rootDir);
  const { written, unchanged } = await install(root, root);
  const skillDir = join(root, SKILL_DIR);
  const manifest = await readManifest(skillDir);
  if (!manifest) throw new Error(`Invalid skill manifest after sync`);
  const listed = new Set(manifest.files.map((file) => file.path));
  let removed = 0;
  for (const path of await listFiles(skillDir))
    if (!listed.has(path)) {
      await rm(join(skillDir, path));
      removed++;
    }
  await removeEmptyDirectories(skillDir);
  return { written, unchanged, removed };
}

/** Return one line per difference. An empty list means "in sync". */
export async function skillPackProblems(rootDir) {
  const root = resolve(rootDir);
  const temporary = await mkdtemp(join(tmpdir(), "patchmill-skill-pack-"));
  try {
    await install(root, temporary);
    const expectedDir = join(temporary, SKILL_DIR);
    const installedDir = join(root, SKILL_DIR);
    const [expected, actual, expectedManifest, installedManifest] =
      await Promise.all([
        readTree(expectedDir),
        readTree(installedDir),
        readManifest(expectedDir),
        readManifest(installedDir),
      ]);
    const general = [];
    const byPath = [];
    for (const [path, want] of expected) {
      const have = actual.get(path);
      if (!have) byPath.push([path, `missing: ${path}`]);
      else {
        if (have.sha256 !== want.sha256)
          byPath.push([path, `content differs: ${path}`]);
        if (have.exec !== want.exec)
          byPath.push([path, `mode differs: ${path}`]);
      }
    }
    for (const path of actual.keys())
      if (!expected.has(path))
        byPath.push([path, `not in the skill manifest: ${path}`]);
    if (!installedManifest) general.push("manifest is missing or invalid");
    else {
      for (const [key, version] of Object.entries(expectedManifest.sources))
        if (installedManifest.sources[key] !== version)
          general.push(
            `manifest source differs: ${key} ${installedManifest.sources[key]} -> ${version}`,
          );
      const recorded = new Map(
        installedManifest.files.map((file) => [file.path, file.sha256]),
      );
      const wanted = new Set();
      for (const { path, sha256 } of expectedManifest.files) {
        wanted.add(path);
        if (recorded.get(path) !== sha256)
          byPath.push([path, `manifest hash differs: ${path}`]);
      }
      for (const path of recorded.keys())
        if (!wanted.has(path))
          byPath.push([path, `stale manifest entry: ${path}`]);
    }
    byPath.sort(
      ([pathA, lineA], [pathB, lineB]) =>
        pathA.localeCompare(pathB) || lineA.localeCompare(lineB),
    );
    return [...general, ...byPath.map(([, line]) => line)];
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** Throw an Error with the full report when skillPackProblems is not empty. */
export async function assertSkillPackInSync(rootDir) {
  const problems = await skillPackProblems(rootDir);
  if (problems.length === 0) return;
  throw new Error(
    [
      `Installed skill files in ${SKILL_DIR} do not match the skill pack:`,
      ...problems.map((line) => `- ${line}`),
      `Run npm ci and npm run skills:sync, then review git diff -- ${SKILL_DIR}.`,
    ].join("\n"),
  );
}
