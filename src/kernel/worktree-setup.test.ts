import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { DEFAULT_CONFIG } from "../config/config.ts";
import { createGitFixture } from "../../test-support/git-fixture.ts";
import {
  CommandFailedError,
  runCommand,
  type CommandRunner,
} from "../process/command.ts";
import {
  createWorktreeSetup,
  hookCommand,
  setupTimeoutMinutes,
  type WorktreeSetupDeps,
} from "./worktree-setup.ts";

const SLOW = "sleep 30 &\nwait\n";

/**
 * A repository with committed hook scripts and a linked worktree that tracks
 * them. Each script appends a line to `counter`, outside the worktree.
 */
async function setup(t: TestContext, scripts: Record<string, string>) {
  const fixture = await createGitFixture();
  t.after(() => fs.rm(fixture.dir, { recursive: true, force: true }));
  const runner: CommandRunner = (command, args, options) =>
    runCommand(command, args, { ...options, env: fixture.env });
  const git = async (args: string[], cwd = fixture.repoRoot) => {
    const result = await runner("git", args, { cwd });
    if (result.code !== 0) throw new CommandFailedError("git", args, result);
    return result.stdout.trim();
  };
  const counter = join(fixture.dir, "counter");
  for (const [name, body] of Object.entries(scripts)) {
    await fs.writeFile(
      join(fixture.repoRoot, name),
      `echo run >> '${counter}'\n${body}`,
    );
    await git(["add", name]);
  }
  await git(["commit", "--allow-empty", "-m", "Add hooks"]);
  const worktree = join(fixture.dir, "worktree");
  await git(["worktree", "add", "-b", "issue", worktree]);
  const logPath = join(fixture.dir, "run", "worktree-setup.log");
  const reports: string[] = [];
  const make = (overrides: Partial<WorktreeSetupDeps> = {}) =>
    createWorktreeSetup({
      runner,
      hook: Object.keys(scripts)[0] ?? "missing.sh",
      timeoutMinutes: 0,
      logPath,
      report: async (line) => {
        reports.push(line);
      },
      ...overrides,
    });
  const runs = async () =>
    (await fs.readFile(counter, "utf8").catch(() => "")).split("\n").length - 1;
  const markerPath = async () =>
    resolve(
      worktree,
      await git(["rev-parse", "--git-path", "patchmill-setup.json"], worktree),
    );
  const hasMarker = async () =>
    fs.access(await markerPath()).then(
      () => true,
      () => false,
    );
  return { git, worktree, logPath, reports, make, runs, markerPath, hasMarker };
}

test("runs the hook once and writes a marker", async (t) => {
  const s = await setup(t, { "setup.sh": "echo installed\n" });
  assert.deepEqual(await s.make().ensure(s.worktree), {
    status: "succeeded",
    hook: "setup.sh",
  });
  assert.equal(await s.runs(), 1);
  assert.deepEqual(
    JSON.parse(await fs.readFile(await s.markerPath(), "utf8")),
    {
      version: 1,
      hook: "setup.sh",
    },
  );
  assert.deepEqual(s.reports, [
    "Worktree setup: running bash ./setup.sh",
    "Worktree setup: done",
  ]);
  assert.deepEqual(await s.make().ensure(s.worktree), {
    status: "succeeded",
    hook: "setup.sh",
  });
  assert.equal(await s.runs(), 1);
});

test("caches a failure within one instance", async (t) => {
  const s = await setup(t, {
    "setup.sh": "echo to-stdout\necho to-stderr >&2\nexit 3\n",
  });
  const setupOnce = s.make();
  assert.deepEqual(await setupOnce.ensure(s.worktree), {
    status: "failed",
    hook: "setup.sh",
    reason: "exit code 3",
    logPath: s.logPath,
  });
  await setupOnce.ensure(s.worktree);
  assert.equal(await s.runs(), 1);
  assert.equal(await s.hasMarker(), false);
  const log = await fs.readFile(s.logPath, "utf8");
  for (const text of [s.worktree, "bash ./setup.sh", "to-stdout", "to-stderr"])
    assert.ok(log.includes(text), `the log lacks ${text}`);
  assert.equal(
    s.reports.at(-1),
    `Worktree setup failed: exit code 3. Log: ${s.logPath}`,
  );
  await s.make().ensure(s.worktree);
  assert.equal(await s.runs(), 2);
});

test("fails for a missing script", async (t) => {
  const s = await setup(t, {});
  const result = await s.make({ hook: "absent.sh" }).ensure(s.worktree);
  assert.equal(result.status, "failed");
  assert.equal(await s.hasMarker(), false);
});

test("fails on timeout", async (t) => {
  const s = await setup(t, { "setup.sh": SLOW });
  const started = Date.now();
  const result = await s.make({ timeoutMinutes: 0.01 }).ensure(s.worktree);
  assert.ok(Date.now() - started < 5000, "the hook outlived its timeout");
  assert.deepEqual(result, {
    status: "failed",
    hook: "setup.sh",
    reason: "timed out after 0.01 minutes",
    logPath: s.logPath,
  });
  assert.equal(await s.hasMarker(), false);
});

