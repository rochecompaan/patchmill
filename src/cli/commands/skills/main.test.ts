import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { installSkills } from "../init/skill-installer.ts";
import { main } from "./main.ts";

const SKILL_DIR = ".patchmill/skills";
const SCRIPT = "github-gh/cleanup";
const SCRIPT_BYTES = "#!/bin/bash\nexit 0\n";

async function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const repoRoot = await mkdtemp(join(tmpdir(), "patchmill-skills-update-"));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const packageRoot = join(repoRoot, "package");
  const sourceScripts = join(packageRoot, "workflow-scripts");
  await mkdir(join(sourceScripts, "github-gh"), { recursive: true });
  await writeFile(join(sourceScripts, SCRIPT), SCRIPT_BYTES, { mode: 0o755 });
  await writeFile(
    join(packageRoot, "package.json"),
    await readFile(join(process.cwd(), "package.json")),
  );
  for (const dir of ["skills", "node_modules"])
    await symlink(join(process.cwd(), dir), join(packageRoot, dir), "dir");
  const lines: string[] = [];
  const errors: string[] = [];
  const run = (args = ["update"]) =>
    main(args, {
      repoRoot,
      packageRoot,
      output: { stdout: (l) => lines.push(l), stderr: (l) => errors.push(l) },
    });
  return {
    repoRoot,
    packageRoot,
    lines,
    errors,
    run,
    skills: join(repoRoot, SKILL_DIR),
    scripts: join(repoRoot, ".patchmill/workflow-scripts"),
    sourceScripts,
  };
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

test("refuses to update before patchmill init installed the pack", async (t) => {
  const { run, errors } = await setup(t);
  assert.equal(await run(), 1);
  assert.match(errors.join("\n"), /patchmill init/);
});

test("refuses to overwrite edited or missing managed files", async (t) => {
  const { repoRoot, run, errors, skills } = await setup(t);
  await installSkills({
    repoRoot,
    skillDir: SKILL_DIR,
    packageRoot: process.cwd(),
  });
  const edited = join(skills, "patchmill-planning/SKILL.md");
  await writeFile(edited, "local edit\n");
  await rm(join(skills, "module-size/SKILL.md"));
  assert.equal(await run(), 1);
  const message = errors.join("\n");
  assert.match(message, /patchmill-planning\/SKILL\.md/);
  assert.match(message, /module-size\/SKILL\.md \(missing\)/);
  assert.equal(await readFile(edited, "utf8"), "local edit\n");
});

