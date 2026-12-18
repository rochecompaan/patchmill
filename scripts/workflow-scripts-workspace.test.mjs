import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { branchName } from "../src/kernel/names.ts";
import { HOSTS, createScriptFixture } from "./workflow-scripts-fixture.mjs";

function titleCalls(fixture) {
  return fixture
    .calls()
    .filter((call) => call.args.join(" ").includes("issues/7"));
}

for (const host of HOSTS) {
  test(`${host}/workspace creates the Issue branch from the base`, async () => {
    const fixture = createScriptFixture({ host, title: "Ship it" });
    const result = await fixture.run("workspace");
    assert.equal(result.code, 0, result.stderr);
    const worktree = join(fixture.root, ".worktrees", "agent-issue-7-ship-it");
    assert.equal(
      result.stdout,
      `BRANCH=agent/issue-7-ship-it\nWORKTREE=${worktree}\n`,
    );
    assert.equal(
      fixture.git(["rev-parse", "HEAD"], worktree),
      fixture.git(["rev-parse", "origin/main"]),
    );
  });

  test(`${host}/workspace reuses the one remote Issue branch`, async () => {
    const fixture = createScriptFixture({ host });
    fixture.git(["push", "origin", "main:refs/heads/agent/issue-7-old-title"]);
    fixture.git(["push", "origin", "main:refs/heads/agent/issue-7-x--spec"]);
    fixture.git(["push", "origin", "main:refs/heads/agent/issue-70-x"]);
    const result = await fixture.run("workspace");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^BRANCH=agent\/issue-7-old-title\n/);
    assert.equal(
      fixture.git([
        "rev-parse",
        "--abbrev-ref",
        "agent/issue-7-old-title@{upstream}",
      ]),
      "origin/agent/issue-7-old-title",
    );
    assert.deepEqual(titleCalls(fixture), []);
  });

  test(`${host}/workspace reuses a local branch and a registered worktree`, async () => {
    const fixture = createScriptFixture({ host });
    fixture.git(["branch", "agent/issue-7-local"]);
    const first = await fixture.run("workspace");
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, /^BRANCH=agent\/issue-7-local\n/);
    const worktrees = fixture.worktrees();
    const second = await fixture.run("workspace");
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout, first.stdout);
    assert.equal(fixture.worktrees(), worktrees);
    assert.deepEqual(titleCalls(fixture), []);
  });

  test(`${host}/workspace fails for two remote Issue branches`, async () => {
    const fixture = createScriptFixture({ host });
    fixture.git(["push", "origin", "main:refs/heads/agent/issue-7-a"]);
    fixture.git(["push", "origin", "main:refs/heads/agent/issue-7-b"]);
    const result = await fixture.run("workspace");
    assert.equal(result.code, 2);
    assert.match(result.stderr, /agent\/issue-7-a/);
    assert.match(result.stderr, /agent\/issue-7-b/);
    assert.equal(result.stdout, "");
  });

  test(`${host}/workspace fails for two local Issue branches`, async () => {
    const fixture = createScriptFixture({ host });
    fixture.git(["branch", "agent/issue-7-a"]);
    fixture.git(["branch", "agent/issue-7"]);
    const result = await fixture.run("workspace");
    assert.equal(result.code, 2);
    assert.match(result.stderr, /more than one local branch/);
  });

  test(`${host}/workspace fails for a registered worktree on another branch`, async () => {
    const fixture = createScriptFixture({ host });
    const path = join(fixture.root, ".worktrees", "agent-issue-7-ship-it");
    fixture.git(["worktree", "add", "-b", "other", path, "main"]);
    const result = await fixture.run("workspace");
    assert.equal(result.code, 2);
    assert.match(result.stderr, /expected branch agent\/issue-7-ship-it/);
  });

  test(`${host}/workspace fails for a non-empty unregistered path`, async () => {
    const fixture = createScriptFixture({ host });
    const path = join(fixture.root, ".worktrees", "agent-issue-7-ship-it");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "stray"), "x");
    const result = await fixture.run("workspace");
    assert.equal(result.code, 2);
    assert.match(result.stderr, /not empty/);
  });

  test(`${host}/workspace uses an empty unregistered directory`, async () => {
    const fixture = createScriptFixture({ host });
    const path = join(fixture.root, ".worktrees", "agent-issue-7-ship-it");
    mkdirSync(path, { recursive: true });
    const result = await fixture.run("workspace");
    assert.equal(result.code, 0, result.stderr);
    assert.ok(existsSync(join(path, "README.md")));
  });

  test(`${host}/workspace honors PATCHMILL_WORKTREE_DIR`, async () => {
    const fixture = createScriptFixture({ host });
    const result = await fixture.run("workspace", [], {
      env: { PATCHMILL_WORKTREE_DIR: "wt" },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      new RegExp(`WORKTREE=${fixture.root}/wt/agent-issue-7-ship-it\\n$`),
    );
  });

  test(`${host}/workspace recreates a worktree whose directory is gone`, async () => {
    const fixture = createScriptFixture({ host });
    const first = await fixture.run("workspace");
    assert.equal(first.code, 0, first.stderr);
    const path = join(fixture.root, ".worktrees", "agent-issue-7-ship-it");
    const local = fixture.commit(path, "work.txt", "work\n");
    rmSync(path, { recursive: true, force: true });
    const second = await fixture.run("workspace");
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout, first.stdout);
    assert.equal(fixture.git(["rev-parse", "HEAD"], path), local);
  });

  test(`${host}/workspace runs from a linked worktree`, async () => {
    const fixture = createScriptFixture({ host });
    const other = join(fixture.root, ".worktrees", "other");
    fixture.git(["worktree", "add", "-b", "other", other, "main"]);
    const result = await fixture.run("workspace", [], { cwd: other });
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      new RegExp(
        `WORKTREE=${fixture.root}/.worktrees/agent-issue-7-ship-it\\n$`,
      ),
    );
  });
}

const titles = [
  "Ship shared scripts!",
  "",
  "!!!",
  "Ünïcödé title",
  "a".repeat(60),
  `${"b".repeat(47)} c`,
  "  Fix: the `pr-check` -- gap  ",
];
for (const title of titles) {
  test(`workspace prints the branch of branchName for ${JSON.stringify(title)}`, async () => {
    const fixture = createScriptFixture({ host: "github-gh", title });
    const result = await fixture.run("workspace");
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      new RegExp(`^BRANCH=${branchName(7, title)}\\n`),
    );
  });
}
