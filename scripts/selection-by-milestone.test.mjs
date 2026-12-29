import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { rankWithHook } from "../src/kernel/selection-hook.ts";
import { runCommand } from "../src/process/command.ts";

const root = join(fileURLToPath(import.meta.url), "../..");

function issue(number, { labels = [], milestone = null, created } = {}) {
  return {
    number,
    title: `Issue ${number}`,
    status: "ready",
    labels: ["agent-ready", ...labels],
    createdAt: created ?? "2026-01-01T00:00:00Z",
    milestone,
  };
}
const open = (title, dueOn = null) => ({ title, state: "open", dueOn });

async function rank(...eligible) {
  const result = await rankWithHook({
    eligible,
    hook: "workflow-scripts/selection/by-milestone.mjs",
    repoRoot: root,
    runner: runCommand,
    host: {
      listOpenIssues: () => assert.fail("the milestones are in the input"),
    },
    warn: (message) => assert.fail(message),
  });
  return result.map(({ issue, ...text }) => ({
    number: issue.number,
    ...text,
  }));
}
const order = async (...issues) =>
  (await rank(...issues)).map(({ number }) => number);

test("ranks milestones by due date, then by title, then the rest", async () => {
  assert.deepEqual(
    await order(
      issue(1, {
        milestone: {
          title: "v0",
          state: "closed",
          dueOn: "2025-01-01T00:00:00Z",
        },
        created: "2026-01-03T00:00:00Z",
      }),
      issue(2, { created: "2026-01-02T00:00:00Z" }),
      issue(3, { milestone: open("Later") }),
      issue(4, { milestone: open("Backlog") }),
      issue(5, { milestone: open("v2", "2026-12-15T00:00:00Z") }),
      // The later calendar date is the earlier moment.
      issue(6, { milestone: open("v3", "2026-12-15T01:00:00+02:00") }),
    ),
    [6, 5, 4, 3, 2, 1],
  );
});

test("keeps the issues of milestones with one due date together", async () => {
  const due = "2026-12-15T00:00:00Z";
  assert.deepEqual(
    await order(
      issue(1, { milestone: open("b", due), labels: ["priority:critical"] }),
      issue(2, { milestone: open("a", due), labels: ["priority:low"] }),
      issue(3, { milestone: open("b", due), labels: ["priority:low"] }),
      issue(4, { milestone: open("a", due), labels: ["priority:high"] }),
    ),
    [4, 2, 1, 3],
  );
});

test("ranks by the highest priority label", async () => {
  assert.deepEqual(
    await order(
      issue(1),
      issue(2, { labels: ["priority:low"] }),
      issue(3, { labels: ["priority:medium"] }),
      issue(4, { labels: ["priority:high"] }),
      issue(5, { labels: ["priority:low", "priority:critical"] }),
    ),
    [5, 4, 3, 2, 1],
  );
});

test("ranks by age as a moment, then by number", async () => {
  assert.deepEqual(
    await order(
      issue(9, { created: "2026-01-01T23:00:00Z" }),
      issue(8, { created: "2026-01-01T23:00:00Z" }),
      issue(7, { created: "2026-01-02T00:30:00+02:00" }),
    ),
    [7, 8, 9],
  );
});

test("gives a reason, and the open milestone as the group", async () => {
  assert.deepEqual(
    await rank(
      issue(1, {
        milestone: open("v1.2", "2026-12-15T00:00:00Z"),
        labels: ["priority:high"],
        created: "2026-11-02T08:00:00Z",
      }),
      issue(2, { milestone: open("Backlog"), created: "2026-11-03T08:00:00Z" }),
      issue(3, { created: "2026-10-20T08:00:00Z" }),
    ),
    [
      {
        number: 1,
        reason:
          "milestone v1.2 (due 2026-12-15), priority:high, created 2026-11-02",
        group: "v1.2",
      },
      {
        number: 2,
        reason: "milestone Backlog, no priority label, created 2026-11-03",
        group: "Backlog",
      },
      {
        number: 3,
        reason: "no milestone, no priority label, created 2026-10-20",
      },
    ],
  );
});
