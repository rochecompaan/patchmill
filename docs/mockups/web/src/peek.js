// The side panel with an issue's text and comments. It lives outside #app, so
// live updates of the page never close it or move its scroll position.
import { el } from "web/dom.js";
import { data } from "mock/mode.js";
import { renderLabel } from "web/labels.js";
import { hostLink, issueText } from "mock/rich.js";

let panel = null;
let opener = null;
export let peeked = null;

export function closePeek(refocus = true) {
  if (!panel) return;
  panel.remove();
  panel = null;
  document.documentElement.classList.remove("has-peek");
  mark(null);
  if (refocus && opener) {
    const again = opener.isConnected
      ? opener
      : document.querySelector(`[data-peek="${opener.dataset.peek}"]`);
    again?.focus({ preventScroll: true });
  }
  opener = null;
}
function mark(number) {
  peeked = number;
  for (const node of document.querySelectorAll("[data-issue-card]"))
    node.classList.toggle(
      "is-peeked",
      Number(node.dataset.issueCard) === number,
    );
}
function openPeek(number, from) {
  const doc = document;
  const issue = data.issues.find((i) => i.number === number);
  if (!issue) return;
  panel?.remove();
  opener = from;
  panel = el(doc, "aside", "peek");
  panel.setAttribute("aria-label", `Issue #${number}`);
  const head = el(doc, "header", "peek-head");
  const top = el(doc, "div", "peek-top");
  const close = el(doc, "button", "icon-btn", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close issue panel");
  close.onclick = () => closePeek();
  top.append(
    el(doc, "span", "peek-num", `#${number}`),
    hostLink(doc, issue),
    close,
  );
  const title = el(doc, "h2", "peek-title", issue.title);
  title.tabIndex = -1;
  const labels = el(doc, "div", "peek-labels");
  for (const item of issue.labels) labels.append(renderLabel(doc, item));
  const milestone = data.extra[number].milestone;
  if (milestone) labels.append(el(doc, "span", "peek-milestone", milestone));
  head.append(top, title, labels);
  if (location.hash !== `#/issue/${number}`) {
    const open = el(
      doc,
      "a",
      "btn btn-primary btn-sm",
      issue.status === "none" ? "Open to start planning" : "Open session",
    );
    open.href = `#/issue/${number}`;
    head.append(open);
  }
  const body = el(doc, "div", "peek-body");
  body.append(issueText(doc, number));
  panel.append(head, body);
  doc.querySelector("#app").after(panel);
  doc.documentElement.classList.add("has-peek");
  mark(number);
  title.focus({ preventScroll: true });
}

document.addEventListener("click", (event) => {
  const trigger = event.target.closest?.("[data-peek]");
  if (!trigger) return;
  const number = Number(trigger.dataset.peek);
  if (panel && peeked === number) closePeek();
  else openPeek(number, trigger);
});
document.addEventListener("keydown", (event) => {
  if (
    event.key === "Escape" &&
    panel &&
    !document.querySelector("dialog[open]")
  )
    closePeek();
});
window.addEventListener("hashchange", () => closePeek(false));

const ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M9.5 2.5v11M4 6h3M4 8.5h3"/></svg>';
/**
 * The button that opens the panel: a "pill" before Spec and Plan on the issue
 * page, a "link" before them on a card, or an "icon" at the end of a line.
 */
export function peekButton(doc, number, kind = "icon") {
  const count = data.extra[number].comments.length;
  const button = el(
    doc,
    "button",
    { pill: "art-chip", link: "peek-link", icon: "icon-btn peek-btn" }[kind],
  );
  button.type = "button";
  button.dataset.peek = String(number);
  button.dataset.key = `peek:${number}`;
  button.setAttribute(
    "aria-label",
    `Issue #${number}, ${count} ${count === 1 ? "comment" : "comments"}`,
  );
  button.title = `Read the issue here (${count} ${count === 1 ? "comment" : "comments"})`;
  if (kind !== "link") button.innerHTML = ICON;
  if (kind !== "icon") button.append(el(doc, "span", "peek-word", "Issue"));
  if (count) button.append(el(doc, "span", "art-count", count));
  return button;
}
