import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boardIssue,
  boardObservation,
  boardPull,
} from "../../test-support/board-fixture.ts";
import {
  projectBoardIssue,
  associatePullRequests,
} from "./board-projection.ts";
import type { WorkflowStatus } from "../kernel/workflow-state.ts";
import type { IssueSummary } from "./api-types.ts";

const prs = (branch: string) =>
  associatePullRequests({
    issue: 9,
    candidates: [boardPull(branch)],
    observed: null,
    pushRepository: "owner/repo",
    baseBranch: "main",
  }).pullRequests;
const input = (
  roles: WorkflowStatus[] = [],
  run = boardObservation(),
  pullRequests: IssueSummary["pullRequests"] = [],
) => ({ issue: boardIssue(), roles, run, pullRequests, documentLinks: [] });

test("each current workflow input selects its board column", () => {
  const cases = [
    [input(), "triage"],
    [input(["needsInfo"]), "triage"],
    [input(["ready"]), "ready"],
    [input(["inProgress"]), "planning"],
    [
      input([], boardObservation({ live: true, state: "deriving" })),
      "planning",
    ],
    [
      input([], boardObservation({ live: true, state: "planning" })),
      "planning",
    ],
    [input([], boardObservation(), prs("agent/issue-9--spec")), "review"],
    [input([], boardObservation(), prs("agent/issue-9--plan")), "review"],
    [
      input([], boardObservation({ live: true, state: "implementation" })),
      "implementing",
    ],
    [input(["done"]), "code"],
    [input([], boardObservation(), prs("agent/issue-9-title")), "code"],
    [input([], boardObservation({ state: "blocked", live: true })), "blocked"],
    [
      input([], boardObservation({ state: "ended", outcomeRole: "needsInfo" })),
      "blocked",
    ],
    [
      input([], boardObservation({ state: "ended", phase: "implementation" })),
      "triage",
    ],
  ] as const;
  for (const [value, want] of cases) {
    assert.equal(projectBoardIssue(value)?.column, want);
    assert.equal(projectBoardIssue({ ...value, roles: ["unsuitable"] }), null);
    assert.equal(
      projectBoardIssue({
        ...value,
        run: { ...value.run, outcomeRole: "needsInfo" },
      })?.column,
      "blocked",
    );
  }
});

test("slugged planning pull requests keep their spec and plan kinds", () => {
  for (const [branch, kind] of [
    ["agent/issue-9-add-login--spec", "spec"],
    ["agent/issue-9-add-login--plan", "plan"],
  ] as const) {
    const pullRequests = prs(branch);
    assert.deepEqual(
      pullRequests.map((pr) => pr.kind),
      [kind],
    );
    assert.equal(
      projectBoardIssue(input([], boardObservation(), pullRequests))?.column,
      "review",
    );
  }
});

test("furthest step wins adjacent conflicts and unsuitable excludes blocked live issues", () => {
  const cases = [
    [input(["needsInfo", "ready"]), "ready"],
    [input(["ready", "inProgress"]), "planning"],
    [
      input(["inProgress"], boardObservation(), prs("agent/issue-9--spec")),
      "review",
    ],
    [
      input(
        [],
        boardObservation({ live: true, state: "implementation" }),
        prs("agent/issue-9--plan"),
      ),
      "implementing",
    ],
    [
      input(
        ["done"],
        boardObservation({ live: true, state: "implementation" }),
      ),
      "code",
    ],
    [
      input(["done"], boardObservation({ state: "blocked", live: true })),
      "blocked",
    ],
  ] as const;
  for (const [value, want] of cases)
    assert.equal(projectBoardIssue(value)?.column, want);
  assert.equal(
    projectBoardIssue(
      input(
        ["done", "unsuitable"],
        boardObservation({ state: "blocked", live: true }),
      ),
    ),
    null,
  );
});

test("PR association rejects foreign heads, wrong bases, and neighboring issue numbers", () => {
  const valid = boardPull();
  const result = associatePullRequests({
    issue: 9,
    candidates: [
      valid,
      valid,
      boardPull("agent/issue-90-title", { number: 43 }),
      boardPull("agent/issue-9--plan", {
        number: 44,
        headRepository: "foreign/repo",
      }),
      boardPull("agent/issue-9-title", { number: 45, baseBranch: "release" }),
    ],
    observed: boardPull("agent/issue-9-title", { number: 46 }),
    pushRepository: "OWNER/repo",
    baseBranch: "main",
  });
  assert.deepEqual(
    result.pullRequests.map((p) => [p.number, p.kind]),
    [[42, "spec"]],
  );
  assert.deepEqual(result.branches, ["agent/issue-9--spec"]);
  const historical = associatePullRequests({
    issue: 9,
    candidates: [],
    observed: boardPull(undefined, { state: "merged" }),
    pushRepository: "owner/repo",
    baseBranch: "main",
  });
  assert.equal(
    projectBoardIssue(input([], boardObservation(), historical.pullRequests))
      ?.column,
    "triage",
  );
});

test("current Ready resets historical done and inProgress without live-phase or PR evidence", () => {
  for (const outcomeRole of ["done", "inProgress"] as const) {
    const summary = projectBoardIssue(
      input(
        ["ready"],
        boardObservation({ state: "ended", outcomeRole, stage: "plan" }),
      ),
    )!;
    assert.equal(summary.column, "ready");
    assert.equal(summary.status, "none");
    assert.equal(summary.phase, null);
  }
});

