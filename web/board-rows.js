import { el } from "./dom.js";
import { STAGES, issueLine } from "./board-parts.js";
import { presentationFor } from "./state.js";
/** @typedef {import('../src/web/api-types.ts').ColumnId} ColumnId */
/** @typedef {import('../src/web/api-types.ts').IssueSummary} IssueSummary */
/** A stage shows this many issues until the reader opens it. */
const ROW_LIMIT = 6;

/** @param {Document} doc @param {IssueSummary} issue */
function line(doc, issue) {
  const step = presentationFor(issue).showStep ? issue.step : null;
  const text = issue.blockedReason ?? step;
  return issueLine(doc, issue, {
    notes: text ? [{ text, kind: issue.blockedReason ? "is-stop" : "" }] : [],
  });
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
        body.append(more);
        if (all) body.append(rest);
      }
    } else body.append(el(doc, "p", "stage-none", "Nothing here"));
    stage.append(head, body);
    root.append(stage);
  }
  return root;
}
