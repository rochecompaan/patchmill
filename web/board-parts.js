import { el, icon } from "./dom.js";
import { issueButton } from "./issue-text.js";
import { renderLabel } from "./labels.js";
import { presentationFor, boardMarkers } from "./state.js";
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** The stages in board order, with their name and description. @type {readonly (readonly [id: import('../src/web/api-types.ts').ColumnId, name: string, description: string])[]} */
export const STAGES = [
  ["triage", "Triage", "Needs triage or more information"],
  ["ready", "Ready", "Ready for an agent"],
  ["planning", "Planning", "Brainstorm, spec or plan in progress"],
  ["review", "Planning review", "Spec or plan pull request open"],
  ["implementing", "Implementing", "Implementation step running"],
  ["code", "Code review", "Implementation pull request open"],
  ["blocked", "Blocked", "A run stopped by an error"],
];
/** The class for the coloured mark of an issue. @param {IssueSummary} issue */
export function stateClass(issue) {
  if (issue.status === "blocked") return "is-blocked";
  if (issue.status === "waiting") return "is-waiting";
  if (issue.live) return "is-live";
  const { cardClass } = presentationFor(issue);
  return cardClass === "is-live" ? "" : cardClass;
}
/** Run state, Terminal and pull request markers. @param {Document} doc @param {IssueSummary} issue @returns {HTMLElement[]} */
export function runMarkers(doc, issue) {
  const markers = boardMarkers(issue).map((entry) => {
    const marker = el(doc, "span", entry.className);
    if (entry.dot) marker.append(el(doc, "i"));
    marker.append(doc.createTextNode(entry.label));
    return marker;
  });
  if (issue.terminal) markers.push(el(doc, "span", "mk mk-term", "Terminal"));
  for (const pr of issue.pullRequests) {
    const label = el(doc, "span", "card-pr");
    label.append(icon(doc, "icon-pr"), doc.createTextNode(pr.label));
    markers.push(label);
  }
  return markers;
}
/** @typedef {{ text: string, kind?: "" | "is-stop" | "is-reason" }} LineNote */
/**
 * One issue on one line. `lead` goes before the number, and `notes` below the
 * title.
 * @param {Document} doc @param {IssueSummary} issue
 * @param {{ lead?: HTMLElement, notes: readonly LineNote[] }} parts
 */
export function issueLine(doc, issue, { lead, notes }) {
  const mark = stateClass(issue);
  const row = el(doc, "li", "line" + (mark ? " " + mark : ""));
  row.dataset.issueCard = String(issue.number);
  const main = el(doc, "div", "line-main");
  const title = el(doc, "a", "line-title", issue.title);
  title.href = `#/issue/${issue.number}`;
  main.append(title);
  for (const { text, kind } of notes)
    main.append(el(doc, "span", "line-note" + (kind ? " " + kind : ""), text));
  const labels = el(doc, "div", "line-labels");
  for (const label of issue.labels) labels.append(renderLabel(doc, label));
  const state = el(doc, "div", "line-state");
  state.append(...runMarkers(doc, issue));
  if (lead) row.append(lead);
  row.append(
    el(doc, "span", "line-num", `#${issue.number}`),
    main,
    labels,
    state,
    issueButton(doc, issue, "icon"),
  );
  return row;
}
