#!/usr/bin/env node
// Inline the skill's assets into a draft explainer.
//
//   node assemble.mjs <draft.html> <out.html>
//
// Each marker `<!-- include: NAME -->` becomes the contents of assets/NAME,
// wrapped in <style> for .css files and <script> for .js files.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const assets = join(dirname(fileURLToPath(import.meta.url)), "../assets");
const [draft, out] = process.argv.slice(2);
if (!draft || !out) {
  console.error("usage: node assemble.mjs <draft.html> <out.html>");
  process.exit(2);
}

const marker = /<!--\s*include:\s*([\w.-]+)\s*-->/g;
let failed = false;
const html = readFileSync(draft, "utf8").replace(marker, (_, name) => {
  let body;
  try {
    body = readFileSync(join(assets, name), "utf8");
  } catch {
    console.error(`unknown include: ${name}`);
    failed = true;
    return "";
  }
  if (name.endsWith(".css")) return `<style>\n${body.trim()}\n</style>`;
  if (name.endsWith(".js")) return `<script>\n${body.trim()}\n</script>`;
  console.error(`cannot include ${name}: only .css and .js`);
  failed = true;
  return "";
});
if (failed) process.exit(1);
if (/\bTODO\b/.test(html))
  console.error("warning: the page still contains TODO");
writeFileSync(out, html);
console.log(`wrote ${out}`);
