import assert from "node:assert/strict";
import { test } from "node:test";
import { recordingRunner } from "../../test-support/recording-runner.ts";
import { GitHubHost } from "./github-gh.ts";

/** An issue as the GitHub REST issue list returns it. */
const raw = (number: number, extra: Record<string, unknown>) => ({
  number,
  title: "Issue",
  body: "",
  labels: [],
  state: "open",
  html_url: `https://github.com/owner/repo/issues/${number}`,
  user: { login: "alice" },
  created_at: "2026-01-01",
  ...extra,
});
const summary = (blocked_by: number) => ({
  issue_dependencies_summary: {
    blocked_by,
    total_blocked_by: 3,
    blocking: 0,
    total_blocking: 0,
  },
});

test("listOpenIssues keeps the listed open-blocker count", async () => {
  const runner = recordingRunner([
    {
      match: /gh api /,
      result: {
        stdout: JSON.stringify([
          [
            raw(1, summary(0)),
            raw(2, summary(2)),
            raw(3, { issue_dependencies_summary: null }),
            raw(4, {}),
          ],
        ]),
      },
    },
  ]);
  const issues = await new GitHubHost({
    runner,
    repoRoot: "/repo",
  }).listOpenIssues();
  assert.deepEqual(
    issues.map((i) => [i.number, i.openBlockerCount]),
    [
      [1, 0],
      [2, 2],
      [3, undefined],
      [4, undefined],
    ],
  );
});

test("issue sync rows carry no listed blocker count, so stored copies never go stale", async () => {
  // Local and control-plane state store sync rows. A blocker can reopen
  // without the blocked issue appearing in a later `since` listing.
  const runner = recordingRunner([
    {
      match: /gh api/,
      result: {
        stdout: JSON.stringify([[raw(1, summary(0))]]),
      },
    },
  ]);
  const issues = await new GitHubHost({
    runner,
    repoRoot: "/repo",
  }).listIssuesSince("2026-11-07T10:00:00.000Z");
  assert.equal(issues.length, 1);
  assert.equal("openBlockerCount" in issues[0]!, false);
});
