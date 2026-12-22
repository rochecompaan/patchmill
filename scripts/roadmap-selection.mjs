#!/usr/bin/env node
// Prints the Issue ranking of the patchmill-roadmap-selection skill.
// Usage: node scripts/roadmap-selection.mjs <issue number>...
// Reads the open issues of the current repository with one read-only `gh`
// call, ranks the given issues, and prints a fenced `json` block with `order`.
// Exits with status 1, and prints no block, when it cannot rank.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rankRoadmapIssues } from "./roadmap-selection-lib.mjs";

const eligible = process.argv.slice(2).map(Number);
if (!eligible.length || !eligible.every(Number.isSafeInteger)) {
  console.error("Usage: roadmap-selection.mjs <issue number>...");
  process.exit(1);
}

let pages;
try {
  const { stdout } = await promisify(execFile)(
    "gh",
    [
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues?state=open&per_page=100",
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  pages = JSON.parse(stdout);
} catch (error) {
  console.error(`Cannot read the open issues: ${error.message}`);
  process.exit(1);
}
const issues = pages.flat().filter((issue) => !issue.pull_request);
const order = rankRoadmapIssues(issues, eligible);
// One entry per line: short to copy, easy to read.
const entries = order.map((entry) => "  " + JSON.stringify(entry)).join(",\n");
console.log('```json\n{"order": [\n' + entries + "\n]}\n```");
