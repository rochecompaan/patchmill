/**
 * The Patchmill roadmap order of eligible issues, for the
 * patchmill-roadmap-selection skill. Sort keys, each used only on a tie of
 * the previous one:
 *
 * 1. Group: `bug` or `retro` label, then a roadmap milestone (`M<n>: ...`),
 *    then another open milestone, then no milestone. A closed milestone
 *    counts as no milestone.
 * 2. Roadmap milestone number, lowest first (group 2 only).
 * 3. Highest priority label: critical, high, medium, low, none.
 * 4. Creation time, oldest first.
 */

const PRIORITIES = ["critical", "high", "medium", "low"];
const ROADMAP = /^M(\d+):/;

/**
 * @param {Array<{number: number, labels: Array<{name: string}>, milestone: {title: string, state: string} | null, created_at: string}>} issues
 *   The open issues, as the GitHub REST issue list returns them.
 * @param {number[]} eligible The issue numbers to rank.
 * @returns {Array<{issue: number, reason: string}>}
 */
export function rankRoadmapIssues(issues, eligible) {
  const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
  const ranked = [];
  const unlisted = [];
  for (const number of new Set(eligible)) {
    const issue = byNumber.get(number);
    if (issue) ranked.push(sortKey(issue));
    else unlisted.push(number);
  }
  ranked.sort(compare);
  return [
    ...ranked.map((key) => ({ issue: key.number, reason: reason(key) })),
    ...unlisted.map((issue) => ({
      issue,
      reason: "not in the open issue list; ranked last",
    })),
  ];
}

function sortKey(issue) {
  const labels = issue.labels.map((label) => label.name);
  const milestone =
    issue.milestone?.state === "open" ? issue.milestone.title : undefined;
  const roadmap = milestone?.match(ROADMAP);
  const flaw = ["bug", "retro"].find((label) => labels.includes(label));
  const group = flaw ? 1 : roadmap ? 2 : milestone ? 3 : 4;
  const priority = PRIORITIES.findIndex((name) =>
    labels.includes(`priority:${name}`),
  );
  return {
    number: issue.number,
    group,
    flaw,
    milestone,
    roadmapNumber: group === 2 ? Number(roadmap[1]) : 0,
    priority: priority === -1 ? PRIORITIES.length : priority,
    created: issue.created_at,
  };
}

function compare(a, b) {
  return (
    a.group - b.group ||
    a.roadmapNumber - b.roadmapNumber ||
    a.priority - b.priority ||
    Date.parse(a.created) - Date.parse(b.created) ||
    a.number - b.number
  );
}

function reason(key) {
  const group =
    key.group === 1
      ? key.flaw
      : key.group === 4
        ? "no milestone"
        : `milestone ${key.milestone}`;
  const priority =
    key.priority < PRIORITIES.length
      ? `priority:${PRIORITIES[key.priority]}`
      : "no priority label";
  return `${group}, ${priority}, created ${key.created.slice(0, 10)}`;
}
