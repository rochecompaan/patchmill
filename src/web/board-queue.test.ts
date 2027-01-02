import assert from "node:assert/strict";
import { test } from "node:test";
import { boardIssue } from "../../test-support/board-fixture.ts";
import type { Milestone } from "../host/types.ts";
import type { TrackedIssue } from "../kernel/workflow-state.ts";
import type { IssueSummary, PullRequest } from "./api-types.ts";
import {
  buildBoardQueue,
  eligibleIssues,
  type QueueIssue,
  type QueueRanking,
} from "./board-queue.ts";

const M: Milestone = { title: "M", state: "open", dueOn: null };

function item(
  number: number,
  status: TrackedIssue["status"] = "ready",
  extra: {
    createdAt?: string;
    milestone?: Milestone;
    openBlockers?: number | null;
    summary?: Partial<IssueSummary>;
  } = {},
): QueueIssue {
  const issue = boardIssue(number);
  const columns = {
    ready: "ready",
    inProgress: "planning",
    done: "code",
    needsInfo: "triage",
    unsuitable: "triage",
    untriaged: "triage",
  } as const;
  return {
    issue: {
      ...issue,
      comments: [],
      status,
      milestone: extra.milestone ?? null,
      ...(extra.createdAt ? { createdAt: extra.createdAt } : {}),
    },
    summary: {
      number,
      title: issue.title,
      url: issue.url,
      labels: [],
      column: columns[status],
      status: "none",
      live: false,
      terminal: false,
      phase: null,
      step: null,
      elapsedSeconds: null,
      blockedReason: null,
      waitingReason: null,
      waits: [],
      commentCount: null,
      pullRequests: [],
      documentLinks: [],
      artifacts: [],
      ...extra.summary,
    },
    openBlockers:
      extra.openBlockers === undefined ? 0 : (extra.openBlockers ?? null),
  };
}
const planPull = {
  number: 42,
  label: "Plan PR #42",
  url: "https://github.com/owner/repo/pull/42",
  state: "open",
  kind: "plan",
} as const satisfies PullRequest;

/** A ranking of `order`, each `[item, group]`. */
function ranking(
  order: readonly (readonly [QueueIssue, string?])[],
  extra: Partial<QueueRanking> = {},
): QueueRanking {
  return {
    ranked: order.map(([{ issue }, group]) => ({
      issue,
      reason: `reason ${issue.number}`,
      ...(group ? { group } : {}),
    })),
    groups: new Map(),
    groupOrder: [],
    note: null,
    pending: false,
    nextKnown: true,
    ...extra,
  };
}
/** Each section as `name: ready | waiting`. */
const shape = (
  issues: readonly QueueIssue[],
  order: Parameters<typeof ranking>[0],
  extra?: Partial<QueueRanking>,
) =>
  buildBoardQueue(issues, ranking(order, extra)).sections.map(
    ({ name, ready, waiting }) =>
      `${name}: ${ready.map((l) => l.issue)} | ${waiting.map((l) => l.issue)}`,
  );

test("eligible issues follow the rules of the runner, oldest first", () => {
  const at = (day: number) => ({ createdAt: `2026-01-0${day}T00:00:00Z` });
  assert.deepEqual(
    eligibleIssues([
      item(9, "ready", at(2)),
      item(3, "ready", at(2)),
      item(5, "inProgress", at(3)),
      item(7, "ready", at(1)),
      item(10, "ready", { summary: { live: true } }),
      item(11, "ready", { openBlockers: 1 }),
      item(12, "ready", { openBlockers: null }),
      item(13, "ready", { summary: { pullRequests: [planPull] } }),
      item(14, "needsInfo"),
      item(15, "done"),
      item(16, "untriaged"),
    ]).map((issue) => issue.number),
    [7, 9, 3, 5],
  );
});

test("a line says what the issue waits for", () => {
  const review = { column: "review", pullRequests: [planPull] } as const;
  const cases: [QueueIssue, string | null][] = [
    [item(1, "untriaged"), "waits for triage"],
    [item(2, "needsInfo"), "waits for an answer"],
    [item(3, "done"), "waits for the pull request to merge"],
    [item(4, "ready", { openBlockers: 1 }), "waits for another issue"],
    [item(5, "ready", { openBlockers: 3 }), "waits for 3 other issues"],
    [
      item(6, "ready", { openBlockers: null }),
      "waits: its dependencies cannot be read",
    ],
    [
      item(7, "ready", { summary: review }),
      "waits for planning pull request #42",
    ],
    [item(8), "cannot start now"],
    // Started issues.
    [
      item(9, "needsInfo", {
        summary: {
          column: "blocked",
          status: "blocked",
          blockedReason: "The run needs attention.",
        },
      }),
      "waits for an answer",
    ],
    [
      item(10, "inProgress", { summary: { ...review, status: "paused" } }),
      "waits for planning pull request #42",
    ],
    [item(11, "inProgress", { openBlockers: 1 }), "waits for another issue"],
    [item(12, "inProgress"), null],
    [
      item(13, "needsInfo", { summary: { column: "planning", live: true } }),
      null,
    ],
  ];
  const queue = buildBoardQueue(
    cases.map(([issue]) => issue),
    ranking([]),
  );
  const lines = [
    ...queue.started,
    ...queue.sections.flatMap((section) => [
      ...section.ready,
      ...section.waiting,
    ]),
  ].sort((a, b) => a.issue - b.issue);
  assert.deepEqual(
    lines.map((line) => [line.issue, line.waitsFor]),
    cases.map(([issue, text]) => [issue.summary.number, text]),
  );
});

