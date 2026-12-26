// The board: the current one, or the proposed one with three views.
import { el } from "web/dom.js";
import { renderBoard as currentBoard } from "web/board.js";
import { boardMarkers } from "web/state.js";
import { PROPOSED } from "mock/mode.js";
import { paintLabel, label } from "mock/rich.js";
import { peekButton, peeked } from "mock/peek.js";
import { renderQueue } from "mock/queue.js";
import { onViewChange, view } from "mock/views.js";

const STAGES = [
  ["triage", "Triage", "Needs triage or more information"],
  ["ready", "Ready", "Ready for an agent"],
  ["planning", "Planning", "Brainstorm, spec or plan in progress"],
  ["review", "Planning review", "Spec or plan pull request open"],
  ["implementing", "Implementing", "Implementation step running"],
  ["code", "Code review", "Implementation pull request open"],
  ["blocked", "Blocked", "Stopped by an error or another issue"],
];
const ROW_LIMIT = 6;
const opened = new Set();

export function renderBoard(doc, board) {
  return PROPOSED ? proposed(doc, board) : currentBoard(doc, board);
}

function proposed(doc, board) {
  const root = el(doc, "section", `board-page view-${view}`);
  root.setAttribute("aria-label", "Issues");
  const redraw = (focus) => {
    const next = proposed(doc, board);
    root.replaceWith(next);
    if (focus) next.querySelector(focus)?.focus({ preventScroll: true });
  };
  onViewChange(() => redraw());
  if (view === "columns") columns(doc, board, root);
  else if (view === "rows") root.append(rows(doc, board, redraw));
  else root.append(renderQueue(doc, board, line));
  return root;
}

/* ---------- columns ---------- */
function columns(doc, board, root) {
  const section = currentBoard(doc, board);
  const track = section.querySelector(".board");
  for (const card of section.querySelectorAll(".card")) {
    const number = Number(
      card.querySelector(".card-main").hash.split("/").pop(),
    );
    card.dataset.issueCard = String(number);
    card.classList.toggle("is-peeked", number === peeked);
    for (const node of card.querySelectorAll(".label"))
      paintLabel(node, node.textContent);
    card.append(peekButton(doc, number));
  }
  const cols = [...track.children];
  const step = (by) => {
    const width = cols[1].offsetLeft - cols[0].offsetLeft;
    track.scrollBy({
      left: by * width * Math.max(1, Math.floor(track.clientWidth / width) - 1),
    });
  };
  const shell = el(doc, "div", "board-shell");
  const arrows = [-1, 1].map((by) => {
    const button = el(
      doc,
      "button",
      `board-arrow ${by < 0 ? "is-left" : "is-right"}`,
    );
    button.type = "button";
    button.setAttribute(
      "aria-label",
      by < 0 ? "Earlier stages" : "Later stages",
    );
    button.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${by < 0 ? "M10 3 5 8l5 5" : "m6 3 5 5-5 5"}"/></svg>`;
    button.onclick = () => step(by);
    return button;
  });
  shell.append(section, ...arrows);
  root.append(shell);
  const sync = () => {
    const from = track.scrollLeft;
    const to = from + track.clientWidth;
    arrows[0].hidden = from < 8;
    arrows[1].hidden = to > track.scrollWidth - 8;
  };
  track.addEventListener("scroll", sync, { passive: true });
  new ResizeObserver(sync).observe(track);
}
document.addEventListener("keydown", (event) => {
  if (
    !["ArrowLeft", "ArrowRight"].includes(event.key) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.target.closest?.("input,textarea,select,dialog")
  )
    return;
  const arrow = document.querySelector(
    event.key === "ArrowLeft"
      ? ".board-arrow.is-left"
      : ".board-arrow.is-right",
  );
  if (!arrow) return;
  event.preventDefault();
  if (!arrow.hidden) arrow.click();
});

/* ---------- rows ---------- */
/** One issue on one line. Rows and Queue share it. */
export function line(doc, issue, { lead, note } = {}) {
  const row = el(doc, "li", "line");
  row.dataset.issueCard = String(issue.number);
  row.classList.toggle("is-peeked", issue.number === peeked);
  if (issue.status === "blocked") row.classList.add("is-blocked");
  else if (issue.status === "waiting") row.classList.add("is-waiting");
  else if (issue.live) row.classList.add("is-live");
  if (lead) row.append(lead);
  row.append(el(doc, "span", "line-num", `#${issue.number}`));
  const main = el(doc, "div", "line-main");
  const link = el(doc, "a", "line-title", issue.title);
  link.href = `#/issue/${issue.number}`;
  main.append(link);
  const detail = note ?? issue.blockedReason ?? issue.step;
  if (detail)
    main.append(
      el(
        doc,
        "span",
        "line-note" + (issue.blockedReason && !note ? " is-stop" : ""),
        detail,
      ),
    );
  const labels = el(doc, "div", "line-labels");
  for (const item of issue.labels) labels.append(label(doc, item.name));
  const state = el(doc, "div", "line-state");
  for (const entry of boardMarkers(issue)) {
    const marker = el(doc, "span", entry.className);
    if (entry.dot) marker.append(el(doc, "i"));
    marker.append(entry.label);
    state.append(marker);
  }
  if (issue.terminal) state.append(el(doc, "span", "mk mk-term", "Terminal"));
  for (const pr of issue.pullRequests)
    state.append(el(doc, "span", "card-pr", pr.label));
  row.append(main, labels, state, peekButton(doc, issue.number));
  return row;
}
function rows(doc, board, redraw) {
  const root = el(doc, "div", "rows");
  for (const [id, name, description] of STAGES) {
    const issues = board.issues.filter((i) => i.column === id);
    const stage = el(
      doc,
      "section",
      "stage" + (issues.length ? "" : " is-empty"),
    );
    stage.setAttribute("aria-label", name);
    const head = el(doc, "header", "stage-head");
    const title = el(doc, "h2", "stage-title", name);
    title.append(el(doc, "span", "", issues.length));
    head.append(title, el(doc, "p", "", description));
    const list = el(doc, "ul", "lines");
    const all = opened.has(id);
    for (const issue of all ? issues : issues.slice(0, ROW_LIMIT))
      list.append(line(doc, issue));
    const body = el(doc, "div", "stage-body");
    body.append(list);
    if (issues.length > ROW_LIMIT) {
      const more = el(
        doc,
        "button",
        "more",
        all ? "Show fewer" : `Show ${issues.length - ROW_LIMIT} more`,
      );
      more.type = "button";
      more.dataset.more = id;
      more.setAttribute("aria-expanded", String(all));
      more.onclick = () => {
        if (all) opened.delete(id);
        else opened.add(id);
        redraw(`[data-more="${id}"]`);
      };
      body.append(more);
    }
    if (!issues.length) body.append(el(doc, "p", "stage-none", "Nothing here"));
    stage.append(head, body);
    root.append(stage);
  }
  return root;
}
