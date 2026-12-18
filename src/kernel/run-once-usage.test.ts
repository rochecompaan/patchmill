import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  implement,
  plan,
  setupRun,
  spec,
  type Scenario,
} from "../../test-support/run-once-fixture.ts";
import type { WorkflowState } from "./workflow-state.ts";

/** A fake recorder whose calls go to `calls`, in order with `sync` and `openIssues`. */
function trace(c: Scenario) {
  const calls: string[] = [];
  const workflow = c.deps.workflow;
  const traced: WorkflowState = Object.create(workflow) as WorkflowState;
  traced.sync = async (issue) => {
    calls.push("sync");
    return workflow.sync(issue);
  };
  traced.openIssues = async () => {
    calls.push("openIssues");
    return workflow.openIssues();
  };
  const usage = {
    async beforeSelection() {
      calls.push("beforeSelection");
    },
    async sourceEnded(dir: string) {
      let result = false;
      try {
        await fs.access(join(dir, "result.json"));
        result = true;
      } catch {
        /* No result. */
      }
      calls.push(`sourceEnded ${result ? "with" : "without"} result`);
      ended.push(dir);
    },
  };
  const ended: string[] = [];
  return { calls, ended, overrides: { workflow: traced, usage } };
}

test("runOneIssue without an issue records usage before the conflict search", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const traced = trace(c);
  assert.equal((await c.run({}, traced.overrides)).status, "completed");
  const before = traced.calls.indexOf("beforeSelection");
  assert.equal(traced.calls.indexOf("sync"), 0);
  assert.equal(before, 1);
  assert.ok(traced.calls.indexOf("openIssues") > before);
  assert.deepEqual(
    traced.calls.filter((call) => call.startsWith("sourceEnded")),
    ["sourceEnded with result"],
  );
  assert.deepEqual(traced.ended, [(await c.records()).dir]);
});

test("runOneIssue with an issue does not record usage before selection", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const traced = trace(c);
  await c.run({ issue: 9 }, traced.overrides);
  assert.equal(traced.calls.includes("beforeSelection"), false);
  assert.equal(
    traced.calls.filter((call) => call.startsWith("sourceEnded")).length,
    1,
  );
});

test("runOneIssue ends the usage source when the attempt throws", async (t) => {
  const c = await setupRun(t);
  const traced = trace(c);
  // As in run-once-held-lock.test.ts: writing result.json throws.
  c.deps.git.fetch = async () => {
    const root = dirname(c.lockPath);
    const runId = (await fs.readdir(root)).find((name) => name !== "lock")!;
    await fs.mkdir(join(root, runId, "result.json"));
    throw new Error("fetch failed");
  };
  await assert.rejects(c.run({ issue: 9 }, traced.overrides), {
    code: "EISDIR",
  });
  assert.equal(traced.ended.length, 1);
  assert.equal(dirname(traced.ended[0]!), dirname(c.lockPath));
});
