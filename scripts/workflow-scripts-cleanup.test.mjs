import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HOSTS, createScriptFixture } from "./workflow-scripts-fixture.mjs";

const ISSUE = "agent/issue-7-x";
const SPEC = "agent/issue-7-x--spec";
const OTHER = "agent/issue-70-y";
const withBranch = { env: { PATCHMILL_BRANCH: ISSUE } };

function merge(fixture, branch, mode) {
  if (mode === "merge") {
    fixture.git(["merge", "--no-ff", "-m", `Merge ${branch}`, branch]);
  } else {
    fixture.git(["merge", "--squash", branch]);
    fixture.git(["commit", "-m", `${branch} (squash)`]);
  }
  fixture.git(["push", "origin", "main"]);
  return fixture.git(["rev-parse", "HEAD"]);
}

/**
 * A fixture after the spec and the Issue branch merged into main. The spec
 * merged first; the Issue branch started from main after it, as in a real run.
 */
async function mergedFixture({
  host = "github-gh",
  mode = "squash",
  deleteRemote = false,
  beforeIssueMerge,
  catWrapper = false,
} = {}) {
  const fixture = createScriptFixture({
    host,
    title: "x",
    issueState: "closed",
    catWrapper,
  });
  const spec = join(fixture.root, ".worktrees", "agent-issue-7-x--spec");
  fixture.git(["worktree", "add", "-b", SPEC, spec, "main"]);
  fixture.commit(spec, "spec.md", "spec\n");
  fixture.git(["push", "origin", SPEC]);
  const specMerge = merge(fixture, SPEC, mode);

  const workspace = await fixture.run("workspace");
  assert.equal(workspace.code, 0, workspace.stderr);
  const issue = join(fixture.root, ".worktrees", "agent-issue-7-x");
  fixture.commit(issue, "feature.txt", "feature\n");
  fixture.git(["push", "origin", ISSUE]);
  beforeIssueMerge?.(fixture);
  const issueMerge = merge(fixture, ISSUE, mode);
  fixture.git(["branch", OTHER]);
  if (deleteRemote) {
    fixture.git(["push", "origin", "--delete", ISSUE, SPEC]);
    fixture.git(["fetch", "--prune", "origin"]);
  }
  fixture.update((state) => {
    state.pulls = [
      {
        number: 11,
        head: SPEC,
        state: "merged",
        body: "Refs #7",
        mergeCommit: specMerge,
        headRepo: state.repo,
        base: "main",
        url: "u11",
      },
      {
        number: 12,
        head: ISSUE,
        state: "merged",
        body: "Closes #7",
        mergeCommit: issueMerge,
        headRepo: state.repo,
        base: "main",
        url: "u12",
      },
    ];
  });
  return Object.assign(fixture, { spec, issue, specMerge, issueMerge });
}

function snapshot(fixture) {
  return { worktrees: fixture.worktrees(), branches: fixture.localBranches() };
}

function assertGone(fixture) {
  const branches = fixture.localBranches().split("\n");
  assert.ok(!branches.includes(ISSUE));
  assert.ok(!branches.includes(SPEC));
  assert.ok(branches.includes(OTHER));
  assert.doesNotMatch(fixture.worktrees(), /agent-issue-7/);
  assert.ok(!existsSync(fixture.issue));
  assert.ok(!existsSync(fixture.spec));
}

