import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { installManagedTree, readPackageVersion } from "./managed-tree.ts";

export const WORKFLOW_SCRIPT_DIR = ".patchmill/workflow-scripts";
export const WORKFLOW_SCRIPT_MANIFEST = "patchmill-workflow-scripts.json";

export async function assertWorkflowScriptsInstallable(
  repoRoot: string,
): Promise<void> {
  const destination = join(repoRoot, WORKFLOW_SCRIPT_DIR);
  try {
    const entries = await readdir(destination, { withFileTypes: true });
    if (
      entries.length &&
      !entries.some(
        (entry) => entry.name === WORKFLOW_SCRIPT_MANIFEST && entry.isFile(),
      )
    )
      throw new Error(
        `Refusing to install into non-empty ${destination} without ${WORKFLOW_SCRIPT_MANIFEST}.`,
      );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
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
