import { el } from "./dom.js";
import { renderLabel } from "./labels.js";
import { STAGES, runMarkers, stateClass } from "./board-parts.js";
import { presentationFor } from "./state.js";
/** @typedef {import('../src/web/api-types.ts').ColumnId} ColumnId */
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** A stage shows this many issues until the reader opens it. */
const ROW_LIMIT = 6;

/** One issue on one line. @param {Document} doc @param {IssueSummary} issue */
function line(doc, issue) {
  const mark = stateClass(issue);
  const row = el(doc, "li", "line" + (mark ? " " + mark : ""));
  const main = el(doc, "div", "line-main");
  const title = el(doc, "a", "line-title", issue.title);
  title.href = `#/issue/${issue.number}`;
  main.append(title);
  const step = presentationFor(issue).showStep ? issue.step : null;
  const note = issue.blockedReason ?? step;
  if (note)
    main.append(
      el(
        doc,
        "span",
        "line-note" + (issue.blockedReason ? " is-stop" : ""),
        note,
      ),
    );
  const labels = el(doc, "div", "line-labels");
  for (const label of issue.labels) labels.append(renderLabel(doc, label));
  const state = el(doc, "div", "line-state");
  state.append(...runMarkers(doc, issue));
  row.append(
    el(doc, "span", "line-num", `#${issue.number}`),
    main,
    labels,
    state,
  );
  return row;
}

/** @param {Document} doc @param {import('../src/web/api-types.ts').BoardResponse} data @param {ReadonlySet<ColumnId>} opened */
export function renderRows(doc, data, opened) {
  const root = el(doc, "div", "rows");
  for (const [id, name, description] of STAGES) {
    const issues = data.issues.filter((issue) => issue.column === id);
    const stage = el(
      doc,
      "section",
      "stage" + (issues.length ? "" : " is-empty"),
    );
    stage.setAttribute("aria-label", name);
    const head = el(doc, "header", "stage-head");
    const title = el(doc, "h2", "stage-title", name);
    title.dataset.stageHeading = id;
    title.append(el(doc, "span", "", issues.length));
    head.append(title, el(doc, "p", "", description));
    const body = el(doc, "div", "stage-body");
    if (issues.length) {
      const all = opened.has(id);
      const list = el(doc, "ul", "lines");
      list.append(...issues.slice(0, ROW_LIMIT).map((i) => line(doc, i)));
      body.append(list);
      if (issues.length > ROW_LIMIT) {
        // The rest follows the button, so opening it does not move the reader.
        const rest = el(doc, "ul", "lines");
        const others = issues.slice(ROW_LIMIT);
        if (all) rest.append(...others.map((i) => line(doc, i)));
        const more = el(
          doc,
          "button",
          "more",
          all ? "Show fewer" : `Show ${issues.length - ROW_LIMIT} more`,
        );
        more.type = "button";
        more.dataset.action = "toggle-stage";
        more.dataset.stage = id;
        more.setAttribute("aria-expanded", String(all));
        // The board position finds a focused issue that moved behind the button.
        if (!all) more.dataset.hides = others.map((i) => i.number).join(" ");
        body.append(more);
        if (all) body.append(rest);
      }
    } else body.append(el(doc, "p", "stage-none", "Nothing here"));
    stage.append(head, body);
    root.append(stage);
  }
  return root;
}
