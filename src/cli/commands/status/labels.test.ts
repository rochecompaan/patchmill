import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CONFIG_FILE } from "../../../config/config.ts";
import type { IssueDependency } from "../../../host/types.ts";
import {
  fakeGhIssues,
  type FakeGhIssue,
} from "../../../../test-support/fake-gh-issues.ts";
import { main } from "./main.ts";

async function harness(t: TestContext, issues: FakeGhIssue[]) {
  const root = await mkdtemp(join(tmpdir(), "patchmill-status-labels-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, CONFIG_FILE),
    JSON.stringify({ labels: { ready: "queue" } }),
  );
  const gh = fakeGhIssues(issues);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const dependencies = new Map<number, IssueDependency[]>();
  return {
    gh,
    dependencies,
    stdout,
    stderr,
    run(args: string[] = []) {
      stdout.length = 0;
      stderr.length = 0;
      return main(args, {
        repoRoot: root,
        runner: gh.runner,
        color: false,
        timeZone: "UTC",
        host: {
          repository: async () => ({
            owner: "owner",
            repo: "repo",
            defaultBranch: "main",
          }),
          listIssueDependencies: async (n) => dependencies.get(n) ?? [],
        },
        output: {
          stdout: (line) => stdout.push(line),
          stderr: (line) => stderr.push(line),
        },
      });
    },
  };
}

test("labels status --issue prints the label status", async (t) => {
  const h = await harness(t, [
    { number: 5, title: "Add login", labels: ["queue", "bug"] },
  ]);
  assert.equal(await h.run(["--issue", "5"]), 0);
  assert.deepEqual(h.stdout, [
    "#5 Add login",
    "State: Open",
    "Status: Ready",
    "",
    "Labels mode keeps no status history.",
  ]);
  assert.deepEqual(h.stderr, []);
});

test("labels status --issue prints Untriaged without a status label", async (t) => {
  const h = await harness(t, [
    { number: 5, title: "Add login", labels: ["bug"], state: "CLOSED" },
  ]);
  assert.equal(await h.run(["--issue", "5"]), 0);
  assert.deepEqual(h.stdout.slice(1, 3), [
    "State: Closed",
    "Status: Untriaged",
  ]);
});

test("labels status lists open issues with a status label", async (t) => {
  const h = await harness(t, [
    { number: 3, title: "Add login", labels: ["in-progress"] },
    { number: 4, title: "Ship fix", labels: ["queue"] },
    { number: 6, title: "Untriaged issue", labels: ["bug"] },
    { number: 7, title: "Closed", labels: ["queue"], state: "CLOSED" },
  ]);
  h.dependencies.set(4, [
    { repository: "owner/repo", number: 3, state: "open" },
  ]);
  assert.equal(await h.run(), 0);
  assert.deepEqual(h.stdout, [
    "Read from issue labels.",
    "",
    "In Progress (1)",
    "  #3  Add login",
    "",
    "Ready (1)",
    "  #4  Ship fix",
    "      Blocked by #3 (In Progress)",
  ]);
  assert.deepEqual(h.stderr, []);
});

test("labels status with no status labels prints the empty text", async (t) => {
  const h = await harness(t, [
    { number: 6, title: "Untriaged issue", labels: [] },
  ]);
  assert.equal(await h.run(), 0);
  assert.deepEqual(h.stdout, [
    "Read from issue labels.",
    "",
    "No open issues with a Patchmill status label.",
  ]);
});

test("labels status --issue shows blockers of a ready issue", async (t) => {
  const h = await harness(t, [
    { number: 5, title: "Add login", labels: ["queue"] },
    { number: 2, title: "Base", labels: [] },
  ]);
  h.dependencies.set(5, [
    { repository: "owner/repo", number: 2, state: "open" },
  ]);
  assert.equal(await h.run(["--issue", "5"]), 0);
  assert.deepEqual(h.stdout, [
    "#5 Add login",
    "State: Open",
    "Status: Ready",
    "Blocked by #2",
    "",
    "Labels mode keeps no status history.",
  ]);
});

test("labels status --all is refused", async (t) => {
  const h = await harness(t, []);
  assert.equal(await h.run(["--all"]), 1);
  assert.deepEqual(h.stdout, []);
  assert.deepEqual(h.stderr, [
    'patchmill status --all requires workflow.stateTracking "local" or "control-plane". Labels mode reads only open issues.',
  ]);
  assert.deepEqual(h.gh.calls, []);
});

test("labels status --issue errors name the issue", async (t) => {
  const h = await harness(t, []);
  assert.equal(await h.run(["--issue", "5"]), 1);
  assert.equal(h.stderr.length, 1);
  assert.match(h.stderr[0]!, /^Issue #5: .*fake view failure/);
});