test("treats a corrupt marker as absent", async (t) => {
  const s = await setup(t, { "setup.sh": "true\n" });
  await fs.writeFile(await s.markerPath(), "not json");
  assert.equal((await s.make().ensure(s.worktree)).status, "succeeded");
  assert.equal(await s.runs(), 1);
});

test("runs again for a changed hook path", async (t) => {
  const s = await setup(t, { "a.sh": "true\n", "b.sh": "true\n" });
  await s.make({ hook: "a.sh" }).ensure(s.worktree);
  assert.deepEqual(await s.make({ hook: "b.sh" }).ensure(s.worktree), {
    status: "succeeded",
    hook: "b.sh",
  });
  assert.equal(await s.runs(), 2);
});

test("keeps the marker out of git status", async (t) => {
  const s = await setup(t, { "setup.sh": "true\n" });
  await s.make().ensure(s.worktree);
  assert.equal(await s.hasMarker(), true);
  assert.equal(await s.git(["status", "--porcelain"], s.worktree), "");
});

test("throws on run abort", async (t) => {
  const s = await setup(t, { "setup.sh": SLOW });
  const controller = new AbortController();
  const started = Date.now();
  setTimeout(() => controller.abort(), 300);
  await assert.rejects(
    s.make({ signal: controller.signal }).ensure(s.worktree),
    /aborted/,
  );
  assert.ok(Date.now() - started < 5000, "the hook outlived the abort");
  assert.equal(await s.hasMarker(), false);
});

test("setupTimeoutMinutes uses the cap, then the default, then none", () => {
  const pi = (
    maxCommandTimeoutMinutes: number,
    commandTimeoutMinutes: number,
  ) =>
    setupTimeoutMinutes({
      ...DEFAULT_CONFIG.pi,
      maxCommandTimeoutMinutes,
      commandTimeoutMinutes,
    });
  assert.equal(pi(25, 20), 25);
  assert.equal(pi(0, 20), 20);
  assert.equal(pi(0, 0), 0);
});

test("accepts a timeout that is not a whole number of milliseconds", async (t) => {
  const s = await setup(t, { "setup.sh": "true\n" });
  const result = await s.make({ timeoutMinutes: 0.123456 }).ensure(s.worktree);
  assert.equal(result.status, "succeeded");
});

test("opens the hook as a file in the worktree, not as an option or from PATH", async (t) => {
  const s = await setup(t, {});
  assert.equal(
    (await s.make({ hook: "--version" }).ensure(s.worktree)).status,
    "failed",
  );
  // Bash looks up a missing bare script name on PATH; the hook must not.
  const bin = join(s.worktree, "..", "bin");
  await fs.mkdir(bin);
  await fs.writeFile(join(bin, "on-path.sh"), "exit 0\n");
  const runner: CommandRunner = (command, args, options) =>
    runCommand(command, args, {
      ...options,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
  const result = await s
    .make({ hook: "on-path.sh", runner })
    .ensure(s.worktree);
  assert.equal(result.status, "failed");
  assert.equal(await s.hasMarker(), false);
});

test("a failed replacement hook clears the earlier success", async (t) => {
  const s = await setup(t, { "a.sh": "true\n", "b.sh": "exit 2\n" });
  await s.make({ hook: "a.sh" }).ensure(s.worktree);
  assert.equal(
    (await s.make({ hook: "b.sh" }).ensure(s.worktree)).status,
    "failed",
  );
  assert.equal(await s.hasMarker(), false);
  assert.equal(
    (await s.make({ hook: "a.sh" }).ensure(s.worktree)).status,
    "succeeded",
  );
  assert.equal(await s.runs(), 3);
});

test("an exit code after the deadline stays an exit code, not a timeout", async (t) => {
  const s = await setup(t, { "setup.sh": "true\n" });
  // The hook exits 2 as the deadline passes, before Patchmill classifies it.
  const runner: CommandRunner = async (command, args, options) => {
    if (command !== "bash") return runCommand(command, args, options);
    await new Promise((done) => setTimeout(done, 200));
    return { code: 2, stdout: "", stderr: "broken\n" };
  };
  const result = await s
    .make({ runner, timeoutMinutes: 0.001 })
    .ensure(s.worktree);
  assert.equal(result.status === "failed" && result.reason, "exit code 2");
});

test("the shown retry command does not run a script from PATH", async (t) => {
  const s = await setup(t, {});
  const bin = join(s.worktree, "..", "bin");
  await fs.mkdir(bin);
  await fs.writeFile(join(bin, "on-path.sh"), "exit 0\n");
  const retry = await runCommand("bash", ["-c", hookCommand("on-path.sh")], {
    cwd: s.worktree,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
  });
  assert.notEqual(retry.code, 0);
  assert.equal(hookCommand("scripts/setup.sh"), "bash scripts/setup.sh");
});
