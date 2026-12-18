// Sync and check this repository's installed skills and workflow scripts.
// The installers in the same checkout decide what each tree contains.
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rm,
  rmdir,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SKILL_DIR = ".patchmill/skills";

async function loadTrees(root) {
  const load = (name) =>
    import(pathToFileURL(join(root, `src/cli/commands/init/${name}.ts`)).href);
  const [
    { installSkills, SKILL_PACK_MANIFEST },
    { installWorkflowScripts, WORKFLOW_SCRIPT_DIR, WORKFLOW_SCRIPT_MANIFEST },
  ] = await Promise.all([
    load("skill-installer"),
    load("workflow-script-installer"),
  ]);
  return [
    {
      dir: SKILL_DIR,
      manifestName: SKILL_PACK_MANIFEST,
      install: (repoRoot) =>
        installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot: root }),
    },
    {
      dir: WORKFLOW_SCRIPT_DIR,
      manifestName: WORKFLOW_SCRIPT_MANIFEST,
      install: (repoRoot) =>
        installWorkflowScripts({ repoRoot, packageRoot: root }),
    },
  ];
}

function isMissing(error) {
  return error?.code === "ENOENT";
}

/** List files below `dir` as "/"-separated paths, without the manifest. */
async function listFiles(dir, manifestName) {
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
    .filter((path) => path !== manifestName);
}

async function readTree(dir, manifestName) {
  const tree = new Map();
  for (const path of await listFiles(dir, manifestName)) {
    const file = join(dir, path);
    // The installer never writes a link, so a link is never in sync, even
    // when its target has the right bytes.
    if ((await lstat(file)).isSymbolicLink()) {
      tree.set(path, { link: true });
      continue;
    }
    const [bytes, info] = await Promise.all([readFile(file), stat(file)]);
    tree.set(path, {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      exec: info.mode & 0o111,
    });
  }
  return tree;
}

async function readManifest(dir, manifestName) {
  let value;
  try {
    value = JSON.parse(await readFile(join(dir, manifestName), "utf8"));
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

async function syncTree(root, { dir, manifestName, install }) {
  const { written, unchanged } = await install(root);
  const destination = join(root, dir);
  const manifest = await readManifest(destination, manifestName);
  if (!manifest)
    throw new Error(
      `Invalid manifest at ${join(dir, manifestName)} after sync`,
    );
  const listed = new Set(manifest.files.map((file) => file.path));
  let removed = 0;
  for (const path of await listFiles(destination, manifestName))
    if (!listed.has(path)) {
      await rm(join(destination, path));
      removed++;
    }
  await removeEmptyDirectories(destination);
  return { written, unchanged, removed };
}

/** Refresh both installed trees and return counts by directory. */
export async function syncSkillPack(rootDir) {
  const root = resolve(rootDir);
  const counts = {};
  for (const tree of await loadTrees(root))
    counts[tree.dir] = await syncTree(root, tree);
  return counts;
}

async function treeProblems(root, temporary, { dir, manifestName, install }) {
  await install(temporary);
  const expectedDir = join(temporary, dir);
  const installedDir = join(root, dir);
  const [expected, actual, expectedManifest, installedManifest] =
    await Promise.all([
      readTree(expectedDir, manifestName),
      readTree(installedDir, manifestName),
      readManifest(expectedDir, manifestName),
      readManifest(installedDir, manifestName),
    ]);
  const general = [];
  const byPath = [];
  let parent = root;
  for (const part of dir.split("/")) {
    parent = join(parent, part);
    const info = await lstat(parent).catch(() => undefined);
    if (info?.isSymbolicLink())
      general.push(`symbolic link: ${relative(root, parent)}`);
  }
  for (const [path, want] of expected) {
    const have = actual.get(path);
    if (!have) byPath.push([path, `missing: ${path}`]);
    else if (have.link) byPath.push([path, `symbolic link: ${path}`]);
    else {
      if (have.sha256 !== want.sha256)
        byPath.push([path, `content differs: ${path}`]);
      if (have.exec !== want.exec) byPath.push([path, `mode differs: ${path}`]);
    }
  }
  for (const path of actual.keys())
    if (!expected.has(path))
      byPath.push([path, `not in the manifest: ${path}`]);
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
  return [...general, ...byPath.map(([, line]) => line)].map(
    (line) => `${dir}/: ${line}`,
  );
}

/** Return one line per difference. An empty list means "in sync". */
export async function skillPackProblems(rootDir) {
  const root = resolve(rootDir);
  const temporary = await mkdtemp(join(tmpdir(), "patchmill-skill-pack-"));
  try {
    const problems = [];
    for (const tree of await loadTrees(root))
      problems.push(...(await treeProblems(root, temporary, tree)));
    return problems;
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
      "Installed skills or workflow scripts do not match their sources:",
      ...problems.map((line) => `- ${line}`),
      "Run npm ci and npm run skills:sync, then review the installed tree diffs.",
    ].join("\n"),
  );
}
