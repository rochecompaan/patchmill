#!/usr/bin/env node
// A Selection hook: it ranks the eligible issues by milestone, priority, and
// age. To use it, set "selectionHook" in patchmill.config.json to its path. To
// use other rules, copy this file into your repository and edit the copy.
//
// Input (stdin):   {"issues": [{number, title, status, labels, createdAt,
//                  milestone: {title, state, dueOn} | null}]}
// Output (stdout): {"order": [{issue, reason, group?}]}
//
// Sort keys. Each key counts only when the keys before it are equal:
//
// 1. Open milestones with a due date, earliest first. Then open milestones
//    without a due date. Then issues without an open milestone.
// 2. The title of the milestone, so that its issues stay together.
// 3. The highest priority label: critical, high, medium, low, none.
// 4. Creation time, oldest first.
// 5. Issue number.
import { text } from "node:stream/consumers";

const PRIORITIES = [
  "priority:critical",
  "priority:high",
  "priority:medium",
  "priority:low",
];

function sortKey(issue) {
  // A closed milestone counts as no milestone.
  const milestone = issue.milestone?.state === "open" ? issue.milestone : null;
  const priority = PRIORITIES.findIndex((name) => issue.labels.includes(name));
  return {
    issue,
    milestone,
    group: milestone ? (milestone.dueOn ? 0 : 1) : 2,
    // Dates can have different time zones, so compare the moments.
    due: milestone?.dueOn ? Date.parse(milestone.dueOn) : 0,
    title: milestone?.title ?? "",
    priority: priority === -1 ? PRIORITIES.length : priority,
    created: Date.parse(issue.createdAt),
  };
}

function compare(a, b) {
  return (
    a.group - b.group ||
    a.due - b.due ||
    a.title.localeCompare(b.title, "en") ||
    a.priority - b.priority ||
    a.created - b.created ||
    a.issue.number - b.issue.number
  );
}

const day = (date) => date.slice(0, 10);

function entry({ issue, milestone, priority }) {
  const due = milestone?.dueOn ? ` (due ${day(milestone.dueOn)})` : "";
  const reason = [
    milestone ? `milestone ${milestone.title}${due}` : "no milestone",
    PRIORITIES[priority] ?? "no priority label",
    `created ${day(issue.createdAt)}`,
  ].join(", ");
  return {
    issue: issue.number,
    reason,
    ...(milestone ? { group: milestone.title } : {}),
  };
}

const { issues } = JSON.parse(await text(process.stdin));
const order = issues.map(sortKey).sort(compare).map(entry);
console.log(JSON.stringify({ order }));
