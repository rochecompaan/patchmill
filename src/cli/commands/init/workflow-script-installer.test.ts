import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  assertWorkflowScriptsInstallable,
  installWorkflowScripts,
} from "./workflow-script-installer.ts";

test("installs workflow scripts with modes and a stable manifest", async (t) => {
  const repoRoot = await mkdtemp(join(tmpdir(), "patchmill-script-installer-"));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const packageRoot = join(repoRoot, "package");
  const entries = [
    ["github-gh/has-label", "#!/bin/bash\nexit 0\n", 0o755],
    ["lib/common.sh", "# Shared library\n", 0o644],
  ] as const;
  for (const [path, bytes, mode] of entries) {
    const source = join(packageRoot, "workflow-scripts", path);
    await mkdir(dirname(source), { recursive: true });
    await writeFile(source, bytes);
    await chmod(source, mode);
  }
  await writeFile(join(packageRoot, "package.json"), '{"version":"1.2.3"}');
  const options = { repoRoot, packageRoot };
  assert.deepEqual(await installWorkflowScripts(options), {
    written: 3,
    unchanged: 0,
  });
  const installed = join(repoRoot, ".patchmill/workflow-scripts");
  for (const [path, bytes, mode] of entries) {
    const target = join(installed, path);
    assert.equal(await readFile(target, "utf8"), bytes);
    assert.equal((await stat(target)).mode & 0o777, mode);
  }
  const manifestPath = join(installed, "patchmill-workflow-scripts.json");
  const original = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(original);
  assert.ok(Number.isFinite(Date.parse(manifest.installedAt)));
  assert.deepEqual(manifest.sources, { patchmill: "1.2.3" });
  assert.deepEqual(
    manifest.files,
    entries.map(([path, bytes]) => ({
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    })),
  );
  const old = new Date("2020-01-01T00:00:00Z");
  await utimes(manifestPath, old, old);
  assert.deepEqual(await installWorkflowScripts(options), {
    written: 0,
    unchanged: 3,
  });
  assert.equal(await readFile(manifestPath, "utf8"), original);
  assert.equal((await stat(manifestPath)).mtimeMs, old.getTime());
});

test("refuses to overwrite a local script that the manifest does not list (R1-3)", async (t) => {
  const repoRoot = await mkdtemp(join(tmpdir(), "patchmill-script-installer-"));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const packageRoot = join(repoRoot, "package");
  const source = join(packageRoot, "workflow-scripts", "github-gh/has-label");
  await mkdir(dirname(source), { recursive: true });
  await writeFile(source, "#!/bin/bash\n");
  await writeFile(join(packageRoot, "package.json"), '{"version":"1.2.3"}');
  await installWorkflowScripts({ repoRoot, packageRoot });
  const added = join(packageRoot, "workflow-scripts", "github-gh/pr-ready");
  await writeFile(added, "#!/bin/bash\n");
  const local = join(
    repoRoot,
    ".patchmill/workflow-scripts/github-gh/pr-ready",
  );
  await writeFile(local, "local bytes\n");
  await assert.rejects(
    assertWorkflowScriptsInstallable(repoRoot, packageRoot),
    /github-gh\/pr-ready/,
  );
  assert.equal(await readFile(local, "utf8"), "local bytes\n");
  await rm(local);
  await assertWorkflowScriptsInstallable(repoRoot, packageRoot);
});
