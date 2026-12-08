import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  done,
  plan,
  setupRun,
  spec,
  type Scenario,
} from "../../test-support/run-once-fixture.ts";

const HOOK = "scripts/setup.sh";

const planThenImplement = [
  { writeFiles: { [plan]: "plan" }, commit: "Plan", push: true, result: done },
  {
    writeFiles: { "login.ts": "code" },
    commit: "Code",
    push: true,
    pullRequest: { draft: false, body: "Closes #9" },
    result: done,
  },
];

/** Seeds the spec and a hook that counts its runs outside the repository. */
async function withHook(c: Scenario, body: string) {
  const counter = join(c.dir, "setup-runs");
  await c.seed({
    [spec]: "spec",
    [HOOK]: `echo run >> '${counter}'\n${body}`,
  });
  c.config.setupHook = HOOK;
  return async () =>
    (await fs.readFile(counter, "utf8").catch(() => "")).split("\n").length - 1;
}

test("runs the setup hook before the first session", async (t) => {
  const c = await setupRun(t, planThenImplement);
  const runs = await withHook(c, "echo installed\n");
  assert.equal((await c.run()).status, "completed");
  assert.equal(await runs(), 1);
  const records = await c.records();
  assert.equal(records.result.sessions.length, 2);
  assert.ok(
    (await records.prompt()).includes(
      `- Worktree setup: Patchmill ran \`bash ${HOOK}\` in this worktree.`,
    ),
  );
  const log = await fs.readFile(
    join(records.dir, "worktree-setup.log"),
    "utf8",
  );
  assert.match(log, /installed/);
  assert.ok(
    c.output.some((line) =>
      line.includes(`Worktree setup: running bash ${HOOK}`),
    ),
  );
});

test("a failing setup hook does not stop the run", async (t) => {
  const c = await setupRun(t, planThenImplement);
  const runs = await withHook(c, "exit 1\n");
  assert.equal((await c.run()).status, "completed");
  // One Run attempt runs a failing hook once, not once per session.
  assert.equal(await runs(), 1);
  const records = await c.records();
  assert.equal(records.result.sessions.length, 2);
  const prompt = await records.prompt();
  assert.ok(prompt.includes("- Worktree setup: "));
  assert.ok(prompt.includes("failed in this worktree (exit code 1)"));
});

test("does not run the hook without a phase session", async (t) => {
  const c = await setupRun(t, [
    {
      writeFiles: { [spec]: "design" },
      commit: "Spec",
      push: true,
      pullRequest: { draft: false, body: "Refs #9" },
      result: done,
    },
  ]);
  c.config.workflow.specApproval.required = true;
  // Run 1 publishes the planning PR.
  assert.equal((await c.run()).status, "stopped");
  const counter = join(c.dir, "setup-runs");
  const hook = join(c.dir, "setup.sh");
  await fs.writeFile(hook, `echo run >> '${counter}'\n`);
  c.config.setupHook = hook;
  // Run 2 stops at the planning gate wait, without a session.
  const second = await c.run(
    { issue: 9 },
    {
      now: () => new Date(2026, 9, 15, 13),
    },
  );
  assert.equal(second.status, "stopped");
  await assert.rejects(fs.stat(counter), { code: "ENOENT" });
});