test("a started issue that is eligible keeps its true place", () => {
  const [resumed, ready] = [item(1, "inProgress"), item(2)];
  const queue = buildBoardQueue(
    [resumed, ready],
    ranking([[resumed], [ready]]),
  );
  assert.equal(queue.next, 1);
  assert.deepEqual(queue.started, [
    { issue: 1, place: 1, reason: "reason 1", waitsFor: null },
  ]);
  assert.deepEqual(queue.sections[0]!.ready, [
    { issue: 2, place: 2, reason: "reason 2", waitsFor: null },
  ]);
});

test("sections follow the ranked order, and waiting groups fit between", () => {
  const [a, b, c] = [item(1), item(2), item(3)];
  const wait = item(9, "needsInfo");
  const groups = (name: string, groupOrder: string[]) => ({
    groups: new Map([[9, name]]),
    groupOrder,
  });
  // A group can show twice: its waiting issues are in the first section.
  assert.deepEqual(
    shape(
      [a, b, c, wait],
      [
        [a, "A"],
        [b, "B"],
        [c, "A"],
      ],
      groups("A", ["A"]),
    ),
    ["A: 1 | 9", "B: 2 | ", "A: 3 | "],
  );
  const two = [
    [a, "A"],
    [b, "B"],
  ] as const;
  assert.deepEqual(shape([a, b, wait], two, groups("W", ["A", "W", "B"])), [
    "A: 1 | ",
    "W:  | 9",
    "B: 2 | ",
  ]);
  assert.deepEqual(shape([a, b, wait], two, groups("W", ["W", "A", "B"])), [
    "W:  | 9",
    "A: 1 | ",
    "B: 2 | ",
  ]);
  assert.deepEqual(shape([a, b, wait], two, groups("A", ["B", "A"])), [
    "A: 1 | 9",
    "B: 2 | ",
  ]);
  // The two runs disagree: the ranked order stays, and the others follow.
  assert.deepEqual(shape([a, b, wait], two, groups("W", ["B", "A", "W"])), [
    "A: 1 | ",
    "B: 2 | ",
    "W:  | 9",
  ]);
});

test("issues without a group get a heading that fits them", () => {
  const [plain, grouped] = [item(1), item(2)];
  const planned = item(3, "needsInfo", { milestone: M });
  const wait = item(4, "needsInfo");
  assert.deepEqual(shape([plain, planned], [[plain]]), ["Queue: 1 | 3"]);
  assert.deepEqual(shape([plain, grouped, wait], [[grouped, "A"], [plain]]), [
    "A: 2 | ",
    "No milestone: 1 | 4",
  ]);
  assert.deepEqual(shape([grouped, planned], [[grouped, "A"]]), [
    "A: 2 | ",
    "Other issues:  | 3",
  ]);
});

test("a milestone section counts every issue of the milestone", () => {
  const build = (closed: Partial<Milestone>) => {
    const milestone = { ...M, ...closed };
    const bug = item(1, "ready", { milestone });
    const ready = item(2, "ready", { milestone });
    const rest = [
      item(3, "inProgress", { milestone }),
      item(4, "needsInfo", { milestone }),
      item(5, "needsInfo"),
    ];
    return buildBoardQueue(
      [bug, ready, ...rest],
      ranking([
        [bug, "Bugs and retro"],
        [ready, "M"],
      ]),
    ).sections.map((section) => section.progress);
  };
  const counts = { started: 1, ready: 2, waiting: 1 };
  assert.deepEqual(build({ closedIssues: 5 }), [
    null,
    { closed: 5, ...counts },
    null,
  ]);
  assert.deepEqual(build({})[1], { closed: null, ...counts });
  assert.equal(build({ state: "closed" })[1], null);
});

test("the groups run names issues that the ranking run did not cover", () => {
  const only = item(1);
  const [w1, w2] = [item(8, "needsInfo"), item(9, "needsInfo")];
  const groups = new Map([
    [1, "B"],
    [8, "B"],
    [9, "A"],
  ]);
  const extra = { groups, groupOrder: ["A", "B"] };
  assert.deepEqual(shape([only, w1, w2], [[only]], extra), [
    "A:  | 9",
    "B: 1 | 8",
  ]);
  assert.deepEqual(shape([w1, w2], [], extra), ["A:  | 9", "B:  | 8"]);
});

test("section ids are unique and stable", () => {
  const [a, b, c] = [item(1), item(2), item(3)];
  const ids = () =>
    buildBoardQueue([a, b, c], ranking([[a, "A"], [b], [c, "A"]])).sections.map(
      (section) => section.id,
    );
  assert.equal(new Set(ids()).size, 3);
  assert.deepEqual(ids(), ids());
});

test("an unknown next issue has no mark, and an unknown issue has no line", () => {
  const [a, gone] = [item(1), item(2)];
  const queue = buildBoardQueue(
    [a],
    ranking([[gone], [a]], { nextKnown: false }),
  );
  assert.equal(queue.next, null);
  assert.deepEqual(
    queue.sections.map((s) => s.ready.map((l) => [l.issue, l.place])),
    [[[1, 1]]],
  );
});
