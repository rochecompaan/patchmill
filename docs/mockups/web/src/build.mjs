// Builds ../run-once-workflow.html from the real browser client in web/.
// Run from anywhere: node docs/mockups/web/src/build.mjs
//
// The page keeps web/*.js and web/styles/*.css as they are. It replaces only
// the server (server.js) and wraps the renderers of the board, the issue page
// and the issue text (board.js, issue.js, issue-text.js) to add the proposed changes. So "Current" always shows the client
// in this checkout.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSampleRunDataSource } from "../../../../src/web/sample-data.ts";
import { rankRoadmapIssues } from "../../../../scripts/roadmap-selection-lib.mjs";
import { mockData } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../../..");
const web = (path) => join(root, "web", path);
const text = (path) => readFileSync(path, "utf8");
const dataUri = (path, type) =>
  `data:${type};base64,${readFileSync(path).toString("base64")}`;

/** Replace text that must exist, so a client change cannot pass unnoticed. */
function swap(source, from, to, where) {
  if (!source.includes(from)) throw Error(`${where}: "${from}" not found`);
  return source.replaceAll(from, to);
}

const files = {
  "/samples/board-columns.png": dataUri(
    web("samples/board-columns.png"),
    "image/png",
  ),
  "/samples/blocked-card.png": dataUri(
    web("samples/blocked-card.png"),
    "image/png",
  ),
  "/samples/board-mobile.png": dataUri(
    web("samples/board-mobile.png"),
    "image/png",
  ),
};
const previewCss = text(web("samples/preview.css"));
for (const page of ["board", "design-review", "planning-flow"]) {
  const html = text(web(`samples/${page}.html`)).replace(
    /<link[^>]*preview\.css[^>]*>/,
    () => `<style>${previewCss}</style>`,
  );
  files[`/samples/${page}.html`] =
    "data:text/html;charset=utf-8;base64," +
    Buffer.from(html).toString("base64");
}

// Browser modules become data URLs in an import map. Bare names replace the
// relative ones, because a data URL has no folder.
const modules = {};
const skip = new Set(["theme-init.js", "mermaid-frame.js"]);
/** The mock module, and the client modules that get it. */
const wrapped = {
  "board.js": ["page.js"],
  "issue.js": ["page.js"],
  "issue-text.js": ["app.js", "issue.js", "issue-panel.js"],
};
for (const name of readdirSync(web("")).filter((f) => f.endsWith(".js"))) {
  if (skip.has(name)) continue;
  let source = text(web(name)).replace(
    /(from\s+)"\.\/([\w-]+\.js)"/g,
    (_, from, target) =>
      `${from}"${wrapped[target]?.includes(name) ? "mock" : "web"}/${target}"`,
  );
  if (name === "artifacts.js") {
    source = swap(
      source,
      "frame.src = local",
      "frame.src = mockFile(local)",
      name,
    );
    source = swap(
      source,
      "link.href = local",
      "link.href = mockFile(local)",
      name,
    );
    source = swap(source, "img.src = url", "img.src = mockFile(url)", name);
  }
  // Queue is a third board view. The client remembers the choice as its own.
  if (name === "view-switch.js")
    source = swap(
      source,
      '["rows", "Rows"],',
      '["rows", "Rows"],\n  ...MOCK_VIEWS,',
      name,
    );
  if (name === "preferences.js")
    source = swap(
      source,
      'return read(storage, "patchmill-board-view") === "rows" ? "rows" : "columns";',
      'const saved = read(storage, "patchmill-board-view");\n  return ["rows", ...MOCK_VIEWS.map(([id]) => id)].includes(saved) ? saved : "columns";',
      name,
    );
  modules["web/" + name] = source;
}
for (const name of readdirSync(here).filter((f) => f.endsWith(".js")))
  modules["mock/" + name] = text(join(here, name));
const imports = Object.fromEntries(
  Object.entries(modules).map(([name, source]) => [
    name,
    "data:text/javascript;charset=utf-8;base64," +
      Buffer.from(source).toString("base64"),
  ]),
);

const css = ["base", "board", "issue", "thread", "artifacts", "issue-panel"]
  .map((name) => text(web(`styles/${name}.css`)))
  .concat(
    ["mockbar", "board", "issue", "rich"].map((name) =>
      text(join(here, name + ".css")),
    ),
  )
  .join("\n")
  .replace(/url\("(\/[^"]+)"\)/g, (_, path) => {
    const type = path.endsWith(".svg") ? "image/svg+xml" : "font/woff2";
    return `url("${dataUri(web(path.slice(1)), type)}")`;
  });

const json = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");
const data = mockData(
  await createSampleRunDataSource().snapshot(),
  JSON.parse(text(join(here, "issues.json"))),
  rankRoadmapIssues,
);
data.mark = text(web("images/mark.svg"));

const head = `<script>${text(web("theme-init.js"))}</script>
<script>const MOCK_FILES=${json(files)};function mockFile(path){return MOCK_FILES[path]??path}
const MOCK_VIEWS=new URLSearchParams(location.search).get("ui")==="current"?[]:[["queue","Queue"]];</script>
<script type="importmap">${json({ imports })}</script>
<style>${css}</style>
<link rel="icon" href="data:," />`;
let html = text(web("index.html"));
html = html.replace(/\s*<link rel="stylesheet"[^>]*>/g, "");
html = html.replace(/\s*<link rel="icon"[^>]*>/, "");
html = swap(
  html,
  '<path d="M2.5 3.5h11M2.5 8h11M2.5 12.5h11" />\n      </symbol>',
  `<path d="M2.5 3.5h11M2.5 8h11M2.5 12.5h11" />
      </symbol>
      <symbol id="icon-queue" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
        <path d="M3.5 5.5v5M7.5 3.5h6M7.5 12.5h6M5 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M5 12.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0" />
      </symbol>`,
  "index.html",
);
html = swap(
  html,
  '<script src="/theme-init.js"></script>',
  "@@HEAD@@",
  "index.html",
);
html = html.replace("@@HEAD@@", () => head);
html = swap(
  html,
  '<script type="module" src="/app.js"></script>',
  "@@APP@@",
  "index.html",
);
html = html.replace(
  "@@APP@@",
  () => `<script type="application/json" id="mock-data">${json(data)}</script>
<script type="module">
import "mock/server.js";
import "mock/mockbar.js";
import "web/app.js";
</script>`,
);
const out = join(here, "../run-once-workflow.html");
writeFileSync(out, html);
console.log(`${out}: ${(html.length / 1024).toFixed(0)} KB`);
