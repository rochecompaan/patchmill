// The issue text as the client draws it, with images in Proposed.
import { renderIssueText as currentIssueText } from "web/issue-text.js";
import { PROPOSED } from "mock/mode.js";
import { rich } from "mock/rich.js";

export { issueButton, replaceIssueText } from "web/issue-text.js";

export function renderIssueText(doc, state) {
  const root = currentIssueText(doc, state);
  if (!PROPOSED || !state.text) return root;
  const { description, comments } = state.text;
  const bodies = root.querySelectorAll(".post .prose");
  for (const [index, { blocks }] of [description, ...comments].entries())
    if (blocks.some((b) => b.kind === "image"))
      bodies[index].replaceChildren(rich(doc, blocks));
  return root;
}
