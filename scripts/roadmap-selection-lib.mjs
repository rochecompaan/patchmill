/**
 * The Patchmill roadmap order of eligible issues, for the Selection hook
 * `roadmap-selection.mjs`. Sort keys, each used only on a tie of the previous
 * one:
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
 * @param {Array<{number: number, labels: string[], milestone: {title: string, state: string} | null, createdAt: string}>} issues
 *   The `issues` of the Selection hook input.
 * @returns {Array<{issue: number, reason: string, group?: string}>}
 */
export function rankRoadmapIssues(issues) {
  return issues
    .map(sortKey)
    .sort(compare)
    .map((key) => {
      const group = key.flaw ? "Bugs and retro" : key.milestone;
      return {
        issue: key.number,
        reason: reason(key),
        ...(group ? { group } : {}),
      };
    });
}

function sortKey(issue) {
  const { labels } = issue;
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
    created: issue.createdAt,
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
