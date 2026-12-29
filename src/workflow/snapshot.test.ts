import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { createGitFixture } from "../../test-support/git-fixture.ts";
import { runCommand } from "../process/command.ts";
import { openSnapshot, takeSnapshot } from "./snapshot.ts";

const FLOW = `name: flow
description: A flow.
steps:
  - id: one
    run: $PATCHMILL_WORKFLOW/check
`;

async function fixture(t: TestContext) {
  const git = await createGitFixture();
  t.after(() => fs.rm(git.dir, { recursive: true, force: true }));
  const { repoRoot, env } = git;
  const run = async (args: string[], cwd = repoRoot) => {
    const result = await runCommand("git", args, { cwd, env });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = async (
    path: string,
    content: string | Buffer,
    mode = 0o644,
  ) => {
    const file = join(repoRoot, path);
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    await fs.chmod(file, mode);
  };
  const push = async () => {
    await run(["add", "-A"]);
    await run(["commit", "-m", "Change"]);
    await run(["push", "origin", "HEAD:main"]);
    return run(["rev-parse", "HEAD"]);
  };
  await write(".patchmill/workflows/flow/workflow.yaml", FLOW);
  await write(".patchmill/workflows/flow/check", "exit 0\n", 0o755);
  await write(".patchmill/workflow-scripts/github-gh/pr", "exit 0\n", 0o755);
  await write(".patchmill/workflow-scripts/lib/common.sh", "true\n");
  const commit = await push();
  const dir = join(git.dir, "runs", "run-1", "files");
  const names = { workflow: "flow", host: "github-gh" };
  return {
    ...git,
    run,
    write,
    push,
    commit,
    dir,
    take: (over: { dir?: string; workflow?: string } = {}) =>
      takeSnapshot({
        runner: runCommand,
        repoRoot,
        base: "main",
        dir,
        ...names,
        ...over,
      }),
    open: (digest: string, at = commit) =>
      openSnapshot({ repoRoot, dir, commit: at, digest, ...names }),
  };
}

test("the copy has the content and the modes of the base commit", async (t) => {
  const f = await fixture(t);
  await f.run(["worktree", "add", "-b", "other", join(f.dir, "../../wt")]);
  for (const root of [f.repoRoot, join(f.dir, "../../wt")])
    await fs.writeFile(
      join(root, ".patchmill/workflows/flow/check"),
      "exit 1\n",
    );
  const snapshot = await f.take();
  assert.equal(snapshot.commit, f.commit);
  assert.equal(snapshot.definition.name, "flow");
  const check = join(snapshot.workflowDir, "check");
  assert.equal(await fs.readFile(check, "utf8"), "exit 0\n");
  assert.equal((await fs.stat(check)).mode & 0o777, 0o755);
  const yaml = join(snapshot.workflowDir, "workflow.yaml");
  assert.equal((await fs.stat(yaml)).mode & 0o777, 0o644);
  assert.equal(
    await fs.readFile(join(snapshot.scriptsDir, "pr"), "utf8"),
    "exit 0\n",
  );
  assert.equal(
    await fs.readFile(join(snapshot.scriptsDir, "../lib/common.sh"), "utf8"),
    "true\n",
  );
});

test("a later push to the base does not change the copy", async (t) => {
  const f = await fixture(t);
  const before = await f.take();
  await f.write(".patchmill/workflows/flow/check", "exit 9\n", 0o755);
  const later = await f.push();
  assert.deepEqual(await f.open(before.digest), before);
  const after = await f.take({ dir: `${f.dir}-2` });
  assert.equal(after.commit, later);
  assert.notEqual(after.digest, before.digest);
});

test("a changed byte or mode rejects", async (t) => {
  const f = await fixture(t);
  const { digest, workflowDir } = await f.take();
  const check = join(workflowDir, "check");
  await fs.writeFile(check, "exit 1\n");
  await assert.rejects(f.open(digest), /changed since the run started/);
  await fs.writeFile(check, "exit 0\n");
  await f.open(digest);
  await fs.chmod(check, 0o644);
  await assert.rejects(f.open(digest), /changed since the run started/);
  await fs.chmod(check, 0o755);
  await fs.writeFile(join(workflowDir, "extra"), "");
  await assert.rejects(f.open(digest), /changed since the run started/);
});

test("a missing workflow names its path and the commit", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.take({ workflow: "none" }), (error: Error) => {
    assert.match(error.message, /\.patchmill\/workflows\/none\/workflow\.yaml/);
    assert.ok(error.message.includes(f.commit));
    return true;
  });
  await assert.rejects(f.take({ workflow: "../flow" }), /workflow name/);
  assert.deepEqual(await fs.readdir(join(f.dir, "..")).catch(() => []), []);
});

