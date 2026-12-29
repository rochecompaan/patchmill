import assert from "node:assert/strict";
import { test } from "node:test";
import { rankRoadmapIssues } from "./roadmap-selection-lib.mjs";

/** An issue as Patchmill gives it to a Selection hook. */
function issue(number, { labels = [], milestone = null, created } = {}) {
  return {
    number,
    title: `Issue ${number}`,
    status: "ready",
    labels,
    milestone,
    createdAt:
      created ?? `2026-01-${String(number).padStart(2, "0")}T00:00:00Z`,
  };
}
const open = (title) => ({ title, state: "open", dueOn: null });

const order = (issues) => rankRoadmapIssues(issues).map(({ issue }) => issue);

test("ranks bugs and retros, then roadmap milestones, other milestones, and the rest", () => {
  const issues = [
    issue(1),
    issue(2, { milestone: open("Backlog") }),
    issue(3, { milestone: open("M2: Control plane") }),
    issue(4, { labels: ["retro"] }),
    issue(5, { labels: ["bug"], milestone: open("M1: Runner") }),
    issue(6, { milestone: open("M1: Runner") }),
  ];
  assert.deepEqual(order(issues), [4, 5, 6, 3, 2, 1]);
});

test("orders roadmap milestones by number as integers", () => {
  const issues = [
    issue(1, { milestone: open("M10: Later") }),
    issue(2, { milestone: open("M9: Sooner") }),
  ];
  assert.deepEqual(order(issues), [2, 1]);
});

test("a closed milestone counts as no milestone", () => {
  const issues = [
    issue(1),
    issue(2, {
      milestone: { title: "M1: Done", state: "closed", dueOn: null },
    }),
    issue(3, { milestone: open("Backlog") }),
  ];
  assert.deepEqual(order(issues), [3, 1, 2]);
});

test("orders by the highest priority label, then by age", () => {
  const issues = [
    issue(1),
    issue(2, { labels: ["priority:low"] }),
    issue(3, { labels: ["priority:low", "priority:critical"] }),
    issue(4, { labels: ["priority:high"] }),
    issue(5, { labels: ["priority:high"], created: "2025-12-01T00:00:00Z" }),
  ];
  assert.deepEqual(order(issues), [3, 5, 4, 2, 1]);
});

test("track labels do not change the order", () => {
  const issues = [
    issue(2, { labels: ["track:deployment"] }),
    issue(1, { labels: ["track:devx"] }),
  ];
  assert.deepEqual(order(issues), [1, 2]);
});

test("reasons name the group, milestone, priority, and age", () => {
  const issues = [
    issue(1, { milestone: open("M1: Runner"), labels: ["priority:high"] }),
    issue(2, { milestone: open("Backlog") }),
    issue(3, { labels: ["bug"], milestone: open("M1: Runner") }),
    issue(4),
  ];
  assert.deepEqual(rankRoadmapIssues(issues), [
    {
      issue: 3,
      reason: "bug, no priority label, created 2026-01-03",
      group: "Bugs and retro",
    },
    {
      issue: 1,
      reason: "milestone M1: Runner, priority:high, created 2026-01-01",
      group: "M1: Runner",
    },
    {
      issue: 2,
      reason: "milestone Backlog, no priority label, created 2026-01-02",
      group: "Backlog",
    },
    { issue: 4, reason: "no milestone, no priority label, created 2026-01-04" },
  ]);
});
