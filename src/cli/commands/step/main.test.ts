import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createWorkflowFixture,
  setupWorkflow,
  type WorkflowFixture,
} from "../../../../test-support/workflow-fixture.ts";
import { runCommand, type CommandRunner } from "../../../process/command.ts";
import { main } from "./main.ts";

async function setup(
  t: TestContext,
  input: Parameters<typeof createWorkflowFixture>[0] = {},
) {
  const f = await setupWorkflow(t, input);
  await fs.writeFile(
    join(f.repoRoot, "patchmill.config.json"),
    JSON.stringify({ workflow: { stateTracking: "local" } }),
  );
  await f.engine().start("flow");
  await f.engine().advance();
  const out: string[] = [];
  const err: string[] = [];
  const runner: CommandRunner = async (command, args, options) =>
    command === "gh"
      ? {
          code: 0,
          stdout: JSON.stringify({
            nameWithOwner: "fixture/repo",
            defaultBranchRef: { name: "main" },
          }),
          stderr: "",
        }
      : runCommand(command, args, options);
  const step = (args: string[], over: Parameters<typeof main>[1] = {}) =>
    main(args, {
      repoRoot: f.repoRoot,
      runner,
      createWorkflowState: () => f.workflowState,
      output: {
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
      },
      ...over,
    });
  return { f, step, out, err };
}

async function owner(
  t: TestContext,
  f: WorkflowFixture,
  mode: string,
): Promise<ChildProcess> {
  const child = fork(
    new URL("../../../../test-support/workflow-owner.ts", import.meta.url),
    [f.repoRoot, mode],
    { execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] },
  );
  t.after(() => child.kill("SIGKILL"));
  await once(child, "message");
  return child;
}

test("step done and step set work with a free lock", async (t) => {
  const { f, step, out } = await setup(t);
  assert.equal(await step(["done", "1", "ready", "--note", "By hand"]), 0);
  assert.equal(await step(["set", "1", "check", "--note=-again"]), 0);
  assert.deepEqual(out, [
    'Issue #1: The run is now at step "approve".',
    'Issue #1: The run is now at step "check".',
  ]);
  const { history } = await f.state();
  assert.deepEqual(
    history.slice(1).map(({ exit, by, note }) => [exit, by, note]),
    [
      ["ready", "maintainer", "By hand"],
      [undefined, "maintainer", "-again"],
    ],
  );
});

test("a live process that waits in advance serves both commands", async (t) => {
  const { f, step, out } = await setup(t);
  await owner(t, f, "live");
  assert.equal(await step(["set", "1", "check"]), 0);
  assert.deepEqual(out, ['Issue #1: The run is now at step "check".']);
  assert.equal((await f.state()).history.length, 2);
});

for (const mode of ["silent", "after-take", "after-write", "before-answer"])
  test(`the change happens once when the owner dies: ${mode}`, async (t) => {
    const { f, step, out } = await setup(t);
    const child = await owner(t, f, mode);
    const gone = once(child, "exit", { signal: AbortSignal.timeout(20_000) });
    if (mode === "silent") setTimeout(() => child.kill("SIGKILL"), 500);
    assert.equal(await step(["done", "1", "ready"]), 0);
    await gone;
    assert.deepEqual(out, ['Issue #1: The run is now at step "approve".']);
    const { history } = await f.state();
    assert.equal(history.filter((entry) => entry.request).length, 1);
  });

test("a live process without step commands gets a clear answer", async (t) => {
  const { f, step, err } = await setup(t);
  await owner(t, f, "silent");
  assert.equal(await step(["done", "1", "ready"], { takeMs: 0 }), 1);
  assert.match(err.join("\n"), /does not serve step commands/);
  assert.equal((await f.state()).step, "check");
});

test("the command works from a linked worktree", async (t) => {
  const { f, step } = await setup(t);
  const worktree = join(f.dir, "linked");
  const added = await runCommand(
    "git",
    ["worktree", "add", "--detach", worktree],
    { cwd: f.repoRoot, env: f.env },
  );
  assert.equal(added.code, 0, added.stderr);
  assert.equal(await step(["done", "1", "ready"], { repoRoot: worktree }), 0);
  assert.equal((await f.state()).step, "approve");
});

test("a refused guard prints its error output", async (t) => {
  const { f, step, err } = await setup(t);
  await step(["set", "1", "approve"]);
  assert.equal(await step(["done", "1", "approved"]), 1);
  assert.match(err.join("\n"), /guard refused[\s\S]*No approval file/);
  assert.equal((await f.state()).step, "approve");
});

test("unknown names list the valid ones", async (t) => {
  const { step, err } = await setup(t);
  assert.equal(await step(["done", "1", "nope"]), 1);
  assert.match(err.pop()!, /Exits: ready\./);
  assert.equal(await step(["set", "1", "nope"]), 1);
  assert.match(err.pop()!, /Steps: prepare, check, approve, finish\./);
});

test("an issue without a workflow run is an error", async (t) => {
  const { f, step, err } = await setup(t);
  assert.equal(await step(["done", "2", "ready"]), 1);
  assert.match(err.join("\n"), /Issue #2: .*no workflow run/);
  await assert.rejects(fs.access(join(f.repoRoot, ".patchmill/runs/issue-2")));
});

test("bad arguments print the usage", async () => {
  for (const args of [
    [],
    ["move", "1", "x"],
    ["done", "0", "x"],
    ["done", "1"],
    ["done", "1", "x", "y"],
    ["done", "1", "x", "--note"],
    ["done", "1", "x", "--force"],
  ]) {
    const err: string[] = [];
    const output = {
      stdout: () => {},
      stderr: (line: string) => err.push(line),
    };
    assert.equal(await main(args, { output }), 1);
    assert.match(err.join("\n"), /Usage: patchmill step done/);
  }
});
