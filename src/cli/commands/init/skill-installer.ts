import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { installManagedTree, readPackageVersion } from "./managed-tree.ts";

export const PATCHMILL_SKILLS = [
  "patchmill-issue-triage",
  "patchmill-issue-selection",
  "patchmill-planning",
  "patchmill-implementation",
  "pr-review-loop",
  "patchmill-retro",
  "patchmill-visual-evidence",
  "patchmill-system-design-page",
  "patchmill-frontend-review",
  "frontend-design",
  "show-me",
  "module-size",
  "patchmill-cleanup",
  "patchmill-label",
  "patchmill-plan",
];
export const SUPERPOWERS_SKILLS = [
  "brainstorming",
  "writing-plans",
  "executing-plans",
  "subagent-driven-development",
  "dispatching-parallel-agents",
  "test-driven-development",
  "systematic-debugging",
  "verification-before-completion",
  "requesting-code-review",
  "receiving-code-review",
  "using-git-worktrees",
  "finishing-a-development-branch",
  "using-superpowers",
];
export const SIMPLE_ENGLISH_SKILLS = ["simple-english"];
export const MATT_POCOCK_SKILLS = ["domain-modeling", "codebase-design"];
export const SKILL_PACK_MANIFEST = "patchmill-skill-pack.json";

export async function installSkills(options: {
  repoRoot: string;
  skillDir: string;
  packageRoot: string;
}): Promise<{ written: number; unchanged: number }> {
  const { repoRoot, skillDir, packageRoot } = options;
  const require = createRequire(join(packageRoot, "package.json"));
  const superpowers = dirname(require.resolve("superpowers/package.json"));
  const simpleEnglish = dirname(require.resolve("simple-english/package.json"));
  const mattPocock = dirname(require.resolve("mattpocock-skills/package.json"));
  const entries: Array<{ source: string; path: string }> = [];
  for (const [root, names] of [
    [packageRoot, PATCHMILL_SKILLS],
    [superpowers, SUPERPOWERS_SKILLS],
    [simpleEnglish, SIMPLE_ENGLISH_SKILLS],
  ] as const) {
    for (const name of names)
      entries.push({ source: join(root, "skills", name), path: name });
  }
  for (const name of MATT_POCOCK_SKILLS) {
    entries.push(
      { source: join(mattPocock, "skills/engineering", name), path: name },
      { source: join(mattPocock, "LICENSE"), path: join(name, "LICENSE") },
    );
  }
  const sources = {
    patchmill: await readPackageVersion(packageRoot),
    superpowers: await readPackageVersion(superpowers),
    simpleEnglish: await readPackageVersion(simpleEnglish),
    mattPocock: await readPackageVersion(mattPocock),
  };
  const { written, unchanged } = await installManagedTree({
    root: repoRoot,
    dir: skillDir,
    manifestName: SKILL_PACK_MANIFEST,
    sources,
    entries,
  });
  return { written, unchanged };
}