test("updates the pack and removes files dropped from it", async (t) => {
  const { repoRoot, run, lines, skills } = await setup(t);
  await installSkills({
    repoRoot,
    skillDir: SKILL_DIR,
    packageRoot: process.cwd(),
  });
  const manifestPath = join(skills, "patchmill-skill-pack.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const obsolete = "retired-skill/SKILL.md";
  const bytes = "retired\n";
  await mkdir(join(skills, "retired-skill"));
  await writeFile(join(skills, obsolete), bytes);
  manifest.files.push({
    path: obsolete,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  manifest.sources.patchmill = "0.0.1";
  await writeFile(manifestPath, JSON.stringify(manifest));

  assert.equal(await run(), 0);
  assert.equal(await exists(join(skills, obsolete)), false);
  assert.equal(await exists(join(skills, "retired-skill")), false);
  const output = lines.join("\n");
  assert.match(output, /0\.0\.1 -> /);
  assert.match(output, /1 removed/);
  const updated = JSON.parse(await readFile(manifestPath, "utf8"));
  assert.ok(!updated.files.some((f: { path: string }) => f.path === obsolete));
});

test("reports an unchanged pack as up to date", async (t) => {
  const { repoRoot, packageRoot, run, lines } = await setup(t);
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  assert.equal(await run(), 0);
  lines.length = 0;
  assert.equal(await run(), 0);
  assert.match(lines.join("\n"), /already up to date/);
});

test("upgrades a prior pack to complete design skills", async (t) => {
  const { repoRoot, run, skills } = await setup(t);
  await installSkills({
    repoRoot,
    skillDir: SKILL_DIR,
    packageRoot: process.cwd(),
  });
  const manifestPath = join(skills, "patchmill-skill-pack.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  for (const name of ["domain-modeling", "codebase-design"]) {
    await rm(join(skills, name), { recursive: true, force: true });
    manifest.files = manifest.files.filter(
      (file: { path: string }) => !file.path.startsWith(`${name}/`),
    );
  }
  delete manifest.sources.mattPocock;
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(join(skills, "user-note.txt"), "keep\n");
  assert.equal(await run(), 0);
  for (const path of [
    "domain-modeling/SKILL.md",
    "domain-modeling/LICENSE",
    "codebase-design/DEEPENING.md",
    "codebase-design/LICENSE",
  ])
    assert.equal(await exists(join(skills, path)), true, path);
  assert.equal(await readFile(join(skills, "user-note.txt"), "utf8"), "keep\n");
});

test("protects customized design resources during update", async (t) => {
  const { repoRoot, run, skills, errors } = await setup(t);
  await installSkills({
    repoRoot,
    skillDir: SKILL_DIR,
    packageRoot: process.cwd(),
  });
  const manifestPath = join(skills, "patchmill-skill-pack.json");
  const before = await readFile(manifestPath, "utf8");
  await writeFile(join(skills, "codebase-design/DEEPENING.md"), "local edit\n");
  await rm(join(skills, "domain-modeling/LICENSE"));
  assert.equal(await run(), 1);
  assert.match(errors.join("\n"), /codebase-design\/DEEPENING.md/);
  assert.match(errors.join("\n"), /domain-modeling\/LICENSE/);
  assert.equal(
    await readFile(join(skills, "codebase-design/DEEPENING.md"), "utf8"),
    "local edit\n",
  );
  assert.equal(await readFile(manifestPath, "utf8"), before);
});

test("upgrades a prior pack with complete show-me resources and stable hashes", async (t) => {
  const { repoRoot, run, skills, lines } = await setup(t);
  await installSkills({
    repoRoot,
    skillDir: SKILL_DIR,
    packageRoot: process.cwd(),
  });
  const manifestPath = join(skills, "patchmill-skill-pack.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  await rm(join(skills, "show-me"), { recursive: true, force: true });
  manifest.files = manifest.files.filter(
    (file: { path: string }) => !file.path.startsWith("show-me/"),
  );
  await writeFile(manifestPath, JSON.stringify(manifest));
  await writeFile(join(skills, "user-note.txt"), "keep\n");
  assert.equal(await run(), 0);
  const updatedBytes = await readFile(manifestPath, "utf8");
  const updated = JSON.parse(updatedBytes);
  for (const path of [
    "show-me/SKILL.md",
    "show-me/agents/openai.yaml",
    "show-me/LICENSE",
  ]) {
    const bytes = await readFile(join(skills, path));
    assert.equal(
      updated.files.find((file: { path: string }) => file.path === path)
        ?.sha256,
      createHash("sha256").update(bytes).digest("hex"),
    );
  }
  assert.equal(await readFile(join(skills, "user-note.txt"), "utf8"), "keep\n");
  lines.length = 0;
  assert.equal(await run(), 0);
  assert.match(lines.join("\n"), /already up to date/);
  assert.equal(await readFile(manifestPath, "utf8"), updatedBytes);
});

test("protects edited show-me guidance and a missing license during update", async (t) => {
  const { repoRoot, run, skills, errors } = await setup(t);
  await installSkills({
    repoRoot,
    skillDir: SKILL_DIR,
    packageRoot: process.cwd(),
  });
  const manifestPath = join(skills, "patchmill-skill-pack.json");
  const before = await readFile(manifestPath, "utf8");
  await writeFile(
    join(skills, "show-me/SKILL.md"),
    "local conceptual guidance\n",
  );
  await rm(join(skills, "show-me/LICENSE"));
  assert.equal(await run(), 1);
  assert.match(errors.join("\n"), /show-me\/SKILL\.md/);
  assert.match(errors.join("\n"), /show-me\/LICENSE \(missing\)/);
  assert.equal(
    await readFile(join(skills, "show-me/SKILL.md"), "utf8"),
    "local conceptual guidance\n",
  );
  assert.equal(await exists(join(skills, "show-me/LICENSE")), false);
  assert.equal(await readFile(manifestPath, "utf8"), before);
});

test("rejects unknown subcommands", async (t) => {
  const { run, errors } = await setup(t);
  assert.equal(await run(["upgrade"]), 1);
  assert.match(errors.join("\n"), /Usage: patchmill skills update/);
});

test("installs absent workflow scripts, removes a dropped script, and summarizes both trees", async (t) => {
  const { repoRoot, packageRoot, run, lines, scripts, sourceScripts } =
    await setup(t);
  const dropped = "github-gh/retired";
  await writeFile(join(sourceScripts, dropped), SCRIPT_BYTES, { mode: 0o755 });
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  assert.equal(await exists(scripts), false);
  assert.equal(await run(), 0);
  assert.equal(await readFile(join(scripts, SCRIPT), "utf8"), SCRIPT_BYTES);
  assert.equal(await readFile(join(scripts, dropped), "utf8"), SCRIPT_BYTES);
  await rm(join(sourceScripts, dropped));
  lines.length = 0;
  assert.equal(await run(), 0);
  assert.equal(await exists(join(scripts, dropped)), false);
  const manifest = JSON.parse(
    await readFile(join(scripts, "patchmill-workflow-scripts.json"), "utf8"),
  );
  assert.deepEqual(
    manifest.files.map((file: { path: string }) => file.path),
    [SCRIPT],
  );
  assert.equal(lines.filter((line) => line.startsWith("Skills:")).length, 1);
  assert.deepEqual(
    lines.filter((line) => line.startsWith("Workflow scripts:")),
    ["Workflow scripts: 1 written, 1 unchanged, 1 removed"],
  );
});

for (const missing of [false, true]) {
  test(`refuses a ${missing ? "missing" : "locally edited"} managed script`, async (t) => {
    const { repoRoot, packageRoot, run, errors, scripts } = await setup(t);
    await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
    assert.equal(await run(), 0);
    const script = join(scripts, SCRIPT);
    if (missing) await rm(script);
    else await writeFile(script, "local edit\n");
    assert.equal(await run(), 1);
    assert.match(errors.join("\n"), /github-gh\/cleanup/);
    if (missing) assert.match(errors.join("\n"), /cleanup \(missing\)/);
    else assert.equal(await readFile(script, "utf8"), "local edit\n");
  });
}

test("refuses unmanaged workflow scripts before updating the skill pack", async (t) => {
  const { repoRoot, packageRoot, run, errors, skills, scripts } =
    await setup(t);
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  const manifestPath = join(skills, "patchmill-skill-pack.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.sources.patchmill = "0.0.1";
  const originalManifest = JSON.stringify(manifest);
  await writeFile(manifestPath, originalManifest);
  await mkdir(join(scripts, "github-gh"), { recursive: true });
  const local = join(scripts, SCRIPT);
  await writeFile(local, "local bytes\n");
  assert.equal(await run(), 1);
  assert.match(errors.join("\n"), /\.patchmill\/workflow-scripts/);
  assert.equal(await readFile(local, "utf8"), "local bytes\n");
  assert.equal(await readFile(manifestPath, "utf8"), originalManifest);
});

for (const [name, text] of [
  ["null", "null"],
  ["invalid JSON", "{"],
  ["a files field that is not a list", '{"sources":{},"files":{}}'],
] as const) {
  test(`refuses a workflow scripts manifest with ${name} before any write (R1-3)`, async (t) => {
    const { repoRoot, packageRoot, run, errors, skills, scripts } =
      await setup(t);
    await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
    const manifestPath = join(skills, "patchmill-skill-pack.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.sources.patchmill = "0.0.1";
    const originalManifest = JSON.stringify(manifest);
    await writeFile(manifestPath, originalManifest);
    await mkdir(join(scripts, "github-gh"), { recursive: true });
    await writeFile(join(scripts, "patchmill-workflow-scripts.json"), text);
    const local = join(scripts, SCRIPT);
    await writeFile(local, "local bytes\n");
    assert.equal(await run(), 1);
    assert.match(errors.join("\n"), /workflow scripts manifest/);
    assert.equal(await readFile(local, "utf8"), "local bytes\n");
    assert.equal(await readFile(manifestPath, "utf8"), originalManifest);
  });
}

test("keeps a retired script managed until its removal succeeds (R2-7)", async (t) => {
  const { repoRoot, packageRoot, run, scripts, sourceScripts } = await setup(t);
  const dropped = "github-gh/retired";
  await writeFile(join(sourceScripts, dropped), SCRIPT_BYTES, { mode: 0o755 });
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  assert.equal(await run(), 0);
  await rm(join(sourceScripts, dropped));
  const parent = join(scripts, "github-gh");
  await chmod(parent, 0o555);
  t.after(() => chmod(parent, 0o755).catch(() => {}));
  assert.equal(await run(), 1);
  await chmod(parent, 0o755);
  assert.equal(await run(), 0);
  assert.equal(await exists(join(scripts, dropped)), false);
});

test("finishes a retirement that failed part way (R4-5)", async (t) => {
  const { repoRoot, packageRoot, run, scripts, sourceScripts } = await setup(t);
  const first = "forgejo-tea/retired";
  const second = "github-gh/retired";
  await mkdir(join(sourceScripts, "forgejo-tea"), { recursive: true });
  for (const path of [first, second])
    await writeFile(join(sourceScripts, path), SCRIPT_BYTES, { mode: 0o755 });
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  assert.equal(await run(), 0);
  await rm(join(sourceScripts, "forgejo-tea"), { recursive: true });
  await rm(join(sourceScripts, second));
  const parent = join(scripts, "github-gh");
  await chmod(parent, 0o555);
  t.after(() => chmod(parent, 0o755).catch(() => {}));
  assert.equal(await run(), 1);
  assert.equal(await exists(join(scripts, first)), false);
  await chmod(parent, 0o755);
  assert.equal(await run(), 0);
  assert.equal(await exists(join(scripts, second)), false);
  const manifest = JSON.parse(
    await readFile(join(scripts, "patchmill-workflow-scripts.json"), "utf8"),
  );
  assert.deepEqual(
    manifest.files.map((file: { path: string }) => file.path),
    [SCRIPT],
  );
});

test("leaves a project-local symlinked skill alone (R4-7)", async (t) => {
  const { repoRoot, packageRoot, run, skills, errors } = await setup(t);
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  const local = join(repoRoot, "local-skill");
  await mkdir(local);
  await writeFile(join(local, "SKILL.md"), "local\n");
  await symlink(local, join(skills, "local-skill"), "dir");
  assert.equal(await run(), 0, errors.join("\n"));
  assert.equal(
    await readFile(join(skills, "local-skill/SKILL.md"), "utf8"),
    "local\n",
  );
});

test("refuses a linked .patchmill directory before any write (R4-3)", async (t) => {
  const shared = await setup(t);
  await installSkills({
    repoRoot: shared.repoRoot,
    skillDir: SKILL_DIR,
    packageRoot: shared.packageRoot,
  });
  const dropped = "github-gh/retired";
  await writeFile(join(shared.sourceScripts, dropped), SCRIPT_BYTES, {
    mode: 0o755,
  });
  assert.equal(await shared.run(), 0);
  await rm(join(shared.sourceScripts, dropped));
  const { repoRoot, run, errors } = await setup(t);
  await symlink(
    join(shared.repoRoot, ".patchmill"),
    join(repoRoot, ".patchmill"),
    "dir",
  );
  const manifest = join(shared.scripts, "patchmill-workflow-scripts.json");
  const before = await readFile(manifest, "utf8");
  // The second fixture's package has no retired script, so an update through
  // the link would remove the shared tree's script.
  assert.equal(await run(), 1);
  assert.match(errors.join("\n"), /symbolic link/);
  assert.equal(await exists(join(shared.scripts, dropped)), true);
  assert.equal(await readFile(manifest, "utf8"), before);
});

test("keeps an unreadable edited script that the package retired (R5-3)", async (t) => {
  const { repoRoot, packageRoot, run, scripts, sourceScripts } = await setup(t);
  const dropped = "github-gh/retired";
  await writeFile(join(sourceScripts, dropped), SCRIPT_BYTES, { mode: 0o755 });
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  assert.equal(await run(), 0);
  await rm(join(sourceScripts, dropped));
  const local = join(scripts, dropped);
  await writeFile(local, "local edit\n");
  await chmod(local, 0o000);
  t.after(() => chmod(local, 0o644).catch(() => {}));
  assert.equal(await run(), 1);
  await chmod(local, 0o644);
  assert.equal(await readFile(local, "utf8"), "local edit\n");
});

test("finishes an update that stopped after a replacement (R5-5, R6-2)", async (t) => {
  const { repoRoot, packageRoot, run, scripts, sourceScripts, errors } =
    await setup(t);
  const other = "forgejo-tea/cleanup";
  await mkdir(join(sourceScripts, "forgejo-tea"), { recursive: true });
  await writeFile(join(sourceScripts, other), SCRIPT_BYTES, { mode: 0o755 });
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  assert.equal(await run(), 0);
  const newBytes = "#!/bin/bash\nexit 3\n";
  for (const path of [other, SCRIPT])
    await writeFile(join(sourceScripts, path), newBytes, { mode: 0o755 });
  // forgejo-tea comes first, so it is replaced before github-gh fails.
  const parent = join(scripts, "github-gh");
  await chmod(parent, 0o555);
  t.after(() => chmod(parent, 0o755).catch(() => {}));
  assert.equal(await run(), 1);
  assert.equal(await readFile(join(scripts, other), "utf8"), newBytes);
  await chmod(parent, 0o755);
  errors.length = 0;
  assert.equal(await run(), 0, errors.join("\n"));
  const manifest = join(scripts, "patchmill-workflow-scripts.json");
  const hashes = JSON.parse(await readFile(manifest, "utf8")).files.map(
    (file: { sha256: string }) => file.sha256,
  );
  const hash = createHash("sha256").update(newBytes).digest("hex");
  assert.deepEqual(hashes, [hash, hash]);
});

test("an update never writes through a hard link (R6-1)", async (t) => {
  const { repoRoot, packageRoot, run, scripts, sourceScripts, errors } =
    await setup(t);
  await installSkills({ repoRoot, skillDir: SKILL_DIR, packageRoot });
  assert.equal(await run(), 0);
  const outside = join(repoRoot, "outside");
  await link(join(scripts, SCRIPT), outside);
  await chmod(join(sourceScripts, SCRIPT), 0o700);
  await writeFile(join(sourceScripts, SCRIPT), "#!/bin/bash\nexit 3\n");
  assert.equal(await run(), 0, errors.join("\n"));
  assert.equal(await readFile(outside, "utf8"), SCRIPT_BYTES);
  assert.equal((await stat(outside)).mode & 0o777, 0o755);
});
