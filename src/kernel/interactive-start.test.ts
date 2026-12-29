import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createHangingPi,
  createTriagePi,
  waitForLaunch,
} from "../../test-support/triage-fixture.ts";
import { parseConfig } from "../config/config.ts";
import { runCommand } from "../process/command.ts";
import { prepareInteractiveRun } from "./interactive-start.ts";
import type { RunOnceDeps } from "./run-once.ts";
import type { TrackedIssue } from "./workflow-state.ts";

const issue = (number: number, state = "open") =>
  ({
    number,
    title: `Issue ${number}`,
    labels: ["agent-ready"],
    comments: [],
    state,
    status: "ready",
    createdAt: "2026-01-01",
  }) as unknown as TrackedIssue;

function deps(options: { issues?: TrackedIssue[]; blockers?: number[] } = {}): {
  deps: RunOnceDeps;
  synced: (number | undefined)[];
} {
  const issues = options.issues ?? [issue(7)];
  const synced: (number | undefined)[] = [];
  return {
    synced,
    deps: {
      repoRoot: "/r",
      now: () => new Date(),
      output: { stdout: () => {}, stderr: () => {} },
      workflow: {
        sync: async (n?: number) => {
          synced.push(n);
        },
        issue: async (n: number) => {
          const found = issues.find((i) => i.number === n);
          if (!found) throw new Error(`Issue #${n} not found`);
          return found;
        },
        openIssues: async () => issues,
      },
      host: {
        listIssueDependencies: async () =>
          (options.blockers ?? []).map((number) => ({
            number,
            state: "open",
            repository: "o/r",
          })),
        repository: async () => ({ owner: "o", repo: "r" }),
        listOpenPullRequests: async () => [],
        pushRepository: async () => "o/r",
      },
    } as unknown as RunOnceDeps,
  };
}
const config = parseConfig({});

test("prepareInteractiveRun refuses what selectRunIssue refuses", async () => {
  const d = deps({ blockers: [1] });
  const start = await prepareInteractiveRun({
    config,
    deps: d.deps,
    issue: 7,
    report: () => {},
    sweep: async () => {},
  });
  assert.equal(start.kind, "refused");
  assert.match(
    start.kind === "refused" ? start.reason : "",
    /Issue #7 is blocked by: o\/r#1/,
  );
});

test("prepareInteractiveRun returns none when no issue is eligible", async () => {
  const d = deps({ issues: [issue(7, "closed")] });
  const start = await prepareInteractiveRun({
    config,
    deps: d.deps,
    report: () => {},
    sweep: async () => {},
  });
  assert.deepEqual(start, { kind: "none" });
});

test("prepareInteractiveRun returns cancelled when the signal aborts during the sweep", async () => {
  const d = deps();
  const controller = new AbortController();
  const start = await prepareInteractiveRun({
    config,
    deps: d.deps,
    issue: 7,
    report: () => {},
    signal: controller.signal,
    sweep: async (input) => {
      assert.equal(input.signal, controller.signal);
      controller.abort();
    },
  });
  assert.deepEqual(start, { kind: "cancelled" });
  assert.deepEqual(d.synced, []);
});

test("prepareInteractiveRun returns cancelled when the signal aborts during a dependency read", async () => {
  const d = deps();
  const controller = new AbortController();
  d.deps.host.listIssueDependencies = async () => {
    controller.abort();
    return [];
  };
  const start = await prepareInteractiveRun({
    config,
    deps: d.deps,
    issue: 7,
    report: () => {},
    signal: controller.signal,
    sweep: async () => {},
  });
  assert.deepEqual(start, { kind: "cancelled" });
});

test("prepareInteractiveRun returns ready with the selected issue", async () => {
  const d = deps();
  const reports: string[] = [];
  const start = await prepareInteractiveRun({
    config,
    deps: d.deps,
    issue: 7,
    report: (line) => reports.push(line),
    sweep: async (input) => input.report("swept"),
  });
  assert.deepEqual(start, { kind: "ready", issue: 7 });
  assert.deepEqual(d.synced, [7]);
  assert.deepEqual(reports, ["swept"]);
});

const withoutProgress = (reports: string[]) =>
  reports.filter((line) => !line.startsWith("Selection: "));

async function withSelectionSkill(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-interactive-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const d = deps({
    issues: [issue(7), { ...issue(8), createdAt: "2026-02-01" }],
  });
  d.deps.repoRoot = root;
  return {
    root,
    d,
    config: parseConfig({ skills: { selection: "skills/selection" } }),
  };
}

test("prepareInteractiveRun reports the selected line with a selection skill", async (t) => {
  const s = await withSelectionSkill(t);
  s.d.deps.piCommand = await createTriagePi(s.root, [
    "```json\n" +
      JSON.stringify({ order: [{ issue: 8, reason: "milestone v1" }] }) +
      "\n```",
  ]);
  const reports: string[] = [];
  const start = await prepareInteractiveRun({
    config: s.config,
    deps: s.d.deps,
    report: (line) => reports.push(line),
    sweep: async () => {},
  });
  assert.deepEqual(start, { kind: "ready", issue: 8 });
  assert.deepEqual(withoutProgress(reports), [
    "Selected issue #8: milestone v1",
  ]);
});

test("prepareInteractiveRun reports the issue that the selection hook ranks first", async (t) => {
  const s = await withSelectionSkill(t);
  // A Pi launch would record itself here; the hook must start none.
  s.d.deps.piCommand = await createTriagePi(s.root, []);
  s.d.deps.runner = runCommand;
  s.d.deps.host.listOpenIssues = async () => [];
  await fs.writeFile(
    join(s.root, "rank.mjs"),
    `console.log('{"order":[{"issue":8,"reason":"milestone v1"}]}');`,
  );
  const reports: string[] = [];
  const start = await prepareInteractiveRun({
    config: parseConfig({ selectionHook: "rank.mjs" }),
    deps: s.d.deps,
    report: (line) => reports.push(line),
    sweep: async () => {},
  });
  assert.deepEqual(start, { kind: "ready", issue: 8 });
  assert.deepEqual(withoutProgress(reports), [
    "Selected issue #8: milestone v1",
  ]);
  await assert.rejects(fs.stat(join(s.root, "launches")), { code: "ENOENT" });
});

test("prepareInteractiveRun returns cancelled when the signal aborts during ranking", async (t) => {
  const s = await withSelectionSkill(t);
  s.d.deps.piCommand = await createHangingPi(s.root);
  const controller = new AbortController();
  const reports: string[] = [];
  const started = prepareInteractiveRun({
    config: s.config,
    deps: s.d.deps,
    report: (line) => reports.push(line),
    signal: controller.signal,
    sweep: async () => {},
  });
  // A failed launch must fail the test, not leave the run waiting.
  await Promise.race([waitForLaunch(s.root), started]);
  controller.abort();
  assert.deepEqual(await started, { kind: "cancelled" });
  assert.deepEqual(withoutProgress(reports), []);
});
