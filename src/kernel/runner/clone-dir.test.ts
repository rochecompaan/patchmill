import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../../process/command.ts";
import { patchmillCloneDir } from "./clone-dir.ts";

const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const git = async (cwd: string, args: string[]) => {
  const result = await runCommand("git", args, { cwd, env });
  assert.equal(result.code, 0, result.stderr);
};

test("a linked worktree shares the clone dir and another clone does not", async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-clone-dir-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = join(dir, "repo");
  await fs.mkdir(root);
  await git(root, ["init", "-q", "-b", "main"]);
  await git(root, [
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ]);
  const worktree = join(dir, "wt");
  await git(root, ["worktree", "add", "-q", "-b", "side", worktree]);
  const clone = join(dir, "clone");
  await git(dir, ["clone", "-q", root, clone]);

  const main = await patchmillCloneDir(root, runCommand);
  assert.match(main, /\/patchmill$/);
  assert.equal(await patchmillCloneDir(worktree, runCommand), main);
  assert.notEqual(await patchmillCloneDir(clone, runCommand), main);
});
