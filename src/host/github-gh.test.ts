import assert from "node:assert/strict";
import { test } from "node:test";
import { recordingRunner } from "../../test-support/recording-runner.ts";
import { CommandFailedError } from "../process/command.ts";
import { createHostForProvider } from "./factory.ts";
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

test("parent lookup returns the same-repository parent", async () => {
  const runner = recordingRunner([
    {
      match: /gh api /,
      result: {
        stdout:
          "HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n" +
          JSON.stringify({
            number: 356,
            html_url: "https://github.com/owner/repo/issues/356",
          }),
      },
    },
  ]);
  assert.equal(
    await new GitHubHost({ runner, repoRoot: "/repo" }).parentIssue(childIssue),
    356,
  );
  assert.deepEqual(runner.calls, [
    ["gh", "api", "--include", "repos/{owner}/{repo}/issues/357/parent"],
  ]);
});

test("parent lookup treats only No parent issue found as no parent", async () => {
  for (const stderr of [
    "gh: No parent issue found (HTTP 404)",
    "gh: Not Found (HTTP 404)",
  ]) {
    const runner = recordingRunner([
      {
        match: /gh api /,
        result: {
          code: 1,
          stderr,
          stdout:
            "HTTP/2.0 404 Not Found\r\nContent-Type: application/json\r\n\r\n" +
            JSON.stringify({
              message: stderr.includes("No parent")
                ? "No parent issue found"
                : "Not Found",
            }),
        },
      },
    ]);
    const result = new GitHubHost({ runner, repoRoot: "/repo" }).parentIssue(
      childIssue,
    );
    if (stderr.includes("No parent")) assert.equal(await result, undefined);
    else await assert.rejects(result, CommandFailedError);
  }
});

test("parent absence diagnostics never hide non-404 or process failures", async () => {
  for (const result of [
    {
      code: 1,
      stdout:
        'HTTP/2.0 500 Internal Server Error\r\nContent-Type: application/json\r\n\r\n{"message":"No parent issue found"}',
      stderr: "gh: No parent issue found (HTTP 500)",
    },
    {
      code: -1,
      stdout:
        'HTTP/2.0 404 Not Found\r\nContent-Type: application/json\r\n\r\n{"message":"No parent issue found"}',
      stderr: "",
    },
    { code: 1, stdout: "", stderr: "gh: No parent issue found (HTTP 404)" },
  ]) {
    const runner = recordingRunner([{ match: /gh api /, result }]);
    await assert.rejects(
      new GitHubHost({ runner, repoRoot: "/repo" }).parentIssue(childIssue),
      CommandFailedError,
    );
  }
});

test("parent lookup ignores a parent in another repository", async () => {
  const runner = recordingRunner([
    {
      match: /gh api /,
      result: {
        stdout:
          "HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n" +
          JSON.stringify({
            number: 5,
            html_url: "https://github.com/other/repo/issues/5",
          }),
      },
    },
  ]);
  assert.equal(
    await new GitHubHost({ runner, repoRoot: "/repo" }).parentIssue(childIssue),
    undefined,
  );
});

test("parent lookup rejects a malformed response", async () => {
  for (const raw of [
    { number: "x" },
    { number: 356 },
    null,
    { number: 0, html_url: childIssue.url },
  ]) {
    const runner = recordingRunner([
      {
        match: /gh api /,
        result: {
          stdout:
            "HTTP/2.0 200 OK\nContent-Type: application/json\n\n" +
            JSON.stringify(raw),
        },
      },
    ]);
    await assert.rejects(
      new GitHubHost({ runner, repoRoot: "/repo" }).parentIssue(childIssue),
      /gh api parent returned an invalid parent/,
    );
  }
});

test("parent lookup rejects an issue without an issue URL before calling gh", async () => {
  const runner = recordingRunner([]);
  await assert.rejects(
    new GitHubHost({ runner, repoRoot: "/repo" }).parentIssue({
      ...childIssue,
      url: "https://github.com/owner/repo",
    }),
  );
  assert.deepEqual(runner.calls, []);
});

