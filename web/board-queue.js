import { el } from "./dom.js";
import { issueLine } from "./board-parts.js";
import { presentationFor } from "./state.js";
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** @typedef {import('../src/web/api-types.ts').QueueLine} QueueLine */
/** @typedef {import('../src/web/api-types.ts').QueueSection} QueueSection */
/** @typedef {import('./board-parts.js').LineNote} LineNote */
/**
 * What the reader opened: the issues that show the reason for their place, and
 * the sections that show their waiting issues.
 * @typedef {{ reasons: ReadonlySet<number>, waiting: ReadonlySet<string> }} Opened
 */

/** @param {number} count */
const issues = (count) => (count === 1 ? "1 issue" : `${count} issues`);

/** What a started issue does now. @param {IssueSummary} issue @param {QueueLine} line */
function startedNotes(issue, line) {
  /** @type {LineNote[]} */ const notes = [];
  if (issue.blockedReason)
    notes.push({ text: issue.blockedReason, kind: "is-stop" });
  else if (issue.step && presentationFor(issue).showStep)
    notes.push({ text: issue.step });
  if (line.waitsFor) notes.push({ text: line.waitsFor });
  return notes.length ? notes : [{ text: "in progress" }];
}

/**
 * The place of an issue. A button when it can show a reason.
 * @param {Document} doc @param {QueueLine} line
 * @param {{ next: boolean, started: boolean, open: boolean }} state
 */
function placeMark(doc, line, { next, started, open }) {
  if (line.place === null) {
    const mark = el(
      doc,
      "span",
      started ? "place is-dot" : "place is-held",
      started ? "" : "–",
    );
    mark.setAttribute("aria-hidden", "true");
    return mark;
  }
  // The next issue always shows its reason.
  if (next) return el(doc, "span", "place", line.place);
  const button = el(doc, "button", "place", line.place);
  button.type = "button";
  button.dataset.place = String(line.issue);
  button.dataset.action = "toggle-place";
  button.title = line.reason ?? "";
  button.setAttribute("aria-label", `Place ${line.place}: ${line.reason}`);
  button.setAttribute("aria-expanded", String(open));
  return button;
}

/** @param {Document} doc @param {NonNullable<QueueSection["progress"]>} progress */
function renderProgress(doc, progress) {
  const node = el(doc, "div", "progress");
  const bar = el(doc, "div", "progress-bar");
  bar.setAttribute("aria-hidden", "true");
  const text = el(doc, "p", "progress-text");
  for (const [kind, count, word] of /** @type {const} */ ([
    ["closed", progress.closed, "closed"],
    ["started", progress.started, "in progress"],
    ["ready", progress.ready, "ready"],
    ["waiting", progress.waiting, "not ready"],
  ])) {
    if (!count) continue;
    const part = el(doc, "i", `is-${kind}`);
    part.style.flexGrow = String(count);
    bar.append(part);
    const item = el(doc, "span");
    item.append(el(doc, "i", `is-${kind}`), `${count} ${word}`);
    text.append(item);
  }
  node.append(bar, text);
  return node;
}

/**
 * @param {Document} doc @param {string} id @param {string} name
 * @param {HTMLElement} summary the size of the section
 */
function renderLot(doc, id, name, summary) {
  const node = el(doc, "section", "lot");
  node.setAttribute("aria-label", name);
  const head = el(doc, "header", "lot-head");
  const title = el(doc, "h2", "lot-title", name);
  title.dataset.stageHeading = id;
  head.append(title, summary);
  const body = el(doc, "div", "lot-body");
  node.append(head, body);
  return { node, body };
}

/**
 * The issues in the order in which Patchmill starts them.
 * @param {Document} doc @param {import('../src/web/api-types.ts').QueueResponse} data
 * @param {Opened} opened
 */
export function renderQueue(doc, { issues: summaries, queue }, opened) {
  const root = el(doc, "div", "queue");
  const byNumber = new Map(summaries.map((issue) => [issue.number, issue]));
  /** @param {"ol" | "ul"} tag @param {readonly QueueLine[]} lines @param {boolean} [started] */
  const list = (tag, lines, started = false) => {
    const node = el(doc, tag, "lines");
    for (const line of lines) {
      const issue = byNumber.get(line.issue);
      if (!issue) continue;
      const next = line.issue === queue.next;
      const open = opened.reasons.has(line.issue);
      const notes = started
        ? startedNotes(issue, line)
        : line.waitsFor
          ? [{ text: line.waitsFor }]
          : [];
      if (next)
        notes.push({
          text: `${started ? "Resumes" : "Starts"} next: ${line.reason}`,
          kind: "is-reason",
        });
      else if (line.reason !== null && open)
        notes.push({ text: line.reason, kind: "is-reason" });
      const lead = placeMark(doc, line, { next, started, open });
      const row = issueLine(doc, issue, { lead, notes });
      if (next) row.classList.add("is-next");
      node.append(row);
    }
    return node;
  };

  if (queue.note) root.append(el(doc, "p", "queue-note", queue.note));
  if (queue.started.length) {
    const count = el(doc, "p", "lot-count", issues(queue.started.length));
    const { node, body } = renderLot(doc, "started", "In progress", count);
    body.append(list("ul", queue.started, true));
    root.append(node);
  }
  for (const { id, name, ready, waiting, progress } of queue.sections) {
    const { node, body } = renderLot(
      doc,
      id,
      name,
      progress
        ? renderProgress(doc, progress)
        : el(doc, "p", "lot-count", issues(ready.length + waiting.length)),
    );
    if (ready.length) body.append(list("ol", ready));
    if (ready.length && waiting.length) {
      const open = opened.waiting.has(id);
      const button = el(
        doc,
        "button",
        "held",
        `${waiting.length} not ready to start`,
      );
      button.type = "button";
      button.dataset.waiting = id;
      button.dataset.action = "toggle-waiting";
      button.setAttribute("aria-expanded", String(open));
      // The focus of an issue that moves into the closed list goes here.
      if (!open)
        button.dataset.holds = waiting.map(({ issue }) => issue).join(" ");
      body.append(button);
      if (open) body.append(list("ul", waiting));
    } else if (waiting.length) body.append(list("ul", waiting));
    root.append(node);
  }
  if (!queue.started.length && !queue.sections.length)
    root.append(el(doc, "p", "queue-note", "Nothing here"));
  return root;
}