test("a base without Shared scripts still gives a snapshot", async (t) => {
  const f = await fixture(t);
  await f.run(["rm", "-r", ".patchmill/workflow-scripts"]);
  await f.push();
  const snapshot = await f.take();
  assert.equal(snapshot.definition.name, "flow");
  await assert.rejects(fs.stat(snapshot.scriptsDir), { code: "ENOENT" });
});

test("a symbolic link in the workflow folder is an error", async (t) => {
  const f = await fixture(t);
  await fs.symlink(
    "/etc/passwd",
    join(f.repoRoot, ".patchmill/workflows/flow/link"),
  );
  await f.push();
  await assert.rejects(f.take(), /workflows\/flow\/link: .*regular file/);
});

test("bytes and export-ignore files arrive unchanged", async (t) => {
  const f = await fixture(t);
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  await f.write(".patchmill/workflows/flow/all bytes é", bytes);
  await f.write(".patchmill/workflows/flow/hidden", "h\n");
  await f.write(".gitattributes", "hidden export-ignore\n");
  await f.push();
  const { workflowDir } = await f.take();
  assert.deepEqual(await fs.readFile(join(workflowDir, "all bytes é")), bytes);
  assert.equal(await fs.readFile(join(workflowDir, "hidden"), "utf8"), "h\n");
});

test("a skill must exist in the main checkout", async (t) => {
  const f = await fixture(t);
  const withSkill = (skill: string) =>
    f.write(
      ".patchmill/workflows/flow/workflow.yaml",
      `${FLOW}  - id: two\n    prompt: Go.\n    skill: ${skill}\n`,
    );
  await withSkill("skills/go");
  await f.push();
  await assert.rejects(
    f.take(),
    /workflow\.yaml: steps\.two\.skill: no skill folder "skills\/go"/,
  );
  await fs.mkdir(join(f.repoRoot, "skills/go"), { recursive: true });
  const { digest } = await f.take();
  const linked = join(f.dir, "../../wt");
  await f.run(["worktree", "add", "-b", "other", linked]);
  const cwd = process.cwd();
  process.chdir(linked);
  try {
    await f.open(digest);
    await fs.rm(join(f.repoRoot, "skills"), { recursive: true });
    await assert.rejects(f.open(digest), /steps\.two\.skill: no skill folder/);
  } finally {
    process.chdir(cwd);
  }
  await fs.mkdir(join(f.dir, "../../../outside"));
  await withSkill("../outside");
  await f.push();
  await assert.rejects(
    f.take({ dir: `${f.dir}-2` }),
    /steps\.two\.skill: must stay in the checkout/,
  );
});

test("a skill behind a link that leaves the checkout is an error", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(join(f.dir, "../../../outside/go"), { recursive: true });
  await fs.symlink(join(f.repoRoot, "../outside"), join(f.repoRoot, "skills"));
  await f.write(
    ".patchmill/workflows/flow/workflow.yaml",
    `${FLOW}  - id: two\n    prompt: Go.\n    skill: skills/go\n`,
  );
  await f.push();
  await assert.rejects(
    f.take(),
    /steps\.two\.skill: must stay in the checkout/,
  );
});

test("a run folder that Bash would split is an error", async (t) => {
  const f = await fixture(t);
  for (const name of ["a b", "a*", "a?", "a[b"]) {
    const dir = join(f.dir, name);
    await assert.rejects(f.take({ dir }), (error: Error) =>
      error.message.includes(dir),
    );
  }
});