test("open PRs include every host page without losing head identity", async () => {
  const raw = (number: number) => ({
    number,
    html_url: `https://github.com/owner/repo/pull/${number}`,
    state: "open",
    draft: true,
    body: null,
    head: { ref: "agent/issue-9-test", repo: { full_name: "fork/repo" } },
    base: { ref: "release" },
  });
  const runner = recordingRunner([
    {
      match: /gh api --paginate --slurp/,
      result: {
        stdout: JSON.stringify([
          [raw(42)],
          [{ ...raw(43), head: { ref: "deleted", repo: null } }],
        ]),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  const prs = await host.listOpenPullRequests();
  assert.deepEqual(
    prs.map((pr) => pr.number),
    [42, 43],
  );
  assert.equal(prs[0]?.headRepository, "fork/repo");
  assert.equal(prs[0]?.baseBranch, "release");
  assert.equal(prs[0]?.draft, true);
  assert.equal(prs[1]?.headRepository, null);
  assert.deepEqual(runner.calls[0], [
    "gh",
    "api",
    "--paginate",
    "--slurp",
    "repos/{owner}/{repo}/pulls?state=open&per_page=100",
  ]);
});

const fork = {
  number: 1,
  url: "https://example/1",
  state: "MERGED",
  isDraft: false,
  body: "fork",
  headRefName: "agent/issue-3-x",
  headRepository: { name: "repo" },
  headRepositoryOwner: { login: "outsider" },
  baseRefName: "release",
};
const deleted = {
  ...fork,
  number: 2,
  url: "https://example/2",
  state: "OPEN",
  isDraft: true,
  body: "deleted",
  headRepository: null,
  headRepositoryOwner: null,
  baseRefName: "main",
};

test("native dependency reads preserve every page and repository identity", async () => {
  const runner = recordingRunner([
    {
      match: /gh api --paginate --slurp/,
      result: {
        stdout: JSON.stringify([
          [
            {
              number: 1,
              state: "closed",
              repository_url: "https://api.github.com/repos/owner/repo",
            },
          ],
          [
            {
              number: 1,
              state: "open",
              repository_url: "https://api.github.com/repos/other/project",
            },
          ],
        ]),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.listIssueDependencies(9), [
    { repository: "owner/repo", number: 1, state: "closed" },
    { repository: "other/project", number: 1, state: "open" },
  ]);
  assert.deepEqual(runner.calls[0], [
    "gh",
    "api",
    "--paginate",
    "--slurp",
    "repos/{owner}/{repo}/issues/9/dependencies/blocked_by?per_page=100",
  ]);
  assert.equal(runner.options[0]?.cwd, "/repo");
});

for (const stdout of [
  "invalid",
  "{}",
  "[{}]",
  "[[null]]",
  '[[{"number":1,"state":"open"}]]',
  '[[{"number":0,"state":"closed","repository_url":"https://api.github.com/repos/a/b"}]]',
  '[[{"number":1,"state":"unknown","repository_url":"https://api.github.com/repos/a/b"}]]',
  '[[{"number":1,"state":"closed","repository_url":"not-a-repository"}]]',
]) {
  test(`native dependency read rejects malformed payload: ${stdout}`, async () => {
    const runner = recordingRunner([{ match: /gh api/, result: { stdout } }]);
    await assert.rejects(
      new GitHubHost({ runner, repoRoot: "/repo" }).listIssueDependencies(9),
    );
  });
}

test("native dependency read accepts a complete empty list but rejects failed pagination", async () => {
  const empty = recordingRunner([
    { match: /gh api/, result: { stdout: "[[]]" } },
  ]);
  assert.deepEqual(
    await new GitHubHost({
      runner: empty,
      repoRoot: "/repo",
    }).listIssueDependencies(9),
    [],
  );
  const failed = recordingRunner([
    {
      match: /gh api/,
      result: {
        code: 1,
        stdout: '[[{"number":1}]]',
        stderr: "page two failed",
      },
    },
  ]);
  await assert.rejects(
    new GitHubHost({ runner: failed, repoRoot: "/repo" }).listIssueDependencies(
      9,
    ),
    /page two failed/,
  );
});

test("native dependency creation resolves the database id, not the issue number", async () => {
  const runner = recordingRunner([
    {
      match: /gh api repos\/\{owner\}\/\{repo\}\/issues\/1$/,
      result: { stdout: '{"id":1001}' },
    },
    { match: /gh api --method POST/, result: { stdout: "{}" } },
  ]);
  await new GitHubHost({ runner, repoRoot: "/repo" }).addIssueDependency(9, 1);
  assert.deepEqual(runner.calls[1], [
    "gh",
    "api",
    "--method",
    "POST",
    "repos/{owner}/{repo}/issues/9/dependencies/blocked_by",
    "-F",
    "issue_id=1001",
  ]);
});

for (const response of [
  { stdout: '{"id":"node-id"}' },
  { code: 1, stderr: "not found" },
]) {
  test(`native dependency creation stops after a failed database id lookup: ${JSON.stringify(response)}`, async () => {
    const runner = recordingRunner([{ match: /gh api/, result: response }]);
    await assert.rejects(
      new GitHubHost({ runner, repoRoot: "/repo" }).addIssueDependency(9, 1),
    );
    assert.equal(runner.calls.length, 1);
  });
}

test("native dependency creation propagates cycle rejection without a reread", async () => {
  const runner = recordingRunner([
    { match: /gh api --method POST/, result: { code: 1, stderr: "cycle" } },
    { match: /gh api/, result: { stdout: '{"id":1001}' } },
  ]);
  await assert.rejects(
    new GitHubHost({ runner, repoRoot: "/repo" }).addIssueDependency(9, 1),
    /cycle/,
  );
  assert.equal(runner.calls.length, 2);
});

test("listPullRequests maps head repository and base branch from repo cwd", async () => {
  const runner = recordingRunner([
    {
      match: /gh pr list/,
      result: {
        stdout: JSON.stringify([
          fork,
          deleted,
          { ...fork, headRefName: "other" },
        ]),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.listPullRequests("agent/issue-3-x"), [
    {
      number: 1,
      url: "https://example/1",
      state: "merged",
      draft: false,
      body: "fork",
      headRepository: "outsider/repo",
      headBranch: "agent/issue-3-x",
      baseBranch: "release",
    },
    {
      number: 2,
      url: "https://example/2",
      state: "open",
      draft: true,
      body: "deleted",
      headRepository: null,
      headBranch: "agent/issue-3-x",
      baseBranch: "main",
    },
  ]);
  assert.deepEqual(runner.calls, [
    [
      "gh",
      "pr",
      "list",
      "--head",
      "agent/issue-3-x",
      "--state",
      "all",
      "--limit",
      "100",
      "--json",
      "number,url,state,isDraft,body,headRefName,headRepository,headRepositoryOwner,baseRefName",
    ],
  ]);
  assert.equal(runner.options[0]?.cwd, "/repo");
});

test("listPullRequests returns nothing for an empty list", async () => {
  const runner = recordingRunner([
    { match: /gh pr list/, result: { stdout: "[]" } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.listPullRequests("agent/issue-3-x"), []);
});

test("pushRepository reads origin, including SSH host aliases", async () => {
  for (const origin of [
    "git@github.com:Owner/repo.git",
    "github-work:owner/repo.git",
  ]) {
    const runner = recordingRunner([
      {
        match: /^git remote get-url origin$/,
        result: { stdout: `${origin}\n` },
      },
    ]);
    const host = new GitHubHost({ runner, repoRoot: "/repo" });
    assert.match(await host.pushRepository(), /^owner\/repo$/i);
    assert.equal(runner.options[0]?.cwd, "/repo");
  }
});

test("setLabels omits an empty remove list", async () => {
  const runner = recordingRunner([{ match: /gh issue edit/, result: {} }]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  await host.setLabels(3, ["a"], []);
  assert.deepEqual(runner.calls, [
    ["gh", "issue", "edit", "3", "--add-label", "a"],
  ]);
});

test("setLabels makes no call for two empty lists", async () => {
  const runner = recordingRunner([]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  await host.setLabels(3, [], []);
  assert.deepEqual(runner.calls, []);
});

test("viewIssue maps labels, authors, comments, and state", async () => {
  const runner = recordingRunner([
    {
      match: /gh issue view/,
      result: {
        stdout: JSON.stringify({
          number: 3,
          title: "Fix",
          body: "Details",
          labels: [{ name: "bug" }],
          state: "OPEN",
          url: "https://example/3",
          author: { login: "octocat" },
          createdAt: "today",
          comments: [
            {
              author: { login: "reviewer" },
              body: "yes",
              createdAt: "later",
              url: "https://example/3#c1",
            },
          ],
        }),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.viewIssue(3), {
    number: 3,
    title: "Fix",
    body: "Details",
    labels: ["bug"],
    state: "open",
    url: "https://example/3",
    author: "octocat",
    createdAt: "today",
    comments: [
      {
        author: "reviewer",
        body: "yes",
        createdAt: "later",
        url: "https://example/3#c1",
      },
    ],
  });
  assert.deepEqual(runner.calls, [
    [
      "gh",
      "issue",
      "view",
      "3",
      "--json",
      "number,title,body,labels,state,url,author,createdAt,comments",
    ],
  ]);
});

const APP_TOKEN_MESSAGE =
  "gh authenticated with a GitHub App installation token; trusted comment authors come from host.login and host.trustedAuthors";

test("checkCli stops when gh --version fails", async () => {
  const runner = recordingRunner([
    { match: /gh --version/, result: { code: 1, stderr: "not installed\n" } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.checkCli(), {
    ok: false,
    message: "gh --version failed: not installed",
  });
  assert.deepEqual(runner.calls, [["gh", "--version"]]);
});

test("checkCli reports the trimmed authenticated login", async () => {
  const runner = recordingRunner([
    { match: /gh --version/, result: {} },
    { match: /gh api user --jq .login/, result: { stdout: "octocat\n" } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.checkCli(), {
    ok: true,
    message: "gh authenticated as octocat",
    login: "octocat",
  });
  assert.deepEqual(runner.calls, [
    ["gh", "--version"],
    ["gh", "api", "user", "--jq", ".login"],
  ]);
});

test("checkCli accepts a GitHub App installation token", async () => {
  const runner = recordingRunner([
    { match: /gh --version/, result: {} },
    {
      match: /gh api user --jq .login/,
      result: {
        code: 1,
        stderr: "HTTP 403: Resource not accessible by integration\n",
      },
    },
    {
      match: /gh api installation\/repositories --jq .total_count/,
      result: { stdout: "1\n" },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.checkCli(), {
    ok: true,
    message: APP_TOKEN_MESSAGE,
  });
  assert.deepEqual(runner.calls, [
    ["gh", "--version"],
    ["gh", "api", "user", "--jq", ".login"],
    ["gh", "api", "installation/repositories", "--jq", ".total_count"],
  ]);
});

test("checkCli names host.trustedAuthors when no token works", async () => {
  const runner = recordingRunner([
    { match: /gh --version/, result: {} },
    {
      match: /gh api user --jq .login/,
      result: { code: 1, stderr: "no token\n" },
    },
    {
      match: /gh api installation\/repositories/,
      result: { code: 1, stderr: "bad credentials\n" },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.checkCli(), {
    ok: false,
    message:
      "No usable GitHub token: gh api user failed: no token; gh api installation/repositories failed: bad credentials. With a GitHub App installation token, trusted comment authors come only from host.login and host.trustedAuthors.",
  });
  assert.ok(!runner.calls.some((call) => call[1] === "auth"));
});

test("github commentIssue returns the comment url", async () => {
  const runner = recordingRunner([
    {
      match: /gh api --method POST/,
      result: {
        stdout: '{"html_url":"https://github.com/o/r/issues/7#issuecomment-9"}',
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.equal(
    await host.commentIssue(7, "Question?"),
    "https://github.com/o/r/issues/7#issuecomment-9",
  );
  assert.deepEqual(runner.calls, [
    [
      "gh",
      "api",
      "--method",
      "POST",
      "repos/{owner}/{repo}/issues/7/comments",
      "--input",
      "-",
    ],
  ]);
  assert.deepEqual(runner.options, [
    { cwd: "/repo", stdin: '{"body":"Question?"}' },
  ]);
});

test("listOpenIssues throws CommandFailedError for gh failure", async () => {
  const runner = recordingRunner([
    {
      match: /gh api --paginate/,
      result: { code: 1, stderr: "permission denied" },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  await assert.rejects(host.listOpenIssues(), (error) => {
    assert.ok(error instanceof CommandFailedError);
    assert.match(error.message, /gh api/);
    assert.match(error.message, /permission denied/);
    return true;
  });
  assert.deepEqual(runner.calls, [
    [
      "gh",
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues?state=open&per_page=100",
    ],
  ]);
});

test("repository maps owner, name, and default branch", async () => {
  const runner = recordingRunner([
    {
      match: /gh repo view/,
      result: {
        stdout: JSON.stringify({
          nameWithOwner: "o/r",
          defaultBranchRef: { name: "main" },
        }),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(await host.repository(), {
    owner: "o",
    repo: "r",
    defaultBranch: "main",
  });
  assert.deepEqual(runner.calls, [
    ["gh", "repo", "view", "--json", "nameWithOwner,defaultBranchRef"],
  ]);
});

test("setup repository lookup distinguishes absence and maps URLs; labels strip hash", async () => {
  const runner = recordingRunner([
    {
      match: /gh repo view o\/missing/,
      result: { code: 1, stderr: "Could not resolve to a Repository" },
    },
    {
      match: /gh repo view o\/r/,
      result: {
        stdout: JSON.stringify({
          url: "https://github.com/o/r",
          sshUrl: "git@github.com:o/r.git",
        }),
      },
    },
    { match: /gh label create/, result: {} },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.equal(
    await host.getRepository({
      owner: "o",
      repo: "missing",
      slug: "o/missing",
    }),
    undefined,
  );
  const target = { owner: "o", repo: "r", slug: "o/r" };
  assert.deepEqual(await host.getRepository(target), {
    publicUrl: "https://github.com/o/r",
    gitRemoteUrl: "git@github.com:o/r.git",
  });
  await host.createLabel(target, {
    name: "bug",
    color: "#0e8a16",
    description: "A bug",
  });
  assert.deepEqual(runner.calls, [
    ["gh", "repo", "view", "o/missing", "--json", "url,sshUrl"],
    ["gh", "repo", "view", "o/r", "--json", "url,sshUrl"],
    [
      "gh",
      "label",
      "create",
      "bug",
      "--color",
      "0e8a16",
      "--description",
      "A bug",
      "--repo",
      "o/r",
    ],
  ]);
});

test("recordingRunner reuses responses with global regexes", async () => {
  const runner = recordingRunner([
    { match: /gh --version/g, result: { stdout: "gh version 2\n" } },
  ]);
  for (let i = 0; i < 3; i++) {
    assert.equal((await runner("gh", ["--version"])).stdout, "gh version 2\n");
  }
});

test("factory selects GitHub", () => {
  const runner = recordingRunner([]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.ok(
    createHostForProvider("github-gh", "octocat", runner, "/repo") instanceof
      host.constructor,
  );
});

test("enumerates all GitHub issue pages, excluding PRs, so oldest selection and triage see older issues", async () => {
  const raw = (number: number) => ({
    number,
    title: "Issue",
    body: "Details",
    labels: [{ name: "agent-ready" }],
    state: "open",
    html_url: `https://example/${number}`,
    user: { login: "alice" },
    created_at: number === 201 ? "2020-01-01" : "2026-01-01",
    comments: 2,
  });
  const pages = [
    Array.from({ length: 100 }, (_, i) => raw(i + 1)),
    Array.from({ length: 100 }, (_, i) => raw(i + 101)),
    [raw(201), { ...raw(202), pull_request: {} }],
  ];
  const runner: import("../process/command.ts").CommandRunner = async (
    _command,
    args,
  ) => ({
    code: 0,
    stderr: "",
    stdout: JSON.stringify(
      args.some((arg) => arg.includes("/dependencies/"))
        ? [[]]
        : args.includes("--paginate") && args.includes("--slurp")
          ? pages
          : pages[0],
    ),
  });
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  const issues = await host.listOpenIssues();
  assert.equal(issues.length, 201);
  const { selectRunIssue } = await import("../kernel/issue-selection.ts");
  const { LabelWorkflowState } = await import("../kernel/label-workflow.ts");
  const { selectTriageCandidates } = await import("../kernel/triage.ts");
  const { DEFAULT_CONFIG } = await import("../config/config.ts");
  const workflow = new LabelWorkflowState(host, DEFAULT_CONFIG.labels);
  const selection = await selectRunIssue({
    host,
    workflow,
    readFacts: async () => {
      throw new Error("no facts");
    },
    warn: () => {},
  });
  assert.equal(
    selection.kind === "selected" ? selection.issue.number : undefined,
    201,
  );
  assert.equal(
    selectTriageCandidates(
      (await workflow.openIssues()).map((i) => ({
        ...i,
        labels: [],
        status: "untriaged",
      })),
      [],
    ).length,
    201,
  );
  assert.equal(issues[200]!.author, "alice");
});

test("github issue sync lists all states, drops pull requests, and passes since", async () => {
  const raw = {
    number: 12,
    title: "Fix",
    body: "Details",
    labels: [{ name: "bug" }],
    state: "closed",
    html_url: "https://host/12",
    user: { login: "author" },
    created_at: "today",
  };
  const runner = recordingRunner([
    {
      match: /gh api/,
      result: {
        stdout: JSON.stringify([
          [raw],
          [
            { ...raw, number: 13, state: "open" },
            { ...raw, pull_request: {} },
          ],
        ]),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  for (const since of ["2026-11-07T10:00:00.000Z", undefined]) {
    const issues = await host.listIssuesSince(since);
    assert.equal(issues.length, 2);
    assert.deepEqual(issues[0], {
      ...raw,
      number: 12,
      title: "Fix",
      body: "Details",
      labels: ["bug"],
      state: "closed",
      url: "https://host/12",
      author: "author",
      createdAt: "today",
      comments: [],
    });
    assert.equal(issues.at(-1)?.state, "open");
    const endpoint =
      "repos/{owner}/{repo}/issues?state=all&per_page=100" +
      (since ? "&since=2026-11-07T10%3A00%3A00.000Z" : "");
    assert.deepEqual(runner.calls.filter((c) => c[0] === "gh").at(-1), [
      "gh",
      "api",
      "--paginate",
      "--slurp",
      endpoint,
    ]);
  }
});

// GitHub REST returns null for an empty description; a null body would make the cached copy damaged.
test("github issue sync maps an empty description to an empty body", async () => {
  const raw = {
    number: 12,
    title: "Fix",
    body: null,
    labels: [],
    state: "open",
    html_url: "https://host/12",
    user: { login: "author" },
    created_at: "2026-11-01T00:00:00Z",
  };
  const runner = recordingRunner([
    { match: /gh api/, result: { stdout: JSON.stringify([[raw]]) } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  for (const issues of [
    await host.listIssuesSince(),
    await host.listOpenIssues(),
  ])
    assert.equal(issues[0]!.body, "");
});

test("github comment sync maps issue number and url", async () => {
  const raw = {
    issue_url: "https://api.github.com/repos/o/r/issues/12",
    html_url: "https://github.com/o/r/issues/12#issuecomment-5",
    user: { login: "author" },
    body: "Reply",
    created_at: "today",
  };
  const runner = recordingRunner([
    { match: /gh api/, result: { stdout: JSON.stringify([[raw], [raw]]) } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  const expected = {
    issue: 12,
    url: "https://github.com/o/r/issues/12#issuecomment-5",
    author: "author",
    body: "Reply",
    createdAt: "today",
  };
  for (const since of ["2026-11-07T10:00:00.000Z", undefined]) {
    assert.deepEqual(await host.listCommentsSince(since), [expected, expected]);
    const endpoint =
      "repos/{owner}/{repo}/issues/comments?per_page=100" +
      (since ? "&since=2026-11-07T10%3A00%3A00.000Z" : "");
    assert.deepEqual(runner.calls.at(-1), [
      "gh",
      "api",
      "--paginate",
      "--slurp",
      endpoint,
    ]);
  }
});

test("github comment sync rejects invalid issue URLs", async () => {
  const raw = {
    issue_url: "https://host/pulls/12",
    html_url: "https://host/comment",
    user: { login: "a" },
    body: "b",
    created_at: "today",
  };
  const runner = recordingRunner([
    { match: /gh api/, result: { stdout: JSON.stringify([[raw]]) } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  await assert.rejects(host.listCommentsSince(), /invalid comment/);
});

// Rejecting these replies prevents publication from succeeding without its reference.
for (const stdout of [
  "{}",
  '{"html_url":42}',
  '{"html_url":null}',
  '{"html_url":""}',
  '{"html_url":"   "}',
  "null",
]) {
  test(`github commentIssue rejects a missing or invalid URL: ${stdout}`, async () => {
    const runner = recordingRunner([
      { match: /gh api --method POST/, result: { stdout } },
    ]);
    const host = new GitHubHost({ runner, repoRoot: "/repo" });
    await assert.rejects(
      host.commentIssue(7, "Question?"),
      /gh api comment returned no html_url/,
    );
  });
}

test("github commentIssue rejects malformed JSON", async () => {
  const runner = recordingRunner([
    { match: /gh api --method POST/, result: { stdout: "not JSON" } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  await assert.rejects(
    host.commentIssue(7, "Question?"),
    /gh api comment returned invalid JSON/,
  );
});

test("markPullRequestReady runs gh pr ready", async () => {
  const runner = recordingRunner([{ match: /^gh pr ready/, result: {} }]);
  await new GitHubHost({ runner, repoRoot: "/repo" }).markPullRequestReady(7);
  assert.deepEqual(runner.calls, [["gh", "pr", "ready", "7"]]);
});

test("a comment body loses the repository root and the home directory", async () => {
  const runner = recordingRunner([
    {
      match: /gh api --method POST/,
      result: { stdout: '{"html_url":"https://github.com/o/r/issues/3#c"}' },
    },
  ]);
  const host = new GitHubHost({
    runner,
    repoRoot: "/home/u/proj",
    home: "/home/u",
  });
  await host.commentIssue(
    3,
    "Log at /home/u/proj/.patchmill/runs/x.log and /home/u/y",
  );
  const stdin = runner.options[0]?.stdin;
  assert.equal(typeof stdin, "string");
  assert.equal(
    (JSON.parse(stdin as string) as { body: string }).body,
    "Log at .patchmill/runs/x.log and ~/y",
  );
});

test("github keeps label colours in the live listing only", async () => {
  const raw = {
    number: 12,
    title: "Fix",
    body: "Details",
    labels: [{ name: "bug", color: "D73A4A" }],
    state: "open",
    html_url: "https://host/12",
    user: { login: "author" },
    created_at: "today",
  };
  const runner = recordingRunner([
    { match: /gh api/, result: { stdout: JSON.stringify([[raw]]) } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual((await host.listOpenIssues())[0]?.labelColors, {
    bug: "#d73a4a",
  });
  assert.equal("labelColors" in (await host.listIssuesSince())[0]!, false);
});

test("github counts comments in the live listing only", async () => {
  const raw = (number: number, extra: object) => ({
    number,
    title: "Fix",
    body: "Details",
    labels: [],
    state: "open",
    html_url: `https://host/${number}`,
    user: { login: "author" },
    created_at: "today",
    ...extra,
  });
  const runner = recordingRunner([
    {
      match: /gh api/,
      result: {
        stdout: JSON.stringify([
          [raw(1, { comments: 3 }), raw(2, {}), raw(3, { comments: "3" })],
        ]),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  const listed = await host.listOpenIssues();
  assert.deepEqual(
    listed.map((issue) => ["commentCount" in issue, issue.commentCount]),
    [
      [true, 3],
      [false, undefined],
      [false, undefined],
    ],
  );
  assert.deepEqual(listed[0]!.comments, []);
  assert.equal("commentCount" in (await host.listIssuesSince())[0]!, false);
});

test("github reads the milestone in the live listing only", async () => {
  const raw = (number: number, milestone: unknown) => ({
    number,
    title: "Fix",
    body: "Details",
    labels: [],
    state: "open",
    html_url: `https://host/${number}`,
    user: { login: "author" },
    created_at: "today",
    milestone,
  });
  const runner = recordingRunner([
    {
      match: /gh api/,
      result: {
        stdout: JSON.stringify([
          [
            raw(1, {
              title: "v1",
              state: "open",
              due_on: "2026-12-15T00:00:00Z",
            }),
            raw(2, { title: "v0", state: "closed", due_on: null }),
            raw(3, null),
            raw(4, { title: "v2", state: "open", closed_issues: 5 }),
            raw(5, { title: "v2", state: "open", closed_issues: -1 }),
            raw(6, { title: "v2", state: "open", closed_issues: "5" }),
          ],
        ]),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(
    (await host.listOpenIssues()).map((issue) => issue.milestone),
    [
      { title: "v1", state: "open", dueOn: "2026-12-15T00:00:00Z" },
      { title: "v0", state: "closed", dueOn: null },
      null,
      { title: "v2", state: "open", dueOn: null, closedIssues: 5 },
      { title: "v2", state: "open", dueOn: null },
      { title: "v2", state: "open", dueOn: null },
    ],
  );
  assert.equal("milestone" in (await host.listIssuesSince())[0]!, false);
});

test("github viewIssue keeps a comment whose account is gone", async () => {
  const comment = { body: "yes", createdAt: "later", url: "https://host/3#c" };
  const runner = recordingRunner([
    {
      match: /gh issue view/,
      result: {
        stdout: JSON.stringify({
          number: 3,
          title: "Fix",
          body: "Details",
          labels: [],
          state: "OPEN",
          url: "https://host/3",
          author: { login: "octocat" },
          createdAt: "today",
          comments: [
            { ...comment, author: { login: "reviewer" } },
            { ...comment, author: null },
          ],
        }),
      },
    },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.deepEqual(
    (await host.viewIssue(3)).comments.map(({ author }) => author),
    ["reviewer", ""],
  );
});

test("github listings keep issues and comments whose account is gone", async () => {
  const raw = {
    number: 3,
    title: "Fix",
    body: "Details",
    labels: [],
    state: "open",
    html_url: "https://host/3",
    issue_url: "https://api.host/repos/o/r/issues/3",
    user: null,
    created_at: "today",
  };
  const runner = recordingRunner([
    { match: /gh api/, result: { stdout: JSON.stringify([[raw]]) } },
  ]);
  const host = new GitHubHost({ runner, repoRoot: "/repo" });
  assert.equal((await host.listCommentsSince())[0]?.author, "");
  assert.equal((await host.listIssuesSince())[0]?.author, "");
});
