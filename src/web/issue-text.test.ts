import assert from "node:assert/strict";
import { test } from "node:test";
import type { Issue } from "../host/types.ts";
import { issueTextResponse } from "./issue-text.ts";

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
