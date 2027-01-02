// Makes the mockup data: real open issues (issues.json) plus the eight example
// runs of `patchmill serve --sample`. Run states and threads are made up.
import {
  buildBoardQueue,
  isStarted,
  oldestFirst,
} from "../../../../src/web/board-queue.ts";
import { markdownBlocks } from "../../../../src/web/markdown-blocks.ts";

const REPO = "https://github.com/rochecompaan/patchmill";
const RUNS = [227, 250, 210, 276, 263, 231, 173, 247];
/** Label colours as they are on GitHub. */
const COLORS = {
  bug: "#d73a4a",
  enhancement: "#a2eeef",
  retro: "#c5def5",
  "agent-ready": "#2ea043",
  "needs-info": "#8957e5",
  "in-progress": "#fbca04",
  blocked: "#d876e3",
  "priority:critical": "#cf222e",
  "priority:high": "#db6d28",
  "priority:medium": "#d29922",
  "priority:low": "#8b949e",
  "track:deployment": "#1d76db",
  "track:devx": "#5319e7",
};
const M1 = "M1: Runner loop and workflow engine";
const M2 = "M2: Shared control plane and per-issue workflows";
/** Closed and open counts come from GitHub; open issues are counted here. */
const MILESTONE_CLOSED = { [M1]: 5 };
const RUN_MILESTONES = { 227: M1, 250: M1, 231: M1, 210: M2 };

/** Markdown to blocks, with images kept as their own block. */
export function richBlocks(markdown) {
  const blocks = [];
  let rest = markdown.replace(/^(\s*[-*] )\[ \] /gm, "$1☐ ");
  const image = /^!\[([^\]]*)\]\(([^)\s]+)\)[ \t]*$/m;
  for (let m = image.exec(rest); m; m = image.exec(rest)) {
    blocks.push(...markdownBlocks(rest.slice(0, m.index)));
    blocks.push({ kind: "image", alt: m[1], src: m[2] });
    rest = rest.slice(m.index + m[0].length);
  }
  return [...blocks, ...markdownBlocks(rest)];
}

/** Made-up comments with pictures, to show how image content looks. */
const EXTRA_COMMENTS = {
  383: {
    author: "naledi",
    at: "2026-12-10T09:20:00Z",
    body: "This is what I see. The card gives no sign that the issue waits for another one:\n\n![Board columns without a blocked marker](/samples/board-columns.png)\n\nA reason on the card, like this one, would be enough:\n\n![A card that shows its blocked reason](/samples/blocked-card.png)",
  },
};
const RUN_BODIES = {
  227: "The cost report in the pull request covers only the last run of an issue. An issue that needed three runs looks cheaper than it was.\n\n## Expected\n\n- The report adds up all runs of the issue.\n- Each run has its own line.",
  250: "Start a brainstorm for this issue from the web page. The agent asks questions first and writes nothing.",
};

function summary(issue, column, status) {
  return {
    number: issue.number,
    title: issue.title,
    url: `${REPO}/issues/${issue.number}`,
    labels: issue.labels.map((name) => ({
      name,
      color: COLORS[name] ?? "#6e7681",
    })),
    column,
    status,
    terminal: false,
    live: false,
    phase: null,
    step: null,
    elapsedSeconds: null,
    blockedReason: null,
    waitingReason: null,
    waits: [],
    pullRequests: [],
    documentLinks: [],
    artifacts: [],
  };
}

function runFor(status, now) {
  const at = (minutes) => new Date(now - minutes * 60_000).toISOString();
  if (status === "done")
    return {
      startedAt: at(190),
      activeSince: null,
      finishedAt: at(42),
      outcome: "completed",
      reason: null,
    };
  if (status === "blocked")
    return {
      startedAt: at(95),
      activeSince: null,
      finishedAt: at(12),
      outcome: "stopped",
      reason:
        "The implementation branch has a commit that is not on the pull request head.",
    };
  return {
    startedAt: at(48),
    activeSince: at(48),
    finishedAt: null,
    outcome: "active",
    reason: null,
  };
}

function columnOf(labels) {
  if (labels.includes("in-progress")) return "planning";
  if (labels.includes("needs-info")) return "triage";
  return labels.includes("agent-ready") ? "ready" : "triage";
}

