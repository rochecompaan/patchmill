// Test helper: writes a small skill pack source tree into a fixture repository.
import { chmod, cp, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MATT_POCOCK_SKILLS,
  PATCHMILL_SKILLS,
  SIMPLE_ENGLISH_SKILLS,
  SUPERPOWERS_SKILLS,
} from "../src/cli/commands/init/skill-installer.ts";

const checkoutRoot = dirname(dirname(fileURLToPath(import.meta.url)));

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Copy both installers from this checkout into `root`, and write fake
 * Patchmill skills, scripts and upstream packages in `node_modules`. The caller
 * writes the root `package.json`.
 */
export async function writeSkillPackSources(root, { superpowers }) {
  await mkdir(join(root, "src/cli/commands/init"), { recursive: true });
  await mkdir(join(root, "src/cli/commands/skills"), { recursive: true });
  for (const path of [
    "src/cli/commands/init/managed-tree.ts",
    "src/cli/commands/init/skill-installer.ts",
    "src/cli/commands/init/workflow-script-installer.ts",
    "src/cli/commands/skills/main.ts",
    "src/package-root.ts",
  ])
    await cp(join(checkoutRoot, path), join(root, path));
  for (const [packRoot, names, version] of [
    [root, PATCHMILL_SKILLS, undefined],
    [join(root, "node_modules/superpowers"), SUPERPOWERS_SKILLS, superpowers],
    [join(root, "node_modules/simple-english"), SIMPLE_ENGLISH_SKILLS, "1.0.0"],
  ]) {
    await mkdir(packRoot, { recursive: true });
    if (version) await writeJson(join(packRoot, "package.json"), { version });
    for (const name of names) {
      const dir = join(packRoot, "skills", name);
      await mkdir(join(dir, "references"), { recursive: true });
      await writeFile(join(dir, "SKILL.md"), `${name} skill\n`);
      await writeFile(join(dir, "references/example.md"), "old resource\n");
    }
  }
  const designRoot = join(root, "node_modules/mattpocock-skills");
  await mkdir(designRoot, { recursive: true });
  await writeJson(join(designRoot, "package.json"), { version: "1.3.2" });
  await writeFile(join(designRoot, "LICENSE"), "MIT fixture license\n");
  for (const name of MATT_POCOCK_SKILLS) {
    const dir = join(designRoot, "skills/engineering", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `${name} skill\n`);
    await writeFile(join(dir, "DEEPENING.md"), "fixture resource\n");
  }
  for (const [path, bytes, mode] of [
    ["github-gh/cleanup", "#!/bin/bash\nexit 0\n", 0o755],
    ["github-gh/has-label", "#!/bin/bash\nexit 1\n", 0o755],
    ["lib/common.sh", "# Shared library\n", 0o644],
  ]) {
    const script = join(root, "workflow-scripts", path);
    await mkdir(dirname(script), { recursive: true });
    await writeFile(script, bytes);
    await chmod(script, mode);
  }
}
