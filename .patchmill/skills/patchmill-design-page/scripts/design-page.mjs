#!/usr/bin/env node
/** Builds the design page of an issue from JSON data, or prints that data. */
import fs from "node:fs";
import { pageProblems } from "./page-data.mjs";
import { readPageData, renderPage } from "./render-page.mjs";

const USAGE = `Usage:
  design-page.mjs build <data.json> <page.html> [--approved <page.html>]
  design-page.mjs data <page.html>`;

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

/** The data of the approved page, which must be a version of the same page. */
function approvedData(path, data) {
  const approved = from(path, readPageData).data;
  const name = (d) => (d.issue === null ? d.spec : `issue #${d.issue}`);
  if (name(approved) !== name(data))
    throw new Error(
      `${path}: this is the page of ${name(approved)}, not of ${name(data)}`,
    );
  return approved;
}

function build(dataPath, pagePath, approvedPath) {
  const data = from(dataPath, JSON.parse);
  const problems = pageProblems(data);
  if (problems.length) throw new Error(problems.join("\n"));
  let approved = null;
  if (approvedPath) approved = approvedData(approvedPath, data);
  else if (fs.existsSync(pagePath))
    approved = from(pagePath, readPageData).approved;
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
