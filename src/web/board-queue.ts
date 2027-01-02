import type { RankedIssue } from "../kernel/issue-order.ts";
import type { TrackedIssue } from "../kernel/workflow-state.ts";
import type {
  BoardQueue,
  ColumnId,
  IssueSummary,
  QueueLine,
  QueueSection,
} from "./api-types.ts";

export type QueueIssue = {
  issue: TrackedIssue;
  summary: IssueSummary;
  /** Null when the dependencies cannot be read. */
  openBlockers: number | null;
};
export type QueueRanking = {
  /** Every eligible issue once, in final order. */
  ranked: readonly RankedIssue[];
  /** Groups of the groups run, for issues that the ranking run did not cover. */
  groups: ReadonlyMap<number, string>;
  /** The groups of the groups run, in order, without repeats. */
  groupOrder: readonly string[];
  note: string | null;
  pending: boolean;
  nextKnown: boolean;
};

const STARTED_COLUMNS: readonly ColumnId[] = [
  "planning",
  "review",
  "implementing",
  "code",
  "blocked",
];
export function isStarted(summary: IssueSummary): boolean {
  return summary.live || STARTED_COLUMNS.includes(summary.column);
}

/** Oldest first, as the runner sorts. Equal times keep their order. */
export function oldestFirst(issues: readonly TrackedIssue[]): TrackedIssue[] {
  return issues.toSorted(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
}

const planningPull = (summary: IssueSummary) =>
  summary.pullRequests.find(
    (pull) => pull.state === "open" && pull.kind !== "implementation",
  );

/** Eligible by the runner's rules, oldest first. Equal times keep their order. */
export function eligibleIssues(issues: readonly QueueIssue[]): TrackedIssue[] {
  return oldestFirst(
    issues
      .filter(
        ({ issue, summary, openBlockers }) =>
          issue.state === "open" &&
          (issue.status === "ready" || issue.status === "inProgress") &&
          openBlockers === 0 &&
          !summary.live &&
          !planningPull(summary),
      )
      .map(({ issue }) => issue),
  );
}

/** The cause of the wait of an issue that is not eligible, or null. */
function waitText({ issue, summary, openBlockers }: QueueIssue): string | null {
  if (summary.live) return null;
  if (issue.status === "untriaged") return "waits for triage";
  if (issue.status === "needsInfo") return "waits for an answer";
  if (issue.status === "done") return "waits for the pull request to merge";
  if (openBlockers === null) return "waits: its dependencies cannot be read";
  if (openBlockers === 1) return "waits for another issue";
  if (openBlockers > 1) return `waits for ${openBlockers} other issues`;
  const pull = planningPull(summary);
  return pull ? `waits for planning pull request #${pull.number}` : null;
}

const openMilestone = ({ issue }: QueueIssue) =>
  issue.milestone?.state === "open" ? issue.milestone : undefined;

/** A section before it has its name. A null group means "without a group". */
type Lot = { group: string | null; ready: QueueLine[]; waiting: QueueLine[] };

/** The queue of the board. A ranked issue that is not in `issues` has no line. */
export function buildBoardQueue(
  issues: readonly QueueIssue[],
  ranking: QueueRanking,
): BoardQueue {
  const known = new Map(issues.map((item) => [item.issue.number, item]));
  const ranked = ranking.ranked.filter(({ issue }) => known.has(issue.number));
  const places = new Map<number, QueueLine>(
    ranked.map(({ issue, reason }, index) => [
      issue.number,
      { issue: issue.number, place: index + 1, reason, waitsFor: null },
    ]),
  );
  const unplaced = (item: QueueIssue, fallback: string | null): QueueLine => ({
    issue: item.issue.number,
    place: null,
    reason: null,
    waitsFor: waitText(item) ?? fallback,
  });

  const started = issues
    .filter(({ summary }) => isStarted(summary))
    .map((item) => places.get(item.issue.number) ?? unplaced(item, null))
    // The next issue first, then the other places.
    .sort(
      (a, b) =>
        (a.place ?? Infinity) - (b.place ?? Infinity) || a.issue - b.issue,
    );

  const lots: Lot[] = [];
  for (const { issue, group: own } of ranked) {
    if (isStarted(known.get(issue.number)!.summary)) continue;
    const group = own ?? ranking.groups.get(issue.number) ?? null;
    let lot = lots.at(-1);
    if (lot?.group !== group) lots.push((lot = newLot(group)));
    lot.ready.push(places.get(issue.number)!);
  }
  const waiting = oldestFirst(
    issues
      .filter(
        ({ issue, summary }) =>
          !isStarted(summary) && !places.has(issue.number),
      )
      .map(({ issue }) => issue),
  );
  addWaitingGroups(lots, waiting, ranking);
  for (const { number } of waiting) {
    const group = ranking.groups.get(number) ?? null;
    let lot =
      group === null
        ? lots.findLast((other) => other.group === null)
        : lots.find((other) => other.group === group);
    if (!lot) lots.push((lot = newLot(group)));
    lot.waiting.push(unplaced(known.get(number)!, "cannot start now"));
  }

  return {
    note: ranking.note,
    pending: ranking.pending,
    next: ranking.nextKnown ? (ranked[0]?.issue.number ?? null) : null,
    started,
    sections: nameSections(lots, issues, places, ranking),
  };
}

const newLot = (group: string | null): Lot => ({
  group,
  ready: [],
  waiting: [],
});

/**
 * Adds a lot for each group that has only waiting issues, after the nearest
 * earlier group of the groups run that has a lot. When the two runs disagree on
 * the order of the groups, these groups follow the ranked ones.
 */
function addWaitingGroups(
  lots: Lot[],
  waiting: readonly TrackedIssue[],
  { groups, groupOrder }: QueueRanking,
) {
  const used = new Set(waiting.map(({ number }) => groups.get(number)));
  const places = groupOrder
    .map((group) => lots.findIndex((lot) => lot.group === group))
    .filter((at) => at >= 0);
  const agree = places.every((at, i) => i === 0 || places[i - 1]! < at);
  for (const [index, group] of groupOrder.entries()) {
    if (!used.has(group) || lots.some((lot) => lot.group === group)) continue;
    if (!agree) {
      const last = lots.findLastIndex((lot) => lot.group !== null);
      lots.splice(last + 1, 0, newLot(group));
      continue;
    }
    const earlier = groupOrder
      .slice(0, index)
      .findLast((name) => lots.some((lot) => lot.group === name));
    const at =
      earlier === undefined
        ? 0
        : lots.findIndex((lot) => lot.group === earlier) + 1;
    lots.splice(at, 0, newLot(group));
  }
}

function nameSections(
  lots: readonly Lot[],
  issues: readonly QueueIssue[],
  places: ReadonlyMap<number, QueueLine>,
  ranking: QueueRanking,
): QueueSection[] {
  const byNumber = new Map(issues.map((item) => [item.issue.number, item]));
  const ungrouped = lots
    .filter((lot) => lot.group === null)
    .flatMap((lot) => [...lot.ready, ...lot.waiting]);
  const anyGroup =
    ranking.groups.size > 0 || ranking.ranked.some(({ group }) => group);
  const otherName = !anyGroup
    ? "Queue"
    : ungrouped.some(({ issue }) => openMilestone(byNumber.get(issue)!))
      ? "Other issues"
      : "No milestone";
  const seen = new Map<string | null, number>();
  return lots.map(({ group, ready, waiting }) => {
    const nth = (seen.get(group) ?? 0) + 1;
    seen.set(group, nth);
    return {
      id: group === null ? `${nth}` : `${nth}:${group}`,
      name: group ?? otherName,
      ready,
      waiting,
      progress: group === null ? null : progress(group, issues, places),
    };
  });
}

/** Counts every issue of the milestone on the board, in any section. */
function progress(
  title: string,
  issues: readonly QueueIssue[],
  places: ReadonlyMap<number, QueueLine>,
): QueueSection["progress"] {
  const mine = issues.filter((item) => openMilestone(item)?.title === title);
  if (!mine.length) return null;
  const started = mine.filter(({ summary }) => isStarted(summary)).length;
  const ready = mine.filter(
    ({ issue, summary }) => !isStarted(summary) && places.has(issue.number),
  ).length;
  return {
    closed: openMilestone(mine[0]!)?.closedIssues ?? null,
    started,
    ready,
    waiting: mine.length - started - ready,
  };
}
