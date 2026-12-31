import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { skippedApprovals } from "../../test-support/approvals.ts";
import { boardIssue, boardPull } from "../../test-support/board-fixture.ts";
import { FakeHost, writeFakeHostState } from "../../test-support/fake-host.ts";
import { startWebFixture } from "../../test-support/web-fixture.ts";
import { DEFAULT_CONFIG } from "../config/config.ts";
import type { Issue, IssueDependency, PullRequest } from "../host/types.ts";
import { rankingInputs } from "../kernel/issue-ranking.ts";
import { selectRunIssue } from "../kernel/issue-selection.ts";
import { LabelWorkflowState } from "../kernel/label-workflow.ts";
import { rankWithHook } from "../kernel/selection-hook.ts";
import { runCommand } from "../process/command.ts";
import type { BoardQueue } from "./api-types.ts";
import { createFileRunDataSource } from "./file-run-data.ts";

const LABELS = DEFAULT_CONFIG.labels;
const at = (
  number: number,
  day: number,
  labels: string[] = [LABELS.ready],
  extra: Partial<Issue> = {},
): Issue => ({
  ...boardIssue(number, labels),
  createdAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`,
  milestone: null,
  ...extra,
});

async function setup(
  t: TestContext,
  input: {
    issues: Issue[];
    dependencies?: Record<string, IssueDependency[]>;
    pullRequests?: PullRequest[];
    /** The body of `rank.mjs`, or a path. */
    hook?: { script: string } | { path: string };
  },
) {
  const repoRoot = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), "patchmill-file-queue-")),
  );
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  const state = join(repoRoot, "host.json");
  writeFakeHostState(state, {
    repository: { owner: "owner", repo: "repo", defaultBranch: "main" },
    issues: input.issues,
    dependencies: input.dependencies ?? {},
    pullRequests: input.pullRequests ?? [],
  });
  const host = new FakeHost(state);
  const config = structuredClone(DEFAULT_CONFIG);
  const { hook } = input;
  if (hook && "script" in hook)
    await fs.writeFile(
      join(repoRoot, "rank.mjs"),
      `import { appendFileSync, readFileSync } from "node:fs";
appendFileSync("runs", "x");
const { issues } = JSON.parse(readFileSync(0));
${hook.script}`,
    );
  if (hook)
    config.selectionHook = "script" in hook ? "rank.mjs" : resolve(hook.path);
  const now = () => new Date("2026-11-14T12:00:00Z");
  const source = createFileRunDataSource({
    repoRoot,
    config,
    host,
    metadata: {
      repository: { name: "owner/repo", url: "https://github.com/owner/repo" },
      baseBranch: "main",
      pushRepository: {
        slug: "owner/repo",
        url: "https://github.com/owner/repo",
      },
    },
    runner: runCommand,
    now,
    warn: () => {},
  });
  t.after(() => source.close?.());
  const workflow = new LabelWorkflowState(host, config.labels);
  return {
    host,
    config,
    source,
    workflow,
    repoRoot,
    hookRuns: async () =>
      (await fs.readFile(join(repoRoot, "runs"), "utf8").catch(() => ""))
        .length,
    /** The choice of the runner. */
    select: () =>
      selectRunIssue({
        host,
        workflow,
        // A planning run whose pull request still waits for review.
        readFacts: async (issue) => {
          const pull = (input.pullRequests ?? []).find((p) =>
            p.headBranch.startsWith(`agent/issue-${issue.number}-`),
          )!;
          return {
            kind: "facts",
            facts: {
              stage: "spec",
              branch: pull.headBranch,
              remoteBranchExists: true,
              worktree: "/worktree",
              baseBranch: "main",
              approvals: skippedApprovals,
              expectedSpecPath: "docs/specs/spec.md",
              expectedPlanPath: "docs/plans/plan.md",
              pullRequest: pull,
            },
          };
        },
        warn: () => {},
        ...rankingInputs({
          config,
          deps: { host, piCommand: "false", repoRoot, now, runner: runCommand },
          report: () => {},
        }),
      }),
  };
}

const placed = (queue: BoardQueue) =>
  [...queue.started, ...queue.sections.flatMap((section) => [...section.ready])]
    .filter((line) => line.place !== null)
    .sort((a, b) => a.place! - b.place!)
    .map((line) => [line.issue, line.reason] as const);

const print = (order: string) =>
  `console.log(JSON.stringify({ order: ${order} }));`;
const byInput = print(
  `issues.map((i) => ({ issue: i.number, reason: "r" + i.number }))`,
);
const byReverse = print(
  `issues.toReversed().map((i) => ({ issue: i.number, reason: "r" + i.number }))`,
);

const mixed = {
  issues: [
    at(20, 9),
    at(12, 4),
    at(11, 3),
    at(10, 2, [LABELS.ready]),
    at(9, 1),
    at(8, 5, [LABELS.needsInfo]),
  ],
  dependencies: {
    9: [
      { repository: "owner/repo", number: 20, state: "open" },
    ] as IssueDependency[],
  },
  pullRequests: [boardPull("agent/issue-10--spec")],
};
for (const [name, input] of Object.entries<Parameters<typeof setup>[1]>({
  "with a hook": { ...mixed, hook: { script: byReverse } },
  "with an issue in progress": {
    ...mixed,
    issues: [...mixed.issues, at(5, 8, [LABELS.inProgress])],
    hook: { script: byReverse },
  },
  "with a failed hook": { ...mixed, hook: { script: "process.exit(3);" } },
  "without a hook": mixed,
  "with equal times and a hook that keeps its input order": {
    // Not in number order: the runner keeps the order of the host.
    issues: [at(4, 1), at(9, 1), at(2, 1)],
    hook: { script: byInput },
  },
  "with one eligible issue": {
    issues: [at(4, 1), at(9, 1, [LABELS.needsInfo])],
    hook: { script: byInput },
  },
}))
  test(`the next issue is the choice of the runner ${name}`, async (t) => {
    const f = await setup(t, input);
    const choice = await f.select();
    assert.equal(choice.kind, "selected");
    if (choice.kind !== "selected") return;
    const { queue } = await f.source.queue!();
    assert.equal(queue.next, choice.issue.number);
    assert.deepEqual(placed(queue)[0], [choice.issue.number, choice.reason]);
  });

test("all places and reasons are those of the kernel ranking", async (t) => {
  const f = await setup(t, {
    issues: [at(1, 1), at(2, 2), at(3, 3), at(4, 4)],
    hook: {
      script: print(
        `[4, 1, 3].map((issue) => ({ issue, reason: "r" + issue }))`,
      ),
    },
  });
  const eligible = await f.workflow.openIssues();
  const ranked = await rankWithHook({
    eligible,
    hook: f.config.selectionHook!,
    repoRoot: f.repoRoot,
    runner: runCommand,
    host: f.host,
    warn: () => {},
  });
  assert.notEqual(ranked, "aborted");
  if (ranked === "aborted") return;
  assert.deepEqual(
    placed((await f.source.queue!()).queue),
    ranked.map((entry) => [entry.issue.number, entry.reason]),
  );
});

test("the hook of this repository names bugs, milestones and the rest", async (t) => {
  const milestone = (title: string) => ({
    milestone: { title, state: "open" as const, dueOn: null, closedIssues: 2 },
  });
  const f = await setup(t, {
    issues: [
      at(1, 1),
      at(2, 2, [LABELS.ready], milestone("M2: Two")),
      at(3, 3, [LABELS.ready], milestone("M1: One")),
      at(4, 4, [LABELS.ready, "bug"]),
      at(5, 5, [LABELS.needsInfo, "bug"], milestone("M1: One")),
    ],
    hook: { path: "scripts/roadmap-selection.mjs" },
  });
  const { queue } = await f.source.queue!();
  assert.equal(queue.note, null);
  assert.deepEqual(
    queue.sections.map(({ name, ready, waiting }) => [
      name,
      ready.map((line) => line.issue),
      waiting.map((line) => line.issue),
    ]),
    [
      ["Bugs and retro", [4], [5]],
      ["M1: One", [3], []],
      ["M2: Two", [2], []],
      ["No milestone", [1], []],
    ],
  );
  assert.deepEqual(queue.sections[1]!.progress, {
    closed: 2,
    started: 0,
    ready: 1,
    waiting: 1,
  });
});

test("only a signed-in request for the queue starts the hook", async (t) => {
  const f = await setup(t, {
    issues: [at(1, 1), at(2, 2)],
    hook: { script: byReverse },
  });
  const web = await startWebFixture(t, { source: f.source });
  await f.source.snapshot();
  assert.equal(
    (await web.request("/api/board", { cookie: web.cookie })).status,
    200,
  );
  assert.equal((await web.request("/api/queue")).status, 401);
  assert.equal(await f.hookRuns(), 0);
  const response = await web.request("/api/queue", { cookie: web.cookie });
  assert.equal(response.status, 200);
  assert.equal(
    (JSON.parse(response.body) as { queue: BoardQueue }).queue.next,
    2,
  );
  assert.equal(await f.hookRuns(), 1);
});