for (const host of HOSTS) {
  test(`${host}/cleanup refuses before a proven merge`, async () => {
    const cases = [
      [(pull) => (pull.state = "open"), /open, not merged yet/],
      [
        (pull) => ((pull.state = "closed"), (pull.merged = false)),
        /closed without a merge/,
      ],
      [(pull) => (pull.body = "Refs #7"), /does not close #7/],
      [(pull) => (pull.base = "dev"), /merged into dev, not main/],
    ];
    for (const [change, reason] of cases) {
      const fixture = await mergedFixture({ host });
      fixture.update((state) => change(state.pulls[1]));
      const before = snapshot(fixture);
      const result = await fixture.run("cleanup", [], withBranch);
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, reason);
      assert.deepEqual(snapshot(fixture), before);
    }
    const open = await mergedFixture({ host });
    open.update((state) => (state.issues[7].state = "open"));
    const before = snapshot(open);
    const result = await open.run("cleanup", [], withBranch);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Issue #7 is still open/);
    assert.deepEqual(snapshot(open), before);
  });

  test(`${host}/cleanup exits 2 on a forge failure`, async () => {
    const fixture = await mergedFixture({ host });
    fixture.failNext("pulls");
    const before = snapshot(fixture);
    const result = await fixture.run("cleanup", [], withBranch);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /boom/);
    assert.deepEqual(snapshot(fixture), before);
  });

  test(`${host}/cleanup removes the worktrees and branches after a squash merge`, async () => {
    const fixture = await mergedFixture({ host, deleteRemote: true });
    const result = await fixture.run("cleanup", [], withBranch);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "");
    assertGone(fixture);
    const second = await fixture.run("cleanup", [], withBranch);
    assert.equal(second.code, 0, second.stderr);
  });
}

test("cleanup ignores a stale PATCHMILL_PR", async () => {
  const fixture = await mergedFixture();
  fixture.update((state) => (state.pulls[1].state = "open"));
  const before = snapshot(fixture);
  const result = await fixture.run("cleanup", [], {
    env: { PATCHMILL_BRANCH: ISSUE, PATCHMILL_PR: "11" },
  });
  assert.equal(result.code, 1);
  assert.deepEqual(snapshot(fixture), before);
});

for (const deleteRemote of [false, true]) {
  test(`cleanup keeps a branch with a local commit that no remote has (remote deleted: ${deleteRemote})`, async () => {
    const fixture = await mergedFixture({ deleteRemote });
    fixture.commit(fixture.issue, "later.txt", "later\n");
    const result = await fixture.run("cleanup", [], withBranch);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /Kept branch agent\/issue-7-x:/);
    assert.ok(existsSync(fixture.issue));
    assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
    assert.ok(!fixture.localBranches().split("\n").includes(SPEC));
  });
}

test("cleanup does not trust a stale remote-tracking branch (R1-1)", async () => {
  const fixture = await mergedFixture();
  fixture.commit(fixture.issue, "later.txt", "later\n");
  fixture.git(["push", "origin", ISSUE]);
  fixture.git([
    "config",
    "remote.origin.fetch",
    "+refs/heads/main:refs/remotes/origin/main",
  ]);
  fixture.git(
    ["push", "origin", "--delete", ISSUE, SPEC],
    fixture.origin.replace(/origin\.git$/, "repo"),
  );
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /Kept branch agent\/issue-7-x:/);
  assert.ok(existsSync(fixture.issue));
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

test("cleanup keeps a branch whose tip moved after its check (R1-2)", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  const race = `cd '${fixture.issue}' && echo race > race.txt && git add race.txt && git commit -q -m race`;
  fixture.update((state) => {
    state.hooks = [{ pattern: "issue-7-x--spec", command: race }];
  });
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /Kept branch agent\/issue-7-x: its tip changed/);
  assert.ok(existsSync(join(fixture.issue, "race.txt")));
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
  assert.ok(!fixture.localBranches().split("\n").includes(SPEC));
});

test("cleanup reads no Planning pull request when Git proves the branch (R1-7)", async () => {
  const fixture = await mergedFixture({ mode: "merge", deleteRemote: true });
  fixture.clearCalls();
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  const lookups = fixture
    .calls()
    .filter((call) => call.args.join(" ").includes("issue-7-x--spec"));
  assert.deepEqual(lookups, []);
  assertGone(fixture);
});

test("cleanup ignores a local replace object (R2-3)", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  const tip = fixture.commit(fixture.issue, "later.txt", "later\n");
  fixture.git(["worktree", "remove", fixture.issue]);
  // Locally, the tip now looks like the squash commit on main.
  fixture.git(["replace", tip, fixture.issueMerge]);
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
  assert.equal(fixture.git(["--no-replace-objects", "rev-parse", ISSUE]), tip);
});

