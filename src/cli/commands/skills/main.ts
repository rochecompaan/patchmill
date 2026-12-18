import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { findPackageRoot } from "../../../package-root.ts";
import type { CliOutput } from "../../main.ts";
import {
  editedManagedFiles,
  listTreeFiles,
  readManagedManifest,
  removeManagedFile,
  type ManagedManifest,
} from "../init/managed-tree.ts";
import { installSkills, SKILL_PACK_MANIFEST } from "../init/skill-installer.ts";
import {
  assertWorkflowScriptsInstallable,
  installWorkflowScripts,
  WORKFLOW_SCRIPT_DIR,
  WORKFLOW_SCRIPT_MANIFEST,
} from "../init/workflow-script-installer.ts";

const HELP = "Usage: patchmill skills update";
const SKILL_DIR = ".patchmill/skills";

type Options = {
  repoRoot?: string;
  packageRoot?: string;
  output?: CliOutput;
};

async function readManifest(path: string): Promise<ManagedManifest> {
  try {
    const manifest = await readManagedManifest(path);
    if (manifest) return manifest;
  } catch {
    // Report malformed and missing skill manifests the same way.
  }
  throw new Error(
    `No Patchmill skill pack manifest at ${join(SKILL_DIR, SKILL_PACK_MANIFEST)}. Run patchmill init first.`,
  );
}

async function assertUnedited(
  destination: string,
  manifest: ManagedManifest | undefined,
  label: string,
): Promise<void> {
  if (!manifest) return;
  const edited = await editedManagedFiles(destination, manifest);
  if (edited.length) {
    throw new Error(
      [
        `Refusing to update customized project-local ${label}:`,
        ...edited.map((path) => `- ${path}`),
        "Restore or move these files, then rerun patchmill skills update.",
      ].join("\n"),
    );
  }
}

async function pruneDroppedFiles(
  destination: string,
  before: ManagedManifest | undefined,
  keep: (path: string) => boolean,
): Promise<number> {
  const dropped = before?.files.filter((file) => !keep(file.path)) ?? [];
  for (const file of dropped) await removeManagedFile(destination, file.path);
  return dropped.length;
}

export async function main(
  args: string[] = process.argv.slice(2),
  options: Options = {},
): Promise<number> {
  const output = options.output ?? {
    stdout: console.log,
    stderr: console.error,
  };
  if (args.length === 1 && ["--help", "-h", "help"].includes(args[0]!)) {
    output.stdout(HELP);
    return 0;
  }
  if (args.length !== 1 || args[0] !== "update") {
    output.stderr(HELP);
    return 1;
  }
  try {
    const repoRoot = options.repoRoot ?? process.cwd();
    const packageRoot =
      options.packageRoot ??
      findPackageRoot(dirname(fileURLToPath(import.meta.url)));
    await assertWorkflowScriptsInstallable(repoRoot, packageRoot);
    const skills = join(repoRoot, SKILL_DIR);
    const scriptDir = join(repoRoot, WORKFLOW_SCRIPT_DIR);
    const manifestPath = join(skills, SKILL_PACK_MANIFEST);
    const scriptManifestPath = join(scriptDir, WORKFLOW_SCRIPT_MANIFEST);
    const before = await readManifest(manifestPath);
    const scriptsBefore = await readManagedManifest(scriptManifestPath).catch(
      (error: unknown) => {
        throw new Error(
          `Cannot read workflow scripts manifest at ${scriptManifestPath}`,
          { cause: error },
        );
      },
    );
    await assertUnedited(skills, before, "skills");
    await assertUnedited(scriptDir, scriptsBefore, "workflow scripts");

    const counts = await installSkills({
      repoRoot,
      skillDir: SKILL_DIR,
      packageRoot,
    });
    const after = await readManifest(manifestPath);
    const kept = new Set(after.files.map((file) => file.path));
    const removedSkills = await pruneDroppedFiles(skills, before, (path) =>
      kept.has(path),
    );
    // Remove retired scripts before the new manifest replaces the old one,
    // so a failed removal is retried on the next run.
    const packaged = new Set(
      await listTreeFiles(join(packageRoot, "workflow-scripts")),
    );
    const removedScripts = await pruneDroppedFiles(
      scriptDir,
      scriptsBefore,
      (path) => packaged.has(path),
    );
    const scripts = await installWorkflowScripts({ repoRoot, packageRoot });

    const skillsChanged = counts.written > 0 || removedSkills > 0;
    const scriptsChanged = scripts.written > 0 || removedScripts > 0;
    if (skillsChanged)
      output.stdout(
        `Updated Patchmill skill pack ${before.sources.patchmill} -> ${after.sources.patchmill}.`,
      );
    else if (!scriptsChanged)
      output.stdout(
        "Patchmill skill pack and workflow scripts are already up to date.",
      );
    output.stdout(
      `Skills: ${counts.written} written, ${counts.unchanged} unchanged, ${removedSkills} removed`,
    );
    output.stdout(
      `Workflow scripts: ${scripts.written} written, ${scripts.unchanged} unchanged, ${removedScripts} removed`,
    );
    if (skillsChanged || scriptsChanged)
      output.stdout("Run git diff to review changes.");
    return 0;
  } catch (error) {
    output.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
