import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createGitFixture } from "../../../test-support/git-fixture.ts";
import {
  CommandFailedError,
  runCommand,
  type CommandRunner,
} from "../../process/command.ts";
import { createKernelGit } from "../git.ts";
import { hasIssueWork } from "./issue-work.ts";

async function setup(t: TestContext) {
  const fixture = await createGitFixture();
  t.after(() => rm(fixture.dir, { recursive: true, force: true }));
  const runner: CommandRunner = (command, args, options) =>
    runCommand(command, args, { ...options, env: fixture.env });
  const git = async (args: string[], cwd = fixture.repoRoot) => {
    const result = await runner("git", args, { cwd });
    if (result.code !== 0) throw new CommandFailedError("git", args, result);
  };
  const check = (issue = 7) =>
    hasIssueWork({
      git: createKernelGit(runner, fixture.repoRoot),
      runner,
      repoRoot: fixture.repoRoot,
      issue,
    });
  return { fixture, git, check };
}

test("no issue refs means no work started", async (t) => {
  const { check, git } = await setup(t);
  await git(["branch", "agent/issue-70-other"]);
  assert.equal(await check(), false);
});

test("a local issue branch counts as work started", async (t) => {
  const { check, git } = await setup(t);
  await git(["branch", "agent/issue-7-x"]);
  assert.equal(await check(), true);
});

test("a pushed branch alone counts as work started", async (t) => {
  const { check, git } = await setup(t);
  await git(["push", "origin", "main:agent/issue-7"]);
  assert.equal(await check(), true);
});

test("a worktree on an issue branch counts as work started", async (t) => {
  const { check, git, fixture } = await setup(t);
  await git([
    "worktree",
    "add",
    "-b",
    "agent/issue-7-plan",
    join(fixture.dir, "wt"),
  ]);
  assert.equal(await check(), true);
});

test("a failed fetch counts as work started", async (t) => {
  const { fixture } = await setup(t);
  const reports: string[] = [];
  const result = await hasIssueWork({
    git: {
      fetch: async () => {
        throw new Error("offline");
      },
      remoteBranches: async () => [],
    },
    runner: runCommand,
    repoRoot: fixture.repoRoot,
    issue: 7,
    report: (line) => reports.push(line),
  });
  assert.equal(result, true);
  assert.equal(reports.length, 1);
});
