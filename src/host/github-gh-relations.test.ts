import assert from "node:assert/strict";
import { test } from "node:test";
import { recordingRunner } from "../../test-support/recording-runner.ts";
import { GitHubHost } from "./github-gh.ts";

const childIssue = {
  number: 357,
  title: "Child",
  body: "Part of #1",
  labels: [],
  state: "open" as const,
  url: "https://github.com/Owner/Repo/issues/357",
  author: "tester",
  createdAt: "today",
  comments: [],
};

/** An issue as the GitHub REST issue list returns it. */
const raw = (number: number, extra: Record<string, unknown>) => ({
  number,
  title: "Issue",
  body: "",
  labels: [],
  state: "open",
  html_url: `https://github.com/owner/repo/issues/${number}`,
  repository_url: "https://api.github.com/repos/Owner/Repo",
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

test("listOpenIssues keeps the listed open-blocker count and parent", async () => {
  const runner = recordingRunner([
    {
      match: /gh api /,
      result: {
        stdout: JSON.stringify([
          [
            raw(1, {
              ...summary(0),
              parent_issue_url:
                "https://api.github.com/repos/owner/repo/issues/7",
            }),
            raw(2, {
              ...summary(2),
              parent_issue_url:
                "https://api.github.com/repos/other/repo/issues/7",
            }),
            raw(3, {
              issue_dependencies_summary: null,
              parent_issue_url: null,
            }),
            raw(4, {}),
            // GitHub omits parent_issue_url when an issue has no parent.
            raw(5, { sub_issues_summary: { total: 0 } }),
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
    issues.map((i) => [i.number, i.openBlockerCount, i.parentNumber]),
    [
      [1, 0, 7],
      [2, 2, null],
      [3, undefined, null],
      [4, undefined, undefined],
      [5, undefined, null],
    ],
  );
});

test("parent lookup uses a listed parent without calling gh", async () => {
  const runner = recordingRunner([]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.equal(
    await host.parentIssue({ ...childIssue, parentNumber: 356 }),
    356,
  );
  assert.equal(
    await host.parentIssue({ ...childIssue, parentNumber: null }),
    undefined,
  );
  assert.deepEqual(runner.calls, []);
});

test("issue sync rows carry no listed relations, so stored copies never go stale", async () => {
  // Local and control-plane state store sync rows. A blocker can reopen
  // without the blocked issue appearing in a later `since` listing.
  const runner = recordingRunner([
    {
      match: /gh api/,
      result: {
        stdout: JSON.stringify([
          [
            raw(1, {
              ...summary(0),
              parent_issue_url:
                "https://api.github.com/repos/owner/repo/issues/7",
            }),
            raw(2, { ...summary(0), sub_issues_summary: { total: 0 } }),
          ],
        ]),
      },
    },
  ]);
  const issues = await new GitHubHost({
    runner,
    repoRoot: "/repo",
  }).listIssuesSince("2026-11-07T10:00:00.000Z");
  for (const issue of issues) {
    assert.equal("openBlockerCount" in issue, false);
    assert.equal("parentNumber" in issue, false);
  }
});
