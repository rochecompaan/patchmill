import assert from "node:assert/strict";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { writeSkillPackSources } from "./skill-pack-fixture.mjs";
import {
  assertSkillPackInSync,
  skillPackProblems,
  syncSkillPack,
} from "./skill-pack-lib.mjs";
import { snapshotTrackedPaths } from "./tracked-files.mjs";

const manifestPath = (root) =>
  join(root, ".patchmill/skills/patchmill-skill-pack.json");
const installed = (root, path) => join(root, ".patchmill/skills", path);

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-skill-pack-"));
  try {
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ type: "module", version: "0.1.0" })}\n`,
    );
    await writeSkillPackSources(root, { superpowers: "6.0.3" });
    await syncSkillPack(root);
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function damageInstalledFiles(root) {
  await writeFile(installed(root, "brainstorming/SKILL.md"), "edited\n");
  await rm(installed(root, "writing-plans/references/example.md"));
  await mkdir(installed(root, "brainstorming/extra"), { recursive: true });
  await writeFile(installed(root, "brainstorming/extra/stray.md"), "stray\n");
}

test("sync installs a pack that the check accepts", () =>
  withFixture(async (root) => {
    assert.deepEqual(await skillPackProblems(root), []);
    const manifest = await readFile(manifestPath(root));
    const result = (await syncSkillPack(root))[".patchmill/skills"];
    assert.equal(result.written, 0);
    assert.equal(result.removed, 0);
    assert.ok(result.unchanged > 0);
    assert.deepEqual(await readFile(manifestPath(root)), manifest);
  }));

test("check reports edited, missing and extra installed files", () =>
  withFixture(async (root) => {
    await damageInstalledFiles(root);
    assert.deepEqual(await skillPackProblems(root), [
      ".patchmill/skills/: not in the manifest: brainstorming/extra/stray.md",
      ".patchmill/skills/: content differs: brainstorming/SKILL.md",
      ".patchmill/skills/: missing: writing-plans/references/example.md",
    ]);
    const result = (await syncSkillPack(root))[".patchmill/skills"];
    assert.equal(result.removed, 1);
    assert.deepEqual(await skillPackProblems(root), []);
    assert.equal(await exists(installed(root, "brainstorming/extra")), false);
    assert.equal(await exists(installed(root, "brainstorming")), true);
  }));

test("sync never removes the skill directory itself", () =>
  withFixture(async (root) => {
    await mkdir(installed(root, "orphan/deep"), { recursive: true });
    await writeFile(installed(root, "orphan/deep/file.md"), "orphan\n");
    const result = (await syncSkillPack(root))[".patchmill/skills"];
    assert.equal(result.removed, 1);
    assert.equal(await exists(installed(root, "orphan")), false);
    assert.equal(await exists(join(root, ".patchmill/skills")), true);
    assert.deepEqual(await skillPackProblems(root), []);
  }));

test("check reports a source edit without a sync", () =>
  withFixture(async (root) => {
    await writeFile(join(root, "skills/patchmill-label/SKILL.md"), "changed\n");
    assert.deepEqual(await skillPackProblems(root), [
      ".patchmill/skills/: content differs: patchmill-label/SKILL.md",
      ".patchmill/skills/: manifest hash differs: patchmill-label/SKILL.md",
    ]);
  }));

test("check reports manifest drift", () =>
  withFixture(async (root) => {
    const original = await readFile(manifestPath(root), "utf8");
    const changed = JSON.parse(original);
    const path = changed.files[0].path;
    changed.files[0].sha256 = "0";
    await writeFile(manifestPath(root), JSON.stringify(changed));
    assert.deepEqual(await skillPackProblems(root), [
      `.patchmill/skills/: manifest hash differs: ${path}`,
    ]);

    const extended = JSON.parse(original);
    extended.files.push({ path: "gone.md", sha256: "0" });
    await writeFile(manifestPath(root), JSON.stringify(extended));
    assert.deepEqual(await skillPackProblems(root), [
      ".patchmill/skills/: stale manifest entry: gone.md",
    ]);

    for (const text of ["{", "null", "{}"]) {
      await writeFile(manifestPath(root), text);
      assert.deepEqual(await skillPackProblems(root), [
        ".patchmill/skills/: manifest is missing or invalid",
      ]);
    }
    await rm(manifestPath(root));
    assert.deepEqual(await skillPackProblems(root), [
      ".patchmill/skills/: manifest is missing or invalid",
    ]);
  }));

test("check reports a changed source version", () =>
  withFixture(async (root) => {
    await writeFile(
      join(root, "node_modules/superpowers/package.json"),
      `${JSON.stringify({ version: "6.2.0" })}\n`,
    );
    assert.ok(
      (await skillPackProblems(root)).includes(
        ".patchmill/skills/: manifest source differs: superpowers 6.0.3 -> 6.2.0",
      ),
    );
  }));

test("check reports a changed executable bit", () =>
  withFixture(async (root) => {
    await chmod(installed(root, "brainstorming/SKILL.md"), 0o755);
    assert.deepEqual(await skillPackProblems(root), [
      ".patchmill/skills/: mode differs: brainstorming/SKILL.md",
    ]);
  }));

test("check does not write to the repository", () =>
  withFixture(async (root) => {
    await damageInstalledFiles(root);
    const before = await snapshotTrackedPaths(root, ["."]);
    await skillPackProblems(root);
    assert.deepEqual(await snapshotTrackedPaths(root, ["."]), before);
  }));

test("a relative root works", () =>
  withFixture(async (root) => {
    const cwdEntries = await readdir(process.cwd());
    const rootEntries = await readdir(root);
    const relativeRoot = relative(process.cwd(), root);
    await writeFile(installed(root, "brainstorming/SKILL.md"), "edited\n");
    assert.deepEqual(await skillPackProblems(relativeRoot), [
      ".patchmill/skills/: content differs: brainstorming/SKILL.md",
    ]);
    await syncSkillPack(relativeRoot);
    assert.deepEqual(await skillPackProblems(relativeRoot), []);
    assert.deepEqual(await readdir(process.cwd()), cwdEntries);
    assert.deepEqual(await readdir(root), rootEntries);
    assert.equal(await exists(join(root, "home")), false);
  }));

test("assertSkillPackInSync throws the full report", () =>
  withFixture(async (root) => {
    await assertSkillPackInSync(root);
    await writeFile(installed(root, "brainstorming/SKILL.md"), "edited\n");
    await assert.rejects(assertSkillPackInSync(root), {
      message: [
        "Installed skills or workflow scripts do not match their sources:",
        "- .patchmill/skills/: content differs: brainstorming/SKILL.md",
        "Run npm ci and npm run skills:sync, then review the installed tree diffs.",
      ].join("\n"),
    });
  }));

test("check names the workflow scripts tree with edited, missing and non-executable scripts", () =>
  withFixture(async (root) => {
    const directory = join(root, ".patchmill/workflow-scripts");
    await writeFile(join(directory, "github-gh/cleanup"), "edited\n");
    await rm(join(directory, "lib/common.sh"));
    await chmod(join(directory, "github-gh/has-label"), 0o644);
    const problems = await skillPackProblems(root);
    assert.deepEqual(problems, [
      ".patchmill/workflow-scripts/: content differs: github-gh/cleanup",
      ".patchmill/workflow-scripts/: mode differs: github-gh/has-label",
      ".patchmill/workflow-scripts/: missing: lib/common.sh",
    ]);
    await syncSkillPack(root);
    assert.deepEqual(await skillPackProblems(root), []);
  }));

test("check reports a managed script that is a symbolic link (R5-6)", () =>
  withFixture(async (root) => {
    const directory = join(root, ".patchmill/workflow-scripts");
    const script = join(directory, "github-gh/cleanup");
    const target = join(root, "cleanup-copy");
    await copyFile(script, target);
    await chmod(target, (await stat(script)).mode & 0o777);
    await rm(script);
    await symlink(target, script);
    assert.deepEqual(await skillPackProblems(root), [
      ".patchmill/workflow-scripts/: symbolic link: github-gh/cleanup",
    ]);
  }));

test("check reports a manifest that is a symbolic link (R6-5)", () =>
  withFixture(async (root) => {
    const manifest = join(
      root,
      ".patchmill/workflow-scripts/patchmill-workflow-scripts.json",
    );
    const target = join(root, "manifest-copy.json");
    await copyFile(manifest, target);
    await rm(manifest);
    await symlink(target, manifest);
    assert.deepEqual(await skillPackProblems(root), [
      ".patchmill/workflow-scripts/: symbolic link: .patchmill/workflow-scripts/patchmill-workflow-scripts.json",
    ]);
  }));
