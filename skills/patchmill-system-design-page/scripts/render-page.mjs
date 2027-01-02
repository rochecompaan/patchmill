/** Turns the data of a system design page into one HTML file, and reads it back. */
import fs from "node:fs";
import { pageChanges } from "./page-data.mjs";

const asset = (name) =>
  fs.readFileSync(new URL(`../assets/${name}`, import.meta.url), "utf8");

const escape = (value) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
/** Text in which only `code` has a meaning. */
const prose = (value) => escape(value).replace(/`([^`]+)`/g, "<code>$1</code>");
const code = (value) => `<code>${escape(value)}</code>`;
const each = (items, render) => items.map(render).join("");
const say = (value) => `<p class="say">${prose(value)}</p>`;

const MARKS = {
  new: "+ new",
  changed: "~ changed",
  removed: "− removed",
};
const SIGNS = { added: "+", changed: "~", removed: "−" };

const stateCell = (state) => `<td class="m ${state}">${MARKS[state]}</td>`;
const table = (kind, headings, rows) =>
  `<div class="scroll"><table class="${kind}"><thead><tr>${each(
    headings,
    (heading) => `<th>${heading}</th>`,
  )}</tr></thead><tbody>${rows}</tbody></table></div>`;
/** On a narrow screen, `data-l` stands in for the column heading. */
const choice = (first, [label, before], [nextLabel, after]) =>
  `<tr><td>${prose(first)}</td><td class="today" data-l="${label}">${prose(before)}</td><td data-l="${nextLabel}">${prose(after)}</td></tr>`;
const bullets = (heading, items) =>
  items.length
    ? `<h2>${heading}</h2><ul class="plain">${each(items, (item) => `<li>${prose(item)}</li>`)}</ul>`
    : "";

const diagram = (tab, name) =>
  `<div data-diagram="${tab}" data-label="${name}"></div>`;

const domain = ({ say: lead, boxes, terms }) =>
  say(lead) +
  (boxes ? diagram("domain", "Domain model") : "") +
  (terms?.length
    ? table(
        "rules",
        ["Term", "Change", "Meaning"],
        each(
          terms,
          (t) =>
            `<tr><td>${prose(t.term)}</td>${stateCell(t.state)}<td>${prose(t.meaning)}</td></tr>`,
        ),
      )
    : "");

const rules = ({ rows, same, gaps }) =>
  table(
    "rules",
    ["Situation", "Today", "Proposed"],
    each(rows, (r) =>
      choice(r.situation, ["Today", r.today], ["Proposed", r.proposed]),
    ),
  ) +
  bullets("What stays the same", same) +
  bullets("Gaps you would be accepting", gaps);

function files(items, otherFiles) {
  const groups = new Map();
  for (const file of items) {
    const cut = file.path.replace(/\/$/, "").lastIndexOf("/") + 1;
    const directory = file.path.slice(0, cut) || "Repository root";
    const row = `<tr>${stateCell(file.state)}<td>${code(file.path.slice(cut))}</td><td>${prose(file.why)}</td></tr>`;
    groups.set(directory, (groups.get(directory) ?? "") + row);
  }
  return (
    say(`Expected files. ${otherFiles ?? ""}`.trim()) +
    table(
      "files",
      ["Change", "File", "Why"],
      each(
        [...groups],
        ([directory, rows]) =>
          `<tr class="dir"><td colspan="3">${escape(directory)}</td></tr>${rows}`,
      ),
    )
  );
}

const decisions = (items) =>
  table(
    "rules",
    ["Decision", "Instead of", "Why"],
    each(items, (d) =>
      choice(d.decision, ["Instead of", d.insteadOf], ["Why", d.why]),
    ),
  );

/** The red dot. Its text is for a screen reader. */
const DOT = '<span class="moved"><span>, changed since approval</span></span>';

const changeList = (changes) =>
  changes.length
    ? `<details class="planned"><summary><span class="moved"></span><b>${changes.length} change${changes.length === 1 ? "" : "s"}</b> since this system design was approved</summary><ul>${each(
        changes,
        (c) => `<li>${SIGNS[c.change]} ${c.change}: ${code(c.text)}</li>`,
      )}</ul></details>`
    : "";

/** JSON that cannot end its script element. */
const embed = (id, value) =>
  `<script type="application/json" id="${id}">${JSON.stringify(value).replaceAll("<", "\\u003c")}</script>`;
const script = (name) => `<script>\n${asset(name)}</script>`;

/** `approved` is the data of the approved page, or null before approval. */
export function renderPage(data, approved) {
  const changes = approved ? pageChanges(approved, data) : [];
  const tabs = [
    [
      "system",
      "System design",
      (x) => say(x.say) + diagram("system", "System design"),
    ],
    ["domain", "Domain model", domain],
    ["rules", "Business rules", rules],
    ["files", "Files", (x) => files(x, data.otherFiles)],
    ["decisions", "Decisions", decisions],
  ].map(([id, name, body]) => ({
    id,
    name,
    empty: data[id].none !== undefined,
    body: data[id].none === undefined ? body(data[id]) : say(data[id].none),
    changes: changes.filter((c) => c.tab === id),
  }));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>System design · ${escape(data.title)}</title>
<style>
${asset("page.css")}</style>
<script>
// The viewer in Patchmill already shows the title.
if (window.self !== window.top) document.documentElement.classList.add("framed");
</script>
</head>
<body>
<main>
<div class="eyebrow">Planned system design${data.issue ? ` · Issue #${data.issue}` : ""}</div>
<h1>${escape(data.title)}</h1>
<p class="lead">${prose(data.summary)}</p>
${approved && !changes.length ? say("Nothing has changed since this system design was approved.") : ""}
<div class="tabs" role="tablist" aria-label="System design">${each(
    tabs,
    (t) =>
      `<button role="tab" id="t-${t.id}" aria-controls="${t.id}"${t.empty ? ' class="none"' : ""}>${t.name}${t.changes.length ? DOT : ""}</button>`,
  )}</div>
${each(
  tabs,
  (t) =>
    `<section role="tabpanel" id="${t.id}" aria-labelledby="t-${t.id}">${changeList(t.changes)}${t.body}</section>\n`,
)}<p class="foot">From ${code(data.spec)}. "Today" is commit ${code(data.base)}.</p>
</main>
${embed("page-data", data)}
${embed("approved-data", approved)}
${script("diagram-layout.js")}
${script("structure-diagram.js")}
${script("page.js")}
</body>
</html>
`;
}

/** Throws when the page has no data. */
export function readPageData(html) {
  const stored = (id) =>
    html.match(
      new RegExp(
        `<script type="application/json" id="${id}">([\\s\\S]*?)</script>`,
      ),
    )?.[1];
  const data = stored("page-data");
  if (data === undefined) throw new Error("this is not a system design page");
  return {
    data: JSON.parse(data),
    approved: JSON.parse(stored("approved-data") ?? "null"),
  };
}
