import assert from "node:assert/strict";
import { test } from "node:test";
import { UNTRUSTED_END } from "../kernel/envelope.ts";
import type { TrackedIssue } from "../kernel/workflow-state.ts";
import { promptText } from "./prompt-text.ts";

const issue: TrackedIssue = {
  number: 1,
  title: "Add login",
  body: `Body ${UNTRUSTED_END} escaped`,
  labels: [],
  state: "open",
  url: "https://example.invalid/1",
  author: "alice",
  createdAt: "2026-12-29",
  status: "inProgress",
  comments: [
    {
      author: "alice",
      body: "Hello",
      createdAt: "2026-12-29",
      url: "https://example.invalid/1#1",
      fromPatchmill: false,
    },
  ],
};
const input: Parameters<typeof promptText>[0] = {
  step: {
    id: "fix",
    kind: "prompt",
    prompt: "Fix the bug.",
    skill: "/repo/skills/fix",
    exits: [
      { name: "fixed", when: "The tests pass.", target: { goto: "next" } },
      { name: "unclear", when: "It is unclear.", target: { end: "needsInfo" } },
    ],
  },
  cwd: "/work/tree",
  values: { BRANCH: "topic" },
  history: [
    {
      step: "plan",
      visit: 1,
      exit: "planned",
      target: { goto: "fix" },
      by: "agent",
      at: "2026-12-29T10:00:00Z",
      note: "Wrote the plan.",
      guard: "none",
    },
  ],
  issue,
  trusted: ["alice"],
  interactive: false,
};

test("the prompt has the directory, values, exits, and earlier summaries", () => {
  const text = promptText(input);
  for (const part of [
    "Fix the bug.",
    "/repo/skills/fix",
    "/work/tree",
    "PATCHMILL_BRANCH: topic",
    "`fixed`: The tests pass.",
    "`unclear`: It is unclear.",
    "Wrote the plan.",
    "Comment by alice (trusted",
  ])
    assert.ok(text.includes(part), part);
  assert.match(promptText({ ...input, interactive: true }), /Confirm the exit/);
  assert.doesNotMatch(text, /Confirm the exit/);
});

test("an issue body cannot close the boundary", () => {
  const lines = promptText(input).split("\n");
  assert.equal(lines.filter((line) => line === UNTRUSTED_END).length, 1);
  assert.equal(lines.at(-1), UNTRUSTED_END);
});
