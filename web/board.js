import { el, icon, externalLink } from "./dom.js";
import { renderLabel } from "./labels.js";
import { STAGES, runMarkers, stateClass } from "./board-parts.js";
import { issueButton } from "./issue-text.js";
import { renderQueue } from "./board-queue.js";
import { renderRows } from "./board-rows.js";
import { presentationFor } from "./state.js";
/** @typedef {import('../src/web/api-types.ts').BoardResponse} BoardResponse */
/** @typedef {{ view: import('./preferences.js').BoardView, opened: ReadonlySet<import('../src/web/api-types.ts').ColumnId> } & import('./board-queue.js').Opened} BoardOptions */
/** @param {Document} doc @param {import('../src/web/api-types.ts').IssueSummary} issue */
function card(doc, issue) {
  const cardClass = stateClass(issue);
  const node = el(doc, "article", "card" + (cardClass ? " " + cardClass : ""));
  node.dataset.issueCard = String(issue.number);
  const main = el(doc, "a", "card-main");
  main.href = "#/issue/" + issue.number;
  main.append(
    el(doc, "div", "card-num", "#" + issue.number),
    el(doc, "div", "card-title", issue.title),
  );
  node.append(main);
  if (issue.step && presentationFor(issue).showStep)
    node.append(el(doc, "div", "card-step", issue.step));
  if (issue.blockedReason)
    node.append(el(doc, "div", "card-error", "− " + issue.blockedReason));
  const markers = el(doc, "div", "card-row");
  markers.append(...runMarkers(doc, issue));
  if (markers.childElementCount) node.append(markers);
  const labels = el(doc, "div", "card-row");
  for (const label of issue.labels) labels.append(renderLabel(doc, label));
  if (labels.childElementCount) node.append(labels);
  const links = el(doc, "div", "card-row card-links");
  links.append(issueButton(doc, issue, "link"));
  for (const link of issue.documentLinks)
    links.append(
      externalLink(doc, link.kind === "spec" ? "Spec" : "Plan", link.url),
    );
  for (const a of issue.artifacts.filter(
    (a) => a.kind === "spec" || a.kind === "plan",
  )) {
    const link = el(doc, "a", "", a.kind === "spec" ? "Spec" : "Plan");
    link.href = `#/issue/${issue.number}?artifact=${encodeURIComponent(a.id)}`;
    links.append(link);
  }
  for (const pr of issue.pullRequests)
    links.append(externalLink(doc, pr.label, pr.url));
  node.append(links);
  return node;
}
/** @param {Document} doc @param {-1 | 1} direction */
function arrow(doc, direction) {
  const side = direction < 0 ? "left" : "right";
  const button = el(doc, "button", `board-arrow is-${side}`);
  button.type = "button";
  // Hidden until the board is on screen and its width is known.
  button.hidden = true;
  button.dataset.action = `board-${side}`;
  button.setAttribute(
    "aria-label",
    direction < 0 ? "Earlier stages" : "Later stages",
  );
  button.append(icon(doc, `icon-${side}`));
  return button;
}
/** @param {Document} doc @param {BoardResponse} data */
function renderColumns(doc, data) {
  const board = el(doc, "div", "board");
  board.dataset.scroller = "board";
  for (const [id, name, description] of STAGES) {
    const issues = data.issues.filter((i) => i.column === id);
    const col = el(doc, "section", "col");
    col.setAttribute("aria-label", name);
    const head = el(doc, "header", "col-head"),
      title = el(doc, "div", "col-title");
    title.append(
      el(doc, "span", "", name),
      el(doc, "span", "col-count", issues.length),
    );
    head.append(title, el(doc, "div", "col-desc", description));
    const cards = el(doc, "div", "cards");
    cards.dataset.column = id;
    for (const issue of issues) cards.append(card(doc, issue));
    if (!issues.length)
      cards.append(el(doc, "div", "col-empty", "Nothing here"));
    col.append(head, cards);
    board.append(col);
  }
  return [board, arrow(doc, -1), arrow(doc, 1)];
}
/** @param {Document} doc @param {BoardResponse & { queue?: import('../src/web/api-types.ts').BoardQueue | undefined }} data @param {BoardOptions} [options] */
export function renderBoard(
  doc,
  data,
  { view, opened, reasons, waiting } = {
    view: "columns",
    opened: new Set(),
    reasons: new Set(),
    waiting: new Set(),
  },
) {
  const section = el(doc, "section", "board-shell");
  const loading = view === "queue" && !data.queue;
  // Without its view, the note is no board, and Queue keeps its position.
  if (!loading) section.dataset.boardView = view;
  section.setAttribute("aria-label", "Issues");
  section.append(icon(doc, "sym-wheel", "board-watermark"));
  if (view === "rows") section.append(renderRows(doc, data, opened));
  else if (view === "queue") {
    const { queue } = data;
    if (queue)
      section.append(
        renderQueue(doc, { ...data, queue }, { reasons, waiting }),
      );
    else {
      const note = el(doc, "p", "empty", "Loading the queue…");
      note.setAttribute("role", "status");
      section.append(note);
    }
  } else section.append(...renderColumns(doc, data));
  return section;
}