test("board JSON redacts private summaries and incomplete attempts explain their state", () => {
  const summary = projectBoardIssue(
    input(
      [],
      boardObservation({
        state: "ended",
        outcomeRole: "needsInfo",
        summary: "/private/run token-secret",
      }),
    ),
  )!;
  assert.equal(summary.blockedReason, "The run needs attention.");
  assert.doesNotMatch(JSON.stringify(summary), /private|token-secret/);
  assert.equal(
    projectBoardIssue(input([], boardObservation({ incomplete: true })))
      ?.blockedReason,
    "Run ended before recording a result.",
  );
});

test("a paused run shows as paused in its phase's column, not as blocked", () => {
  for (const [phase, column] of [
    ["planning", "planning"],
    ["implementation", "implementing"],
  ] as const) {
    const summary = projectBoardIssue(
      input(
        ["inProgress"],
        boardObservation({
          state: "ended",
          phase,
          paused: true,
          outcomeRole: "inProgress",
          summary: "Run paused.",
        }),
      ),
    )!;
    assert.equal(summary.column, column);
    assert.equal(summary.status, "paused");
    assert.equal(summary.blockedReason, null);
  }
});

test("waiting issues stay in their phase column with newest wait reason", () => {
  const w1 = {
    id: "r:question:1",
    kind: "question" as const,
    reason: "Question",
    startedAt: "2026-11-14T12:00:01.000Z",
    terminalOnly: false,
  };
  const w2 = {
    id: "r:dialog:2",
    kind: "dialog" as const,
    reason: "Approve planning",
    startedAt: "2026-11-14T12:00:05.000Z",
    terminalOnly: false,
  };
  // Multiple waits: newest wait reason wins.
  const planning = projectBoardIssue(
    input(
      ["inProgress"],
      boardObservation({
        live: true,
        state: "planning",
        phase: "planning",
        stage: "spec",
        waits: [w1, w2],
      }),
    ),
  )!;
  assert.equal(planning.column, "planning");
  assert.equal(planning.phase, "spec");
  assert.equal(planning.status, "waiting");
  assert.equal(planning.waitingReason, "Approve planning");
  assert.deepEqual(planning.waits, [w1, w2]);

  // Live blocked guidance wait stays in implementing, not blocked.
  const guidance = projectBoardIssue(
    input(
      ["inProgress"],
      boardObservation({
        live: true,
        state: "blocked",
        phase: "implementation",
        waits: [
          {
            id: "r:guidance:1",
            kind: "guidance",
            reason: "Needs your guidance",
            startedAt: "2026-11-14T12:00:10.000Z",
            terminalOnly: false,
          },
        ],
      }),
    ),
  )!;
  assert.equal(guidance.column, "implementing");
  assert.equal(guidance.phase, "implement");
  assert.equal(guidance.status, "waiting");
  assert.equal(guidance.waitingReason, "Needs your guidance");
  assert.equal(guidance.blockedReason, null);

  // Warm-cache gate-wait AND suspended gate recheck (state: deriving with open gate wait) project to review.
  for (const state of ["gate-wait", "deriving"] as const) {
    const gate = projectBoardIssue(
      input(
        ["inProgress"],
        boardObservation({
          live: true,
          state,
          stage: "plan",
          waits: [
            {
              id: "r:gate:1",
              kind: "gate",
              reason: "Merge the plan PR",
              startedAt: "2026-11-14T12:00:10.000Z",
              terminalOnly: false,
            },
          ],
        }),
      ),
    )!;
    assert.equal(gate.column, "review");
    assert.equal(gate.phase, "plan-review");
    assert.equal(gate.status, "waiting");
    assert.equal(gate.waitingReason, "Merge the plan PR");
  }

  // Warm-cache review-wait (empty cached pullRequests, inProgress role) projects to code / code-review.
  const review = projectBoardIssue(
    input(
      ["inProgress"],
      boardObservation({
        live: true,
        state: "review-wait",
        waits: [
          {
            id: "r:review:1",
            kind: "review",
            reason: "Merge the PR",
            startedAt: "2026-11-14T12:00:20.000Z",
            terminalOnly: false,
          },
        ],
      }),
    ),
  )!;
  assert.equal(review.column, "code");
  assert.equal(review.phase, "code-review");
  assert.equal(review.status, "waiting");
  assert.equal(review.waitingReason, "Merge the PR");

  // Unattended blocked run (no guidance wait) still maps to blocked column.
  const unattendedBlocked = projectBoardIssue(
    input(
      ["inProgress"],
      boardObservation({
        live: true,
        state: "blocked",
        phase: "implementation",
        waits: [],
      }),
    ),
  )!;
  assert.equal(unattendedBlocked.column, "blocked");
  assert.equal(unattendedBlocked.status, "blocked");
  assert.equal(unattendedBlocked.waitingReason, null);
});

test("labels carry their host colour, or none", () => {
  const issue = {
    ...boardIssue(9, ["bug", "constructor"]),
    labelColors: { bug: "#d73a4a" },
  };
  assert.deepEqual(projectBoardIssue({ ...input(), issue })?.labels, [
    { name: "bug", color: "#d73a4a" },
    { name: "constructor", color: null },
  ]);
});

test("the comment count is the host's, or unknown", () => {
  const issue = boardIssue(9, []);
  assert.equal(
    projectBoardIssue({ ...input(), issue: { ...issue, commentCount: 3 } })
      ?.commentCount,
    3,
  );
  assert.equal(projectBoardIssue({ ...input(), issue })?.commentCount, null);
});