export function mockData(sample, open, rank) {
  const now = Date.now();
  const issues = [];
  const details = {};
  const extra = {};
  const base = {
    participants: [],
    thread: [],
    finalUsage: null,
    artifacts: [],
    run: null,
    session: null,
  };
  for (const number of RUNS) {
    const from = structuredClone(sample.details[number]);
    const { status } = from.summary;
    // #276 and #263 run in another process; the first four have a Web session.
    const web = ["waiting", "idle"].includes(status) || number === 250;
    from.summary.live = !["done", "blocked"].includes(status);
    from.summary.terminal = number === 263;
    const thread = from.thread;
    if (number === 250) {
      thread.push(...pictureEvents());
    }
    from.summary.commentCount = 0;
    issues.push(from.summary);
    details[number] = {
      ...from,
      run: runFor(status, now),
      thread: web ? [] : thread,
      session: web
        ? {
            id: `s-${number}`,
            startedAt: new Date(now - 48 * 60_000).toISOString(),
            state: status === "working" ? "replying" : "idle",
            status: null,
            question: null,
            ended: null,
            entries: thread,
          }
        : null,
    };
    extra[number] = {
      milestone: RUN_MILESTONES[number] ?? null,
      createdAt: `2026-11-${String(1 + (number % 27)).padStart(2, "0")}T08:00:00Z`,
      author: "rochecompaan",
      blocks: richBlocks(
        RUN_BODIES[number] ??
          "Made-up example run. The issue text would show here.",
      ),
      comments: [],
    };
  }
  for (const issue of open) {
    // The server leaves these off the board.
    if (issue.labels.includes("agent-unsuitable") || details[issue.number])
      continue;
    const item = summary(issue, columnOf(issue.labels), "none");
    issues.push(item);
    details[issue.number] = { ...base, summary: item };
    const comments = [...issue.comments, EXTRA_COMMENTS[issue.number]].filter(
      Boolean,
    );
    item.commentCount = comments.length;
    extra[issue.number] = {
      milestone: issue.milestone,
      createdAt: issue.createdAt,
      author: issue.author,
      blocks: richBlocks(issue.body),
      comments: comments.map((c) => ({
        author: c.author,
        at: c.at,
        blocks: richBlocks(c.body),
      })),
    };
  }
  return {
    repository: { name: "rochecompaan/patchmill", url: REPO },
    issues,
    details,
    extra,
    queue: mockQueue(issues, extra, rank),
    models: MODELS,
    model: { id: "claude-opus-5-6", thinking: "medium" },
  };
}

/** The queue of the server. The order comes from this repository's real hook. */
function mockQueue(issues, extra, rank) {
  const statusOf = {
    triage: "untriaged",
    ready: "ready",
    planning: "inProgress",
    code: "done",
  };
  const items = issues.map((summary) => {
    const labels = summary.labels.map((label) => label.name);
    const { milestone, createdAt } = extra[summary.number];
    return {
      issue: {
        number: summary.number,
        title: summary.title,
        labels,
        state: "open",
        status: labels.includes("needs-info")
          ? "needsInfo"
          : (statusOf[summary.column] ?? "inProgress"),
        createdAt,
        milestone: milestone
          ? {
              title: milestone,
              state: "open",
              dueOn: null,
              closedIssues: MILESTONE_CLOSED[milestone] ?? 0,
            }
          : null,
      },
      summary,
      openBlockers: labels.includes("blocked") ? 1 : 0,
    };
  });
  const byNumber = new Map(items.map(({ issue }) => [issue.number, issue]));
  const notStarted = items.filter(({ summary }) => !isStarted(summary));
  /** The answer of the hook for these issues. */
  const ask = (some) =>
    rank(
      oldestFirst(some.map(({ issue }) => issue)).map((issue) => ({
        ...issue,
        status: "ready",
      })),
    );
  const groups = ask(notStarted).filter(({ group }) => group);
  return buildBoardQueue(items, {
    ranked: ask(
      notStarted.filter(
        ({ issue, openBlockers }) => issue.status === "ready" && !openBlockers,
      ),
    ).map(({ issue, ...rest }) => ({ issue: byNumber.get(issue), ...rest })),
    groups: new Map(groups.map(({ issue, group }) => [issue, group])),
    groupOrder: [...new Set(groups.map(({ group }) => group))],
    note: null,
    pending: false,
    nextKnown: true,
  });
}

/** Example list. The real one comes from Pi's `get_available_models`. */
const LEVELS = ["off", "low", "medium", "high", "xhigh"];
const MODELS = [
  {
    id: "claude-opus-5-6",
    name: "Opus 5.6",
    provider: "claude-bridge",
    levels: LEVELS,
  },
  {
    id: "claude-sonnet-5-6",
    name: "Sonnet 5.6",
    provider: "claude-bridge",
    levels: LEVELS,
  },
  {
    id: "claude-haiku-5-5",
    name: "Haiku 5.5",
    provider: "claude-bridge",
    levels: ["off", "low", "medium", "high"],
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    provider: "openai",
    levels: LEVELS,
  },
];

function pictureEvents() {
  const at = "2026-11-14T11:52:00.000Z";
  return [
    {
      id: "250-pic-1",
      at,
      kind: "message",
      role: "person",
      author: "Naledi",
      note: null,
      blocks: richBlocks(
        "On my phone the board looks like this:\n\n![The board on a phone](/samples/board-mobile.png)",
      ),
    },
  ];
}
