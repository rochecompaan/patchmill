import type { Milestone } from "../../host/types.ts";
import type { WorkflowStatus } from "../../kernel/workflow-state.ts";
import type { BoardQueue, IssueSummary } from "../api-types.ts";
import {
  buildBoardQueue,
  isStarted,
  oldestFirst,
  type QueueIssue,
} from "../board-queue.ts";

const FLAWS = "Bugs and retro";
const CONSOLE: Milestone = {
  title: "M2: Web console",
  state: "open",
  dueOn: null,
  closedIssues: 6,
};
const IN_CONSOLE = [298, 227, 206, 233, 210, 250];
/** The eligible sample issues, in their order. */
const ORDER = [
  [268, "bug, no priority label, created 2026-09-24"],
  [206, "milestone M2: Web console, no priority label, created 2026-09-02"],
  [233, "milestone M2: Web console, no priority label, created 2026-09-12"],
  [177, "no milestone, no priority label, created 2026-08-20"],
] as const;
const BLOCKED = new Map([
  [194, 1],
  [232, 1],
  [234, 1],
  [236, 2],
]);

function status(summary: IssueSummary): WorkflowStatus | "untriaged" {
  if (summary.labels.some(({ name }) => name === "needs-info"))
    return "needsInfo";
  if (summary.column === "triage") return "untriaged";
  if (summary.column === "ready") return "ready";
  return summary.column === "code" ? "done" : "inProgress";
}

/** The fixed queue of `patchmill serve --sample`. */
export function sampleQueue(issues: readonly IssueSummary[]): BoardQueue {
  const items = issues.map(
    (summary): QueueIssue => ({
      issue: {
        number: summary.number,
        title: summary.title,
        body: "",
        labels: summary.labels.map(({ name }) => name),
        state: "open",
        url: summary.url,
        author: "sample-reporter",
        createdAt: "2026-09-21T17:05:00Z",
        comments: [],
        status: status(summary),
        milestone: IN_CONSOLE.includes(summary.number) ? CONSOLE : null,
      },
      summary,
      openBlockers: BLOCKED.get(summary.number) ?? 0,
    }),
  );
  const byNumber = new Map(items.map(({ issue }) => [issue.number, issue]));
  const group = (number: number) =>
    byNumber.get(number)?.labels.includes("bug")
      ? FLAWS
      : IN_CONSOLE.includes(number)
        ? CONSOLE.title
        : undefined;
  const notStarted = oldestFirst(
    items
      .filter(({ summary }) => !isStarted(summary))
      .map(({ issue }) => issue),
  );
  return buildBoardQueue(items, {
    ranked: ORDER.flatMap(([number, reason]) => {
      const issue = byNumber.get(number);
      const name = group(number);
      return issue ? [{ issue, reason, ...(name ? { group: name } : {}) }] : [];
    }),
    groups: new Map(
      notStarted.flatMap(({ number }) => {
        const name = group(number);
        return name ? [[number, name] as const] : [];
      }),
    ),
    groupOrder: [FLAWS, CONSOLE.title],
    note: null,
    pending: false,
    nextKnown: true,
  });
}
