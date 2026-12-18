import { access } from "node:fs/promises";
import { join } from "node:path";
import {
  assertNoLinkBelow,
  editedManagedFiles,
  installManagedTree,
  listTreeFiles,
  readManagedManifest,
  readPackageVersion,
  type ManagedManifest,
} from "./managed-tree.ts";

export const WORKFLOW_SCRIPT_DIR = ".patchmill/workflow-scripts";
export const WORKFLOW_SCRIPT_MANIFEST = "patchmill-workflow-scripts.json";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** The installed manifest, or undefined when the tree has none. */
async function installedManifest(
  repoRoot: string,
): Promise<ManagedManifest | undefined> {
  const manifestPath = join(
    repoRoot,
    WORKFLOW_SCRIPT_DIR,
    WORKFLOW_SCRIPT_MANIFEST,
  );
  try {
    return await readManagedManifest(manifestPath);
  } catch (error) {
    throw new Error(
      `Invalid workflow scripts manifest at ${manifestPath}. Move ${join(repoRoot, WORKFLOW_SCRIPT_DIR)} aside, then rerun.`,
      { cause: error },
    );
  }
}

/** The installed scripts that the package no longer has. */
function retiredPaths(
  manifest: ManagedManifest | undefined,
  packaged: Set<string>,
): string[] {
  return (manifest?.files ?? [])
    .map((file) => file.path)
    .filter((path) => !packaged.has(path));
}

/**
 * Refuse an install that would overwrite or remove files Patchmill does not
 * own: a symbolic link on a path the install touches, a non-empty tree without
 * a valid manifest, an edited managed file, or a packaged path that exists in
 * the tree but is not in the manifest. A missing packaged script is restored
 * when `restoreMissing` is true and refused otherwise; a missing retired script
 * is already removed. Call it before any tree is written.
 */
export async function assertWorkflowScriptsInstallable(
  repoRoot: string,
  packageRoot: string,
  { restoreMissing = true }: { restoreMissing?: boolean } = {},
): Promise<void> {
  const destination = join(repoRoot, WORKFLOW_SCRIPT_DIR);
  const packagedList = await listTreeFiles(
    join(packageRoot, "workflow-scripts"),
  );
  const packaged = new Set(packagedList);
  await assertNoLinkBelow(
    repoRoot,
    join(WORKFLOW_SCRIPT_DIR, WORKFLOW_SCRIPT_MANIFEST),
  );
  for (const path of packagedList)
    await assertNoLinkBelow(repoRoot, join(WORKFLOW_SCRIPT_DIR, path));
  if (
    !(await exists(destination)) ||
    (await listTreeFiles(destination)).length === 0
  )
    return;
  const manifest = await installedManifest(repoRoot);
  if (!manifest)
    throw new Error(
      `Refusing to install into non-empty ${destination} without ${WORKFLOW_SCRIPT_MANIFEST}.`,
    );
  for (const file of manifest.files)
    await assertNoLinkBelow(repoRoot, join(WORKFLOW_SCRIPT_DIR, file.path));
  const edited = (await editedManagedFiles(destination, manifest)).filter(
    (entry) => {
      if (!entry.endsWith(" (missing)")) return true;
      const path = entry.slice(0, -" (missing)".length);
      return packaged.has(path) && !restoreMissing;
    },
  );
  if (edited.length)
    throw new Error(
      [
        "Refusing to overwrite edited workflow scripts:",
        ...edited.map((path) => `- ${path}`),
        "Restore or move these files, then rerun.",
      ].join("\n"),
    );
  const managed = new Set(manifest.files.map((file) => file.path));
  const unmanaged: string[] = [];
  for (const path of packagedList)
    if (!managed.has(path) && (await exists(join(destination, path))))
      unmanaged.push(path);
  if (unmanaged.length)
    throw new Error(
      [
        `Refusing to overwrite workflow scripts that ${WORKFLOW_SCRIPT_MANIFEST} does not list:`,
        ...unmanaged.map((path) => `- ${path}`),
        "Move these files, then rerun.",
      ].join("\n"),
    );
}

/**
 * Install the packaged workflow scripts and remove the ones the package
 * retired. The new manifest is written last, so a retirement that fails part
 * way is finished by the next run.
 */
export async function installWorkflowScripts({
  repoRoot,
  packageRoot,
}: {
  repoRoot: string;
  packageRoot: string;
}): Promise<{ written: number; unchanged: number; removed: number }> {
  const source = join(packageRoot, "workflow-scripts");
  const packaged = new Set(await listTreeFiles(source));
  return installManagedTree({
    root: repoRoot,
    dir: WORKFLOW_SCRIPT_DIR,
    manifestName: WORKFLOW_SCRIPT_MANIFEST,
    sources: { patchmill: await readPackageVersion(packageRoot) },
    entries: [{ source, path: "." }],
    retire: retiredPaths(await installedManifest(repoRoot), packaged),
  });
}
