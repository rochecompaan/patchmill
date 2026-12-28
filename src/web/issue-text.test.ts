import assert from "node:assert/strict";
import { test } from "node:test";
import type { Issue } from "../host/types.ts";
import { issueTextResponse, withoutHtmlComments } from "./issue-text.ts";

for (const [name, source, expected] of [
  ["a marker", "<!-- patchmill:kernel-comment -->\n\nHi", "\n\nHi"],
  ["more than one line", "a <!-- x\ny --> b", "a  b"],
  ["a code span", "`<!-- a -->` <!-- b -->", "`<!-- a -->` "],
  [
    "a fence",
    "```html\n<!-- a -->\n```\n<!-- b -->c",
    "```html\n<!-- a -->\n```\nc",
  ],
  [
    "a fence in a list",
    "- x\n      ```\n      <!-- a -->\n      ```\n<!-- b -->z",
    "- x\n      ```\n      <!-- a -->\n      ```\nz",
  ],
  ["an open fence", "~~~\n<!-- a -->", "~~~\n<!-- a -->"],
  ["an open comment", "a <!-- open", "a <!-- open"],
  ["a single backtick", "it`s <!-- b -->x", "it`s x"],
  ["an escaped backtick", "a \\` <!-- b -->c ` d", "a \\` c ` d"],
  ["an escaped comment", "a \\<!-- b -->", "a \\<!-- b -->"],
  ["a backtick before a heading", "a ` b\n# c <!-- d -->` e", "a ` b\n# c ` e"],
  ["a backtick in a heading", "# a ` b\n<!-- c -->d ` e", "# a ` b\nd ` e"],
  [
    "a backtick in a list item",
    "- a ` b\n- <!-- c -->d ` e",
    "- a ` b\n- d ` e",
  ],
  ["a code span on two lines", "`a\n<!-- b -->`", "`a\n<!-- b -->`"],
  ["Windows line ends", "# a ` b\r\n<!-- c -->d ` e", "# a ` b\nd ` e"],
  [
    "backticks in two paragraphs",
    "a ` b\n\n<!-- x -->\n\nc ` d",
    "a ` b\n\n\n\nc ` d",
  ],
] as const)
  test(`withoutHtmlComments: ${name}`, () =>
    assert.equal(withoutHtmlComments(source), expected));

const comment = (author: string, createdAt: string, body = "Hi") => ({
  author,
  body,
  createdAt,
  url: `https://host/7#${createdAt}`,
});
const issue: Issue = {
  number: 7,
  title: "Fix",
  body: "<!-- patchmill:x -->\n\nDetails",
  labels: [],
  state: "open",
  url: "https://host/7",
  author: "alice",
  createdAt: "2026-12-01T00:00:00Z",
  comments: [
    comment("", "2026-12-03T00:00:00Z", "<script>alert(1)</script>"),
    comment("bob", "2026-12-02T00:00:00Z"),
  ],
};
const paragraph = (text: string) => [
  { kind: "paragraph", content: [{ kind: "text", text }] },
];

test("issueTextResponse gives safe text, oldest comment first", () => {
  assert.deepEqual(
    issueTextResponse(
      { issue, readAt: "2026-12-04T00:00:00.000Z", stale: false },
      "github-gh",
    ),
    {
      schemaVersion: 1,
      number: 7,
      title: "Fix",
      url: "https://host/7",
      hostName: "GitHub",
      description: {
        author: "alice",
        at: "2026-12-01T00:00:00Z",
        url: "https://host/7",
        blocks: paragraph("Details"),
      },
      comments: [
        {
          author: "bob",
          at: "2026-12-02T00:00:00Z",
          url: "https://host/7#2026-12-02T00:00:00Z",
          blocks: paragraph("Hi"),
        },
        {
          author: null,
          at: "2026-12-03T00:00:00Z",
          url: "https://host/7#2026-12-03T00:00:00Z",
          blocks: paragraph("<script>alert(1)</script>"),
        },
      ],
      readAt: "2026-12-04T00:00:00.000Z",
      stale: false,
    },
  );
});

test("issueTextResponse names the other host", () => {
  const text = { issue, readAt: null, stale: true };
  const response = issueTextResponse(text, "forgejo-tea");
  assert.equal(response.hostName, "Forgejo");
  assert.equal(response.stale, true);
});
