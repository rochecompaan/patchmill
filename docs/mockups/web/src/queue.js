// The Queue view: the order in which Patchmill will start issues. The order and
// the reasons come from scripts/roadmap-selection.mjs, this repository's
// Selection skill. Groups follow the same rules.
import { el } from "web/dom.js";
import { runMarkers, stateClass } from "web/board-parts.js";
import { renderLabel } from "web/labels.js";
import { data } from "mock/mode.js";
import { peekButton, peeked } from "mock/peek.js";

const RUNNING = new Set(["planning", "review", "implementing", "code"]);

function groupOf(issue) {
  const names = issue.labels.map((l) => l.name);
  if (names.includes("bug") || names.includes("retro")) return "flaws";
  return data.extra[issue.number].milestone ?? "none";
}
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One issue on one line, like the client's Rows view, with its place. */
function line(doc, issue, { lead, note }) {
  const mark = stateClass(issue);
  const row = el(doc, "li", "line" + (mark ? " " + mark : ""));
  row.dataset.issueCard = String(issue.number);
  row.classList.toggle("is-peeked", issue.number === peeked);
  const main = el(doc, "div", "line-main");
  const link = el(doc, "a", "line-title", issue.title);
  link.href = `#/issue/${issue.number}`;
  main.append(link);
  if (note)
    main.append(
      el(
        doc,
        "span",
        "line-note" + (note === issue.blockedReason ? " is-stop" : ""),
        note,
      ),
    );
  const labels = el(doc, "div", "line-labels");
  for (const item of issue.labels) labels.append(renderLabel(doc, item));
  const state = el(doc, "div", "line-state");
  state.append(...runMarkers(doc, issue));
  row.append(
    lead,
    el(doc, "span", "line-num", `#${issue.number}`),
    main,
    labels,
    state,
    peekButton(doc, issue.number),
  );
  return row;
}

export function renderQueue(doc, board) {
  const root = el(doc, "div", "queue");
  const rank = new Map(
    data.order.map((o, i) => [o.issue, { place: i + 1, ...o }]),
  );
  // Started since the ranking: no longer in the queue.
  const isRunning = (i) =>
    RUNNING.has(i.column) || (i.column === "blocked" && i.phase);
  const queued = board.issues
    .filter((i) => rank.has(i.number) && !isRunning(i))
    .sort((a, b) => rank.get(a.number).place - rank.get(b.number).place);
  const running = board.issues.filter(isRunning);
  const held = board.issues.filter((i) => !isRunning(i) && !rank.has(i.number));
  const milestones = [
    ...new Set(board.issues.map((i) => data.extra[i.number].milestone)),
  ]
    .filter(Boolean)
    .sort();

  root.append(
    section(doc, {
      name: "In progress",
      about: "Already started, so no longer in the queue.",
      kind: "is-running",
      items: running,
      draw: (issue) =>
        line(doc, issue, {
          lead: el(doc, "span", "place is-dot"),
          note: issue.blockedReason ?? issue.step ?? "in progress",
        }),
    }),
  );
  let place = 0;
  for (const [id, name, about] of [
    ["flaws", "Bugs and retro", "Always first, in every milestone."],
    ...milestones.map((m) => {
      const [code, title] = m.split(/:\s*/);
      return [m, code, title ?? ""];
    }),
    ["none", "No milestone", "Last, oldest first."],
  ]) {
    const items = queued.filter((i) => groupOf(i) === id);
    const waiting = held.filter((i) => groupOf(i) === id);
    if (!items.length && !waiting.length) continue;
    root.append(
      section(doc, {
        name,
        about,
        items,
        held: waiting,
        progress: milestones.includes(id)
          ? progress(doc, board, id, isRunning, rank)
          : null,
        draw: (issue) => {
          place += 1;
          const row = line(doc, issue, {
            lead: el(doc, "span", "place", place),
            note:
              place === 1
                ? `Starts next: ${rank.get(issue.number).reason}`
                : undefined,
          });
          row.title = rank.get(issue.number).reason;
          if (place === 1) row.classList.add("is-next");
          return row;
        },
        drawHeld: (issue) =>
          line(doc, issue, {
            lead: el(doc, "span", "place is-held", "–"),
            note:
              issue.column === "blocked"
                ? "waits for another issue"
                : "waits for triage or an answer",
          }),
      }),
    );
  }
  return root;
}

/** Counts every open issue of the milestone, also bugs that are listed above. */
function progress(doc, board, milestone, isRunning, rank) {
  const mine = board.issues.filter(
    (i) => data.extra[i.number].milestone === milestone,
  );
  const closed = data.closed[milestone] ?? 0;
  const running = mine.filter(isRunning).length;
  const ready = mine.filter((i) => !isRunning(i) && rank.has(i.number)).length;
  const parts = [
    ["closed", closed, "done"],
    ["running", running, "in progress"],
    ["ready", ready, "ready"],
    ["held", mine.length - running - ready, "not ready"],
  ].filter(([, count]) => count);
  const node = el(doc, "div", "progress");
  const bar = el(doc, "div", "progress-bar");
  bar.setAttribute("aria-hidden", "true");
  for (const [kind, count] of parts) {
    const part = el(doc, "i", `p-${kind}`);
    part.style.flexGrow = String(count);
    bar.append(part);
  }
  const text = el(doc, "p", "progress-text");
  for (const [kind, count, word] of parts) {
    const item = el(doc, "span", `p-${kind}`);
    item.append(el(doc, "i"), `${count} ${word}`);
    text.append(item);
  }
  node.append(bar, text);
  return node;
}

function section(
  doc,
  { name, about, kind = "", items, held = [], progress, draw, drawHeld },
) {
  const node = el(doc, "section", `lot ${kind}`);
  node.setAttribute("aria-label", name);
  const head = el(doc, "header", "lot-head");
  const title = el(doc, "h2", "lot-title", name);
  head.append(title, el(doc, "p", "lot-about", about));
  if (progress) head.append(progress);
  else
    head.append(
      el(doc, "p", "lot-count", plural(items.length + held.length, "issue")),
    );
  const body = el(doc, "div", "lot-body");
  const list = el(doc, "ol", "lines");
  for (const issue of items) list.append(draw(issue));
  body.append(list);
  if (held.length) {
    const more = el(doc, "details", "held");
    const inner = el(doc, "ul", "lines");
    for (const issue of held) inner.append(drawHeld(issue));
    more.append(
      el(doc, "summary", "", `${held.length} not ready to start`),
      inner,
    );
    body.append(more);
  }
  node.append(head, body);
  return node;
}
