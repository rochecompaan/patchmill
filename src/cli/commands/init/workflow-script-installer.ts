import { access, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  assertNoSymlinks,
  editedManagedFiles,
  installManagedTree,
  listTreeFiles,
  readManagedManifest,
  readPackageVersion,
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

/**
 * Refuse an install that would overwrite files Patchmill does not own: a
 * non-empty tree without a valid manifest, or a packaged path that exists in
 * the tree but is not in the manifest. Call it before any tree is written.
 */
export async function assertWorkflowScriptsInstallable(
  repoRoot: string,
  packageRoot: string,
): Promise<void> {
  const destination = join(repoRoot, WORKFLOW_SCRIPT_DIR);
  let entries: string[];
  try {
    entries = await readdir(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (entries.length === 0) return;
  await assertNoSymlinks(destination);
  const manifestPath = join(destination, WORKFLOW_SCRIPT_MANIFEST);
  let manifest;
  try {
    manifest = await readManagedManifest(manifestPath);
  } catch (error) {
    throw new Error(
      `Invalid workflow scripts manifest at ${manifestPath}. Move ${destination} aside, then rerun.`,
      { cause: error },
    );
  }
  if (!manifest)
    throw new Error(
      `Refusing to install into non-empty ${destination} without ${WORKFLOW_SCRIPT_MANIFEST}.`,
    );
  // A missing managed file is restored; an edited one is never overwritten.
  const edited = (await editedManagedFiles(destination, manifest)).filter(
    (path) => !path.endsWith(" (missing)"),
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
  for (const path of await listTreeFiles(join(packageRoot, "workflow-scripts")))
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

export async function installWorkflowScripts({
  repoRoot,
  packageRoot,
}: {
  repoRoot: string;
  packageRoot: string;
}): Promise<{ written: number; unchanged: number }> {
  return installManagedTree({
    destination: join(repoRoot, WORKFLOW_SCRIPT_DIR),
    manifestName: WORKFLOW_SCRIPT_MANIFEST,
    sources: { patchmill: await readPackageVersion(packageRoot) },
    entries: [{ source: join(packageRoot, "workflow-scripts"), path: "." }],
  });
}