test("cleanup ignores local graft metadata (R4-2)", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  const tip = fixture.commit(fixture.issue, "later.txt", "later\n");
  fixture.git(["worktree", "remove", fixture.issue]);
  // Locally, main now looks like it has the tip as a second parent.
  const main = fixture.git(["rev-parse", "origin/main"]);
  const parent = fixture.git(["rev-parse", "origin/main^"]);
  const commonDir = fixture.git(["rev-parse", "--git-common-dir"]);
  const info = join(fixture.root, commonDir, "info");
  mkdirSync(info, { recursive: true });
  writeFileSync(join(info, "grafts"), `${main} ${parent} ${tip}\n`);
  // Without a guard, Git now reads the tip as merged (this throws if not).
  fixture.git(["merge-base", "--is-ancestor", tip, "origin/main"]);
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
  assert.equal(fixture.git(["rev-parse", ISSUE]), tip);
});

test("cleanup keeps a revert after a squash merge", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  fixture.git(["revert", "--no-edit", "HEAD"], fixture.issue);
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.ok(existsSync(fixture.issue));
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

test("cleanup checks the branch, not a tag with the same name", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  fixture.git(["tag", ISSUE, "origin/main"]);
  fixture.commit(fixture.issue, "later.txt", "later\n");
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

for (const [name, options] of [
  ["a merge commit", { mode: "merge", deleteRemote: true }],
  ["a squash merge with the remote branches kept", { mode: "squash" }],
  [
    "a squash merge with the remote branches deleted",
    { mode: "squash", deleteRemote: true },
  ],
]) {
  test(`cleanup removes the worktrees and branches after ${name}`, async () => {
    const fixture = await mergedFixture(options);
    if (options.mode === "merge")
      fixture.update((state) =>
        state.pulls.forEach((pull) => (pull.mergeCommit = null)),
      );
    const result = await fixture.run("cleanup", [], withBranch);
    assert.equal(result.code, 0, result.stderr);
    assertGone(fixture);
  });
}

test("cleanup keeps a squash-merged branch when main moved and the remote is gone", async () => {
  const fixture = await mergedFixture({
    deleteRemote: true,
    beforeIssueMerge: (f) => {
      f.commit(f.root, "base-only.txt", "base\n");
      f.git(["push", "origin", "main"]);
    },
  });
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /Kept branch agent\/issue-7-x:/);
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

test("cleanup does not trust a merge commit that is not on main", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  // The tip itself has the same tree as the tip, but it is not on main.
  const offMain = fixture.git(["rev-parse", ISSUE]);
  fixture.update((state) => (state.pulls[1].mergeCommit = offMain));
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

test("cleanup does not trust a squash of another change with the same patch ID", async () => {
  const fixture = createScriptFixture({
    host: "github-gh",
    title: "x",
    issueState: "closed",
  });
  fixture.commit(fixture.root, "config.txt", "a\nmode: read\nb\n");
  fixture.git(["push", "origin", "main"]);
  const workspace = await fixture.run("workspace");
  assert.equal(workspace.code, 0, workspace.stderr);
  const issue = join(fixture.root, ".worktrees", "agent-issue-7-x");
  // The squash sets "read write"; the local tip sets "readwrite" on the same line.
  fixture.commit(fixture.root, "config.txt", "a\nmode: read write\nb\n");
  fixture.git(["push", "origin", "main"]);
  const squash = fixture.git(["rev-parse", "HEAD"]);
  fixture.commit(issue, "config.txt", "a\nmode: readwrite\nb\n");
  fixture.update((state) => {
    state.pulls = [
      {
        number: 12,
        head: ISSUE,
        state: "merged",
        body: "Closes #7",
        mergeCommit: squash,
        headRepo: state.repo,
        base: "main",
        url: "u",
      },
    ];
  });
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

test("cleanup does not trust a squash when the tip reverts a line that the base also changed", async () => {
  const fixture = createScriptFixture({
    host: "github-gh",
    title: "x",
    issueState: "closed",
  });
  fixture.commit(fixture.root, "flags.txt", "flag: off\n");
  fixture.git(["push", "origin", "main"]);
  const workspace = await fixture.run("workspace");
  assert.equal(workspace.code, 0, workspace.stderr);
  const issue = join(fixture.root, ".worktrees", "agent-issue-7-x");
  fixture.commit(issue, "flags.txt", "flag: on\n");
  fixture.commit(issue, "feature.txt", "feature\n");
  // The base turns the flag on too, then the squash adds the feature.
  fixture.commit(fixture.root, "flags.txt", "flag: on\n");
  fixture.git(["merge", "--squash", ISSUE]);
  fixture.git(["commit", "-m", "squash"]);
  fixture.git(["push", "origin", "main"]);
  const squash = fixture.git(["rev-parse", "HEAD"]);
  // After the squash, the local tip reverts only the flag.
  fixture.commit(issue, "flags.txt", "flag: off\n");
  fixture.update((state) => {
    state.pulls = [
      {
        number: 12,
        head: ISSUE,
        state: "merged",
        body: "Closes #7",
        mergeCommit: squash,
        headRepo: state.repo,
        base: "main",
        url: "u",
      },
    ];
  });
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

test("cleanup makes no change when the Planning pull request read fails", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  fixture.failNext(`${SPEC.replace("agent/", "")}`);
  const before = snapshot(fixture);
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /boom/);
  assert.deepEqual(snapshot(fixture), before);
});

function armAutoGc(fixture) {
  const stale = join(fixture.root, ".worktrees", "stale");
  fixture.git(["worktree", "add", "-b", "stale-branch", stale, "main"]);
  rmSync(stale, { recursive: true, force: true });
  for (const [key, value] of [
    ["gc.auto", "1"],
    ["gc.autoDetach", "false"],
    ["gc.worktreePruneExpire", "now"],
    ["maintenance.auto", "true"],
    ["maintenance.autoDetach", "false"],
  ])
    fixture.git(["config", key, value]);
  const objects = join(fixture.root, ".git", "objects", "17");
  for (let index = 0; ; index++) {
    if (existsSync(objects) && readdirSync(objects).length >= 2) break;
    writeFileSync(join(fixture.root, "blob.tmp"), `blob ${index}\n`);
    fixture.git(["hash-object", "-w", "blob.tmp"]);
  }
  rmSync(join(fixture.root, "blob.tmp"));
  return stale;
}

test("cleanup does not let automatic gc prune an unrelated registration", async () => {
  const control = await mergedFixture({ deleteRemote: true });
  const controlStale = armAutoGc(control);
  control.git(["fetch", "--prune", "origin"]);
  assert.doesNotMatch(control.worktrees(), new RegExp(controlStale));

  const fixture = await mergedFixture({ deleteRemote: true });
  const stale = armAutoGc(fixture);
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  assert.match(fixture.worktrees(), new RegExp(stale));
  assertGone(fixture);
});

test("cleanup removes a target whose directory is gone", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  rmSync(fixture.issue, { recursive: true, force: true });
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  assertGone(fixture);
});

test("cleanup leaves an unrelated stale registration alone", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  const other = join(fixture.root, ".worktrees", "agent-issue-70-y");
  fixture.git(["worktree", "add", other, OTHER]);
  rmSync(other, { recursive: true, force: true });
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  assert.match(fixture.worktrees(), /agent-issue-70-y/);
});

test("cleanup refuses an invalid PATCHMILL_BRANCH", async () => {
  const fixture = await mergedFixture();
  fixture.clearCalls();
  for (const branch of ["agent/issue-70-x", SPEC]) {
    const result = await fixture.run("cleanup", [], {
      env: { PATCHMILL_BRANCH: branch },
    });
    assert.equal(result.code, 2, branch);
    assert.match(result.stderr, /not an Issue branch/);
    assert.deepEqual(fixture.calls(), []);
  }
});

test("cleanup keeps a dirty worktree and its branch", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  writeFileSync(join(fixture.issue, "dirty.txt"), "dirty\n");
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.match(
    result.stderr,
    /Kept worktree .*agent-issue-7-x: it has uncommitted changes/,
  );
  assert.ok(existsSync(fixture.issue));
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
  assert.ok(!existsSync(fixture.spec));
  assert.ok(!fixture.localBranches().split("\n").includes(SPEC));
});

test("cleanup keeps an untracked file that Git status hides (R4-1)", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  fixture.git(["config", "status.showUntrackedFiles", "no"]);
  writeFileSync(join(fixture.issue, "notes.txt"), "notes\n");
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 1, result.stderr);
  assert.match(
    result.stderr,
    /Kept worktree .*agent-issue-7-x: it has uncommitted changes/,
  );
  assert.ok(existsSync(join(fixture.issue, "notes.txt")));
  assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
});

for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
  test(`cleanup keeps an edit that ${flag} hides from Git status (R5-1)`, async () => {
    const fixture = await mergedFixture({ deleteRemote: true });
    fixture.git(["update-index", flag, "feature.txt"], fixture.issue);
    writeFileSync(join(fixture.issue, "feature.txt"), "local edit\n");
    const result = await fixture.run("cleanup", [], withBranch);
    assert.equal(result.code, 1, result.stderr);
    assert.equal(
      readFileSync(join(fixture.issue, "feature.txt"), "utf8"),
      "local edit\n",
    );
    assert.ok(fixture.localBranches().split("\n").includes(ISSUE));
  });
}

