#!/usr/bin/env node
// The Selection hook of this repository (`selectionHook` in
// patchmill.config.json). Reads the eligible issues as JSON from stdin, and
// prints their order. The rules are in roadmap-selection-lib.mjs.
import { text } from "node:stream/consumers";
import { rankRoadmapIssues } from "./roadmap-selection-lib.mjs";

const { issues } = JSON.parse(await text(process.stdin));
console.log(JSON.stringify({ order: rankRoadmapIssues(issues) }));
