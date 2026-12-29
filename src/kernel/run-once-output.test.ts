import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  createHangingPi,
  createTriagePi,
  waitForLaunch,
} from "../../test-support/triage-fixture.ts";
import { acquireLock } from "./lock.ts";
import {
  type Scenario,
  setupRun,
  spec,
  plan,
  done,
} from "../../test-support/run-once-fixture.ts";
import {
  COMMAND_TIMEOUT_ENV,
  MAX_COMMAND_TIMEOUT_ENV,
} from "../pi/command-timeout-extension.ts";

test("dry-run shows the selected issue, workspace and next phase without raw JSON", async (t) => {
  const c = await setupRun(t);
  await c.run({ dryRun: true });
  const text = c.output.join("\n");
  assert.match(text, /Final result:.*Dry run/);
  assert.match(text, /Issue:\s+#9/);
  assert.match(text, /Title:\s+Add login/);
  assert.match(text, /Branch:\s+agent\/issue-9-add-login/);
  assert.ok(text.replace(/\n */g, "").includes(c.worktree));
  assert.match(text, /Next phase:\s+planning/);
  assert.doesNotMatch(text, /"derived"|"kind"/);
  await assert.rejects(fs.stat(c.lockPath), { code: "ENOENT" });
});

test("live planning shows progress and one readable result while raw output stays in logs", async (t) => {
  const c = await setupRun(t, [
    {
      writeFiles: { [spec]: "design" },
      commit: "Spec",
      push: true,
      pullRequest: { draft: true, body: "Refs #9" },
      stdout: "Agent narrative only for the log",
      stderr: "Agent diagnostic only for the log",
      result: done,
    },
  ]);
  c.config.workflow.specApproval.required = true;
  await c.run();
  const text = c.output.join("\n");
  const { dir } = await c.records();
  assert.match(text, /issue #9 · Add login/);
  assert.match(text, /01 planning/);
  assert.match(text, /tokens: task.*total.*time elapsed:/);
  assert.match(text, /Final result:.*Planning PR merge required/);
  assert.match(text, /Issue:\s+#9/);
  assert.match(text, /in-progress/);
  assert.ok(text.includes(spec));
  assert.ok(text.includes("https://example.invalid/pulls/1"));
  const unwrapped = text.replace(/\n */g, "");
  assert.ok(unwrapped.includes(`${dir}/pi.log`));
  assert.ok(unwrapped.includes(`${dir}/sessions`));
  assert.match(text, /Cost: 100 in \/ 20 out tokens, \$0.05/);
  assert.equal(text.split(done.summary).length - 1, 1);
  assert.doesNotMatch(
    text,
    /```json|"status"|Agent narrative|Agent diagnostic/,
  );
  const log = await fs.readFile(`${dir}/pi.log`, "utf8");
  assert.match(log, /Agent narrative only for the log/);
  assert.match(log, /Agent diagnostic only for the log/);
  assert.ok(log.includes(JSON.stringify(done)));
});

test("each phase is visible and implementation produces one final ready-PR result", async (t) => {
  const c = await setupRun(t, [
    {
      writeFiles: { [plan]: "plan" },
      commit: "Plan",
      push: true,
      result: { status: "done", summary: "Plan prepared" },
    },
    { pullRequest: { draft: false, body: "Closes #9" }, result: done },
  ]);
  await c.seed({ [spec]: "design" });
  await c.mutate((s) => s.issues[0]!.labels.push("spec-approved"));
  assert.equal((await c.run()).status, "completed");
  const text = c.output.join("\n");
  assert.match(text, /01 planning/);
  assert.match(text, /02 implementation/);
  assert.match(text, /Final result:.*PR ready/);
  assert.match(text, /agent-done/);
  assert.equal(text.split("Final result:").length - 1, 1);
  assert.match(text, /Cost: 200 in \/ 40 out tokens, \$0.10/);
  const { dir, result } = await c.records();
  assert.equal(result.progress.state, "ended");
  assert.equal(result.progress.outcome.label, "done");
  const history = (await fs.readFile(`${dir}/history.jsonl`, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const progress = history
    .filter((r) => r.kind === "progress")
    .map((r) => r.text);
  assert.deepEqual(progress, c.output);
  assert.deepEqual(
    history.filter((r) => r.kind === "session").map((r) => r.phase),
    ["planning", "implementation"],
  );
  assert.equal(history.at(-1).progress.state, "ended");
});

test("no eligible issue has a readable result instead of silent success", async (t) => {
  const c = await setupRun(t);
  await c.mutate((s) => (s.issues[0]!.labels = []));
  assert.equal((await c.run()).status, "no-work");
  assert.match(c.output.join("\n"), /Final result:.*No eligible issue/);
});

test("a phase session gets the configured command limits", async (t) => {
  // Inherited values, as in a Patchmill agent session, must not win.
  const inherited = {
    [COMMAND_TIMEOUT_ENV]: "1234",
    [MAX_COMMAND_TIMEOUT_ENV]: "4321",
  };
  for (const [name, value] of Object.entries(inherited)) {
    const saved = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    });
  }
  const c = await setupRun(t, [
    {
      writeFiles: { [spec]: "design" },
      commit: "Spec",
      push: true,
      pullRequest: { draft: true, body: "Refs #9" },
      printEnv: [COMMAND_TIMEOUT_ENV, MAX_COMMAND_TIMEOUT_ENV],
      result: done,
    },
  ]);
  c.config.workflow.specApproval.required = true;
  // Non-default values, so the extension's built-in limits cannot hide a gap.
  c.config.pi.commandTimeoutMinutes = 2;
  c.config.pi.maxCommandTimeoutMinutes = 0;
  await c.run();
  const { dir } = await c.records();
  const log = await fs.readFile(`${dir}/pi.log`, "utf8");
  assert.match(log, /^120\n0$/m);
});

async function withSecondIssue(c: Scenario, skill = true) {
  if (skill) c.config.skills.selection = "skills/selection";
  await c.mutate((s) =>
    s.issues.push({
      ...s.issues[0]!,
      number: 10,
      title: "Add logout",
      url: "https://example.invalid/10",
      createdAt: "2026-10-16",
    }),
  );
}

async function writeHook(c: Scenario, script: string) {
  const path = join(c.deps.repoRoot, c.config.selectionHook!);
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, script);
}

const ranking = (issue: number, reason: string) =>
  "```json\n" + JSON.stringify({ order: [{ issue, reason }] }) + "\n```";

test("dry run shows the selection reason", async (t) => {
  const c = await setupRun(t);
  await withSecondIssue(c, false);
  await c.run({ dryRun: true });
  const text = c.output.join("\n");
  assert.match(text, /Issue:\s+#9/);
  assert.match(text, /Selection:\s+oldest eligible issue/);
  assert.doesNotMatch(text, /Selected issue/);
});

test("dry run with a selection skill shows the skill's reason", async (t) => {
  const c = await setupRun(t);
  await withSecondIssue(c);
  const piCommand = await createTriagePi(c.dir, [ranking(10, "milestone v1")]);
  const outcome = await c.run({ dryRun: true }, { piCommand });
  assert.deepEqual(
    { status: outcome.status, issue: "issue" in outcome && outcome.issue },
    { status: "dry-run", issue: 10 },
  );
  const text = c.output.join("\n");
  assert.match(text, /Selection:\s+milestone v1/);
  assert.doesNotMatch(text, /Selected issue/);
});

test("dry run with a selection hook shows the hook's reason", async (t) => {
  const c = await setupRun(t);
  // The skill is also set: the hook must win.
  await withSecondIssue(c);
  c.config.selectionHook = "scripts/rank";
  await writeHook(
    c,
    `echo '{"order":[{"issue":10,"reason":"milestone v1"}]}'\n`,
  );
  const piCommand = await createTriagePi(c.dir, [ranking(9, "skill")]);
  const outcome = await c.run({ dryRun: true }, { piCommand });
  assert.deepEqual(
    { status: outcome.status, issue: "issue" in outcome && outcome.issue },
    { status: "dry-run", issue: 10 },
  );
  const text = c.output.join("\n");
  assert.match(text, /Selection:\s+milestone v1/);
  assert.match(text, /^Selection: ranking 2 issues with scripts\/rank\.$/m);
  assert.doesNotMatch(text, /Warning:/);
  await assert.rejects(fs.stat(join(c.dir, "launches")), { code: "ENOENT" });
});

test("a failed selection hook starts the oldest issue", async (t) => {
  const c = await setupRun(t);
  await withSecondIssue(c);
  c.config.selectionHook = "scripts/missing";
  const piCommand = await createTriagePi(c.dir, [ranking(10, "skill")]);
  const outcome = await c.run({ dryRun: true }, { piCommand });
  assert.equal("issue" in outcome && outcome.issue, 9);
  assert.equal(
    c.output.filter((line) =>
      line.startsWith("Warning: Selection hook failed: script not found:"),
    ).length,
    1,
  );
  await assert.rejects(fs.stat(join(c.dir, "launches")), { code: "ENOENT" });
});

test("a run with a selection hook prints the selected line", async (t) => {
  const c = await setupRun(t, [
    { result: { status: "needs-input", summary: "Q" } },
  ]);
  await withSecondIssue(c, false);
  c.config.selectionHook = "scripts/rank";
  await writeHook(
    c,
    `echo '{"order":[{"issue":10,"reason":"milestone v1"}]}'\n`,
  );
  const outcome = await c.run();
  assert.equal("issue" in outcome && outcome.issue, 10);
  assert.ok(c.output.includes("Selected issue #10: milestone v1"));
});

test("a selection skill run reports eligibility and ranking progress", async (t) => {
  const c = await setupRun(t);
  await withSecondIssue(c);
  const piCommand = await createTriagePi(c.dir, [ranking(10, "milestone v1")]);
  const stdout: string[] = [];
  const stderr: string[] = [];
  await c.run(
    { dryRun: true },
    {
      piCommand,
      output: { stdout: (s) => stdout.push(s), stderr: (s) => stderr.push(s) },
    },
  );
  // Progress goes to stderr, so the dry-run result on stdout stays the same.
  assert.deepEqual(
    stdout.filter((line) => line.startsWith("Selection: ")),
    [],
  );
  assert.match(stdout.join("\n"), /Issue:\s+#10/);
  const progress = stderr.filter((line) => line.startsWith("Selection: "));
  assert.equal(progress.length, 4, progress.join("\n"));
  assert.equal(progress[0], "Selection: checking 2 candidate issues.");
  assert.match(progress[1]!, /^Selection: 2 of 2 eligible after \d+ s\.$/);
  assert.equal(progress[2], "Selection: ranking 2 issues with the skill.");
  assert.match(
    progress[3]!,
    /^Selection: skill finished after \d+ s; log: \S+session-1\.log$/,
  );
});

test("a run with a selection skill prints the selected line", async (t) => {
  const c = await setupRun(t);
  await withSecondIssue(c);
  // The ranking ranks #9; the planning session that follows gets no result.
  const piCommand = await createTriagePi(c.dir, [ranking(9, "milestone v1")]);
  const outcome = await c.run({}, { piCommand });
  assert.equal("issue" in outcome && outcome.issue, 9);
  assert.ok(c.output.includes("Selected issue #9: milestone v1"));
});

test("an explicit run with a selection skill prints no selected line", async (t) => {
  const c = await setupRun(t, [
    { result: { status: "needs-input", summary: "Q" } },
  ]);
  await withSecondIssue(c);
  await c.run({ issue: 9 });
  assert.doesNotMatch(c.output.join("\n"), /Selected issue/);
  await assert.rejects(fs.stat(join(c.dir, "launches")), { code: "ENOENT" });
});

test("an abort during ranking returns no-work without a claim", async (t) => {
  const c = await setupRun(t);
  await withSecondIssue(c);
  const piCommand = await createHangingPi(c.dir);
  const controller = new AbortController();
  const run = c.run({ signal: controller.signal }, { piCommand });
  // A failed launch must fail the test, not leave the run waiting.
  await Promise.race([waitForLaunch(c.dir), run]);
  controller.abort();
  assert.deepEqual(await run, { status: "no-work" });
  assert.doesNotMatch(c.output.join("\n"), /No eligible issue|Selected issue/);
  assert.deepEqual(
    c.host.state().issues.map((issue) => issue.labels),
    [["agent-ready"], ["agent-ready"]],
  );
  await assert.rejects(fs.stat(c.lockPath), { code: "ENOENT" });
});

test("with a selection skill, an issue that another run holds is skipped", async (t) => {
  const c = await setupRun(t);
  await withSecondIssue(c);
  await fs.mkdir(dirname(c.lockPath), { recursive: true });
  const held = await acquireLock(c.lockPath, { now: c.deps.now });
  t.after(() => held.release());
  const piCommand = await createTriagePi(c.dir, []);
  await c.run({ dryRun: true }, { piCommand });
  const text = c.output.join("\n");
  assert.match(text, /Issue #9: another Run attempt is active; skipping it\./);
  assert.match(text, /Issue:\s+#10/);
  assert.match(text, /Selection:\s+only eligible issue/);
  await assert.rejects(fs.stat(join(c.dir, "launches")), { code: "ENOENT" });
});

test("a dry run cancelled during the winner's dependency read reports no result", async (t) => {
  const c = await setupRun(t);
  await c.mutate((s) => (s.issues[0]!.openBlockerCount = 0));
  const controller = new AbortController();
  const host = Object.create(c.host) as typeof c.host;
  host.listIssueDependencies = async (n) => {
    controller.abort();
    return c.host.listIssueDependencies(n);
  };
  const outcome = await c.run(
    { dryRun: true, signal: controller.signal },
    { host },
  );
  assert.deepEqual(outcome, { status: "no-work" });
  assert.doesNotMatch(c.output.join("\n"), /Dry run/);
});