test("cleanup fetch ignores configured ref mappings (R5-2)", async () => {
  const fixture = await mergedFixture({ deleteRemote: true });
  fixture.git(["branch", "victim", fixture.specMerge]);
  fixture.git([
    "config",
    "--add",
    "remote.origin.fetch",
    "+refs/heads/main:refs/heads/victim",
  ]);
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fixture.git(["rev-parse", "victim"]), fixture.specMerge);
});

test("cleanup exits 2 with no change when its branch list cannot be read (R6-6)", async () => {
  const fixture = await mergedFixture({ deleteRemote: true, catWrapper: true });
  // The test cat fails on a file that holds this marker: the branch list.
  fixture.git(["branch", "FAIL-LOCAL-READ"]);
  const before = snapshot(fixture);
  const result = await fixture.run("cleanup", [], withBranch);
  assert.equal(result.code, 2, result.stderr);
  assert.deepEqual(snapshot(fixture), before);
});

test("cleanup refuses unsafe targets without a change", async () => {
  const setups = {
    "a symlink to the main checkout": (fixture) => {
      fixture.git(["worktree", "remove", fixture.spec]);
      symlinkSync(fixture.root, fixture.spec);
    },
    "a worktree that holds the run directory": (fixture) => {
      const runDir = join(fixture.issue, ".patchmill", "runs", "issue-7", "r");
      mkdirSync(runDir, { recursive: true });
      return { PATCHMILL_RUN_DIR: runDir };
    },
    "a branch registered at another path": (fixture) => {
      fixture.git(["worktree", "remove", fixture.spec]);
      fixture.git([
        "worktree",
        "add",
        join(fixture.root, ".worktrees", "elsewhere"),
        SPEC,
      ]);
    },
    "an unregistered directory at the path": (fixture) => {
      fixture.git(["worktree", "remove", fixture.spec]);
      mkdirSync(fixture.spec);
      writeFileSync(join(fixture.spec, "keep.txt"), "keep\n");
    },
    "a worktree that holds the current directory": (fixture) => ({
      cwd: fixture.issue,
    }),
  };
  for (const [name, setup] of Object.entries(setups)) {
    const fixture = await mergedFixture({ deleteRemote: true });
    const extra = setup(fixture) ?? {};
    const { cwd, ...env } = extra;
    const before = snapshot(fixture);
    const result = await fixture.run("cleanup", [], {
      env: { PATCHMILL_BRANCH: ISSUE, ...env },
      cwd,
    });
    assert.equal(result.code, 2, `${name}: ${result.stderr}`);
    assert.deepEqual(snapshot(fixture), before, name);
  }
});
