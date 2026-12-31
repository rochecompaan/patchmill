#!/usr/bin/env node
/** Builds the system design page of an issue from JSON data, or prints that data. */
import fs from "node:fs";
import { pageProblems } from "./page-data.mjs";
import { readPageData, renderPage } from "./render-page.mjs";

const USAGE = `Usage:
  system-design-page.mjs build <data.json> <page.html> [--approved <page.html>]
  system-design-page.mjs data <page.html>`;

const read = (path) => fs.readFileSync(path, "utf8");

/** Adds the file's name to an error about its contents. */
function from(path, parse) {
  const content = read(path);
  try {
    return parse(content);
  } catch (error) {
    throw new Error(`${path}: ${error.message}`, { cause: error });
  }
}

/**
 * The approved data: from the approved page, or else what the current page
 * remembers. It must be a version of the same page.
 */
function approvedData(approvedPath, pagePath, data) {
  let approved = null;
  let owner = null;
  if (approvedPath) owner = approved = from(approvedPath, readPageData).data;
  else if (fs.existsSync(pagePath)) {
    const page = from(pagePath, readPageData);
    approved = page.approved;
    // A system design can get its issue number after the approval.
    owner = approved?.issue === null ? page.data : approved;
  }
  if (!approved) return null;
  const key = [owner, data].some((d) => d.issue === null) ? "spec" : "issue";
  const name = (d) => (key === "spec" ? d.spec : `issue #${d.issue}`);
  if (owner[key] !== data[key])
    throw new Error(
      `${approvedPath ?? pagePath}: the approved system design is of ${name(owner)}, not of ${name(data)}`,
    );
  return approved;
}

function build(dataPath, pagePath, approvedPath) {
  const data = from(dataPath, JSON.parse);
  const problems = pageProblems(data);
  if (problems.length) throw new Error(problems.join("\n"));
  const approved = approvedData(approvedPath, pagePath, data);
  const html = renderPage(data, approved);
  // The page changes only when all of it is ready.
  const draft = `${pagePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(draft, html);
    fs.renameSync(draft, pagePath);
  } finally {
    fs.rmSync(draft, { force: true });
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "build" && args.length === 2) build(...args);
  else if (command === "build" && args.length === 4 && args[2] === "--approved")
    build(args[0], args[1], args[3]);
  else if (command === "data" && args.length === 1)
    console.log(JSON.stringify(from(args[0], readPageData).data, null, 2));
  else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
