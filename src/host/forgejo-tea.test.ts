import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { recordingRunner } from "../../test-support/recording-runner.ts";
import { DEFAULT_CONFIG } from "../config/config.ts";
import { planningWorkspace } from "../kernel/planning-workspace.ts";
import { CommandFailedError } from "../process/command.ts";
import { createHostForProvider } from "./factory.ts";
import { ForgejoHost } from "./forgejo-tea.ts";

test("open PRs paginate and preserve fork, draft, and target facts", async () => {
  const raw = (number: number) => ({
    number,
    html_url: `https://host/owner/repo/pulls/${number}`,
    state: "open",
    merged: false,
    draft: true,
    title: "Change",
    body: null,
    head: { ref: "agent/issue-9-test", repo: { full_name: "fork/repo" } },
    base: { ref: "release" },
  });
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: /pulls\?state=open&page=1&limit=50/,
      result: {
        stdout: JSON.stringify(
          Array.from({ length: 50 }, (_, i) => raw(i + 1)),
        ),
      },
    },
    {
      match: /pulls\?state=open&page=2&limit=50/,
      result: {
        stdout: JSON.stringify([
          { ...raw(51), head: { ref: "deleted", repo: null } },
        ]),
      },
    },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "work" });
  const prs = await host.listOpenPullRequests();
  assert.equal(prs.length, 51);
  assert.equal(prs[0]?.headRepository, "fork/repo");
  assert.equal(prs[0]?.baseBranch, "release");
  assert.equal(prs[0]?.draft, true);
  assert.equal(prs[50]?.headRepository, null);
});

const target = { owner: "owner", repo: "repo", slug: "owner/repo" };
const label = { name: "bug", color: "ff0000", description: "Broken" };
const rawIssue = {
  number: 3,
  title: "Fix",
  body: "Details",
  labels: [{ name: "bug" }],
  state: "open",
  html_url: "https://host/3",
  user: { login: "author" },
  created_at: "today",
};
function fixture(
  stdout = "[]",
  login = "name",
  origin = "git@host:owner/repo.git",
) {
  const runner = recordingRunner([
    { match: /^git remote get-url origin$/, result: { stdout: origin } },
    { match: /^tea /, result: { stdout } },
  ]);
  return {
    runner,
    host: new ForgejoHost({ runner, repoRoot: "/repo", login }),
  };
}

test("parent lookup reads only a leading Part of line without API calls", async () => {
  for (const [body, expected] of [
    ["Part of #356", 356],
    ["\n\nPart of #356.\nMore", 356],
    ["part of #356", undefined],
    ["See #1\nPart of #356", undefined],
    ["", undefined],
    ["Part of #357", undefined],
    ["Part of #0", undefined],
    ["Part of #99999999999999999999", undefined],
  ] as const) {
    const { runner, host } = fixture();
    const issue = {
      number: 357,
      title: "Child",
      body,
      labels: [],
      state: "open" as const,
      url: "https://host/357",
      author: "tester",
      createdAt: "today",
      comments: [],
    };
    assert.equal(await host.parentIssue(issue), expected, body);
    assert.deepEqual(runner.calls, []);
  }
});

test("native dependency reads paginate and preserve cross-repository identity", async () => {
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: /dependencies\?page=1&limit=50/,
      result: {
        stdout: JSON.stringify(
          Array.from({ length: 50 }, (_, i) => ({
            number: i + 1,
            state: "closed",
            repository: { full_name: "owner/repo" },
          })),
        ),
      },
    },
    {
      match: /dependencies\?page=2&limit=50/,
      result: {
        stdout: JSON.stringify([
          {
            number: 1,
            state: "open",
            repository: { full_name: "other/project" },
          },
        ]),
      },
    },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "work" });
  const dependencies = await host.listIssueDependencies(9);
  assert.equal(dependencies.length, 51);
  assert.deepEqual(dependencies[0], {
    repository: "owner/repo",
    number: 1,
    state: "closed",
  });
  assert.deepEqual(dependencies[50], {
    repository: "other/project",
    number: 1,
    state: "open",
  });
  for (const [i, call] of runner.calls.entries()) {
    assert.equal(runner.options[i]?.cwd, "/repo");
    if (call[0] === "tea") {
      assert.ok(call.includes("owner/repo"));
      assert.ok(call.includes("work"));
    }
  }
});

for (const stdout of [
  "invalid",
  "{}",
  "[null]",
  '[{"number":1,"state":"open"}]',
  '[{"number":1,"state":"unknown","repository":{"full_name":"a/b"}}]',
  '[{"number":0,"state":"closed","repository":{"full_name":"a/b"}}]',
  '[{"number":1,"state":"closed","repository":{"full_name":"missing-slash"}}]',
]) {
  test(`native dependency read rejects malformed payload: ${stdout}`, async () => {
    await assert.rejects(fixture(stdout).host.listIssueDependencies(9));
  });
}

test("native dependency read accepts empty results and rejects a failed later page", async () => {
  assert.deepEqual(await fixture("[]").host.listIssueDependencies(9), []);
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: /page=1&/,
      result: {
        stdout: JSON.stringify(
          Array.from({ length: 50 }, () => ({
            number: 1,
            state: "closed",
            repository: { full_name: "owner/repo" },
          })),
        ),
      },
    },
    { match: /page=2&/, result: { code: 1, stderr: "page two failed" } },
  ]);
  await assert.rejects(
    new ForgejoHost({
      runner,
      repoRoot: "/repo",
      login: "",
    }).listIssueDependencies(9),
    /page two failed/,
  );
});

for (const login of ["work", ""]) {
  test(`native dependency creation uses the dependency direction and JSON index with profile ${JSON.stringify(login)}`, async () => {
    const { host, runner } = fixture("{}", login);
    await host.addIssueDependency(9, 1);
    assert.deepEqual(runner.calls.at(-1), [
      "tea",
      "api",
      "/repos/{owner}/{repo}/issues/9/dependencies",
      "--method",
      "POST",
      "-d",
      '{"owner":"owner","repo":"repo","index":1}',
      "--repo",
      "owner/repo",
      ...(login ? ["--login", login] : []),
    ]);
  });
}

test("native dependency creation propagates errors without rereading", async () => {
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    { match: /^tea /, result: { code: 1, stderr: "cycle" } },
  ]);
  await assert.rejects(
    new ForgejoHost({
      runner,
      repoRoot: "/repo",
      login: "",
    }).addIssueDependency(9, 1),
    /cycle/,
  );
  assert.equal(runner.calls.filter((call) => call[0] === "tea").length, 1);
});

test("clone guidance preserves the no-login command", () => {
  assert.equal(
    fixture("[]", "").host.cloneCommand(target),
    "tea clone owner/repo",
  );
});

for (const login of [
  "selected",
  'team\'s sandbox; $(printf injected)\n"quoted"\\path',
]) {
  test(`clone guidance selects the named login safely through a shell: ${JSON.stringify(login)}`, () => {
    const command = fixture("[]", login).host.cloneCommand(target);
    // Capture shell-parsed argv locally, without ever invoking the tea binary.
    const output = execFileSync(
      "/bin/sh",
      ["-c", `tea() { printf '%s\\000' "$@"; }\n${command}`],
      { encoding: "utf8" },
    );
    assert.deepEqual(output.split("\0").slice(0, -1), [
      "clone",
      "--login",
      login,
      "owner/repo",
    ]);
  });
}

test("factory constructs Forgejo", () => {
  assert.ok(
    createHostForProvider(
      "forgejo-tea",
      "name",
      recordingRunner([]),
      "/repo",
    ) instanceof ForgejoHost,
  );
});

for (const login of ["name", ""]) {
  test(`repository operations carry repo context and login ${JSON.stringify(login)}`, async () => {
    const runner = recordingRunner([
      { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
      {
        match: /tea api .*\/comments --method POST/,
        result: { stdout: '{"html_url":"https://host/3#comment"}' },
      },
      { match: /^tea /, result: { stdout: "[]" } },
    ]);
    const host = new ForgejoHost({ runner, repoRoot: "/repo", login });
    await host.listOpenIssues();
    await host.listLabels();
    await host.createLabel(label);
    await host.commentIssue(3, "hello");
    await host.setLabels(3, ["bug"], ["old"]);
    await host.listPullRequests("topic");
    for (const [i, call] of runner.calls.entries()) {
      assert.equal(runner.options[i]?.cwd, "/repo");
      if (call[0] !== "tea") continue;
      assert.deepEqual(
        call.slice(call.indexOf("--repo"), call.indexOf("--repo") + 2),
        ["--repo", "owner/repo"],
      );
      assert.equal(call.includes("--login"), Boolean(login));
      if (login)
        assert.deepEqual(
          call.slice(call.indexOf("--login"), call.indexOf("--login") + 2),
          ["--login", "name"],
        );
    }
    const edits = runner.calls.filter(
      (c) => c[1] === "issues" && c[2] === "edit",
    );
    assert.equal(edits.length, 2);
    assert.ok(edits[0]?.includes("--add-labels"));
    assert.ok(!edits[0]?.includes("--remove-labels"));
    assert.ok(edits[1]?.includes("--remove-labels"));
    assert.ok(!edits[1]?.includes("--add-labels"));
    assert.ok(
      runner.calls.some(
        (c) =>
          c[1] === "api" &&
          c[2] === "/repos/{owner}/{repo}/issues/3/comments" &&
          c.includes("POST") &&
          c.includes('{"body":"hello"}'),
      ),
    );
  });
}

function labelFixture(failing: "add" | "remove") {
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: new RegExp(`--${failing}-labels`),
      result: { code: 1, stderr: "label service unavailable" },
    },
    { match: /^tea /, result: {} },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "" });
  const edits = () =>
    runner.calls.filter((c) => c[1] === "issues" && c[2] === "edit");
  return { host, edits };
}

test("a failed replacement leaves the previous workflow labels in place", async () => {
  const { host, edits } = labelFixture("add");
  await assert.rejects(
    host.setLabels(3, ["agent-done"], ["in-progress"]),
    CommandFailedError,
  );
  assert.equal(edits().length, 1);
  assert.ok(!edits()[0]?.includes("--remove-labels"));
});

test("a failed removal after replacement reports the partial transition", async () => {
  const { host } = labelFixture("remove");
  await assert.rejects(
    host.setLabels(3, ["agent-done"], ["in-progress"]),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /#3/);
      assert.match(error.message, /added agent-done/);
      assert.match(error.message, /in-progress/);
      assert.match(error.message, /label service unavailable/);
      assert.ok(error.cause instanceof CommandFailedError);
      return true;
    },
  );
});

test("labels being added are never removed in the same transition", async () => {
  const { runner, host } = fixture();
  await host.setLabels(3, ["in-progress"], ["in-progress", "agent-ready"]);
  const removal = runner.calls.find((c) => c.includes("--remove-labels"));
  assert.equal(
    removal?.[removal.indexOf("--remove-labels") + 1],
    "agent-ready",
  );
});

test("empty label edits do not even look up origin", async () => {
  const { host, runner } = fixture();
  await host.setLabels(3, [], []);
  assert.deepEqual(runner.calls, []);
});

for (const origin of [
  "https://host/owner/repo.git",
  "ssh://git@host/owner/repo.git",
  "git@host:owner/repo.git",
]) {
  test(`repository resolves ${origin}`, async () => {
    const { host } = fixture('{"default_branch":"main"}', "", origin);
    assert.deepEqual(await host.repository(), {
      owner: "owner",
      repo: "repo",
      defaultBranch: "main",
    });
  });
}
for (const origin of [
  "/tmp/repo",
  "https://host/a/b/c",
  "https://host/only",
  "nonsense",
]) {
  test(`invalid origin fails clearly: ${origin}`, async () => {
    await assert.rejects(
      fixture("[]", "", origin).host.repository(),
      /origin.*owner\/repo/i,
    );
  });
}

test("issues exclude PRs and map API fields", async () => {
  const { host } = fixture(
    JSON.stringify([rawIssue, { ...rawIssue, pull_request: {} }]),
  );
  assert.deepEqual(await host.listOpenIssues(), [
    {
      number: 3,
      title: "Fix",
      body: "Details",
      labels: ["bug"],
      state: "open",
      url: "https://host/3",
      author: "author",
      createdAt: "today",
      comments: [],
    },
  ]);
});

test("viewIssue preserves all comment pages", async () => {
  const comment = {
    user: { login: "reviewer" },
    body: "yes",
    created_at: "later",
    html_url: "https://host/3#c1",
  };
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: /comments\?page=1&limit=50/,
      result: {
        stdout: JSON.stringify(Array.from({ length: 50 }, () => comment)),
      },
    },
    {
      match: /comments\?page=2&limit=50/,
      result: { stdout: JSON.stringify([comment]) },
    },
    { match: /issues\/3/, result: { stdout: JSON.stringify(rawIssue) } },
  ]);
  const issue = await new ForgejoHost({
    runner,
    repoRoot: "/repo",
    login: "",
  }).viewIssue(3);
  assert.equal(issue.comments.length, 51);
  assert.deepEqual(issue.comments[50], {
    author: "reviewer",
    body: "yes",
    createdAt: "later",
    url: "https://host/3#c1",
  });
});

const pr = {
  number: 1,
  html_url: "https://host/pr/1",
  state: "closed",
  merged: false,
  body: "body",
  title: "Change",
  head: { ref: "topic", repo: { full_name: "outsider/repo" } },
  base: { ref: "release" },
};
for (const [raw, state, draft, headRepository] of [
  [{ ...pr, state: "open", draft: true }, "open", true, "outsider/repo"],
  [{ ...pr, merged: true }, "merged", false, "outsider/repo"],
  [
    { ...pr, title: "WIP: Change", head: { ref: "topic", repo: null } },
    "closed",
    true,
    null,
  ],
] as const) {
  test(`listPullRequests maps ${state}, draft, head repository, and base`, async () => {
    const { host } = fixture(
      JSON.stringify([{ ...pr, state: "open", head: { ref: "other" } }, raw]),
    );
    assert.deepEqual(await host.listPullRequests("topic"), [
      {
        number: 1,
        url: "https://host/pr/1",
        state,
        draft,
        body: "body",
        headRepository,
        headBranch: "topic",
        baseBranch: "release",
      },
    ]);
    assert.deepEqual(await host.listPullRequests("missing"), []);
  });
}

test("listPullRequests finds a merged pull request after the head branch is deleted", async () => {
  const deleted = {
    ...pr,
    merged: true,
    head: {
      ref: "refs/pull/1/head",
      label: "agent/issue-9--spec",
      repo: { full_name: "owner/repo" },
    },
  };
  const otherDeleted = {
    ...deleted,
    number: 2,
    head: { ...deleted.head, ref: "refs/pull/2/head", label: "other" },
  };
  const noLabel = {
    ...deleted,
    number: 3,
    head: { ref: "refs/pull/3/head", repo: { full_name: "owner/repo" } },
  };
  const { host } = fixture(JSON.stringify([otherDeleted, noLabel, deleted]));
  const found = await host.listPullRequests("agent/issue-9--spec");
  assert.deepEqual(
    found.map((p) => [p.number, p.state, p.headBranch, p.headRepository]),
    [[1, "merged", "agent/issue-9--spec", "owner/repo"]],
  );
  assert.deepEqual(await host.listPullRequests("refs/pull/1/head"), []);
});

test("the head label is used only for a refs/pull head and loses an owner prefix", async () => {
  const existing = {
    ...pr,
    head: { ref: "topic", label: "owner:other", repo: null },
  };
  const prefixed = {
    ...pr,
    number: 2,
    head: { ref: "refs/pull/2/head", label: "owner:topic", repo: null },
  };
  const { host } = fixture(JSON.stringify([existing, prefixed]));
  assert.deepEqual(
    (await host.listPullRequests("topic")).map((p) => p.number),
    [1, 2],
  );
  assert.deepEqual(await host.listPullRequests("other"), []);
});

test("an open pull request with a deleted head branch keeps its branch name", async () => {
  const { host } = fixture(
    JSON.stringify([
      {
        ...pr,
        state: "open",
        head: {
          ref: "refs/pull/1/head",
          label: "topic",
          repo: { full_name: "owner/repo" },
        },
      },
    ]),
  );
  assert.deepEqual(
    (await host.listOpenPullRequests()).map((p) => p.headBranch),
    ["topic"],
  );
});

test("a merged spec pull request with a deleted head branch passes the spec gate", async () => {
  const merged = {
    ...pr,
    merged: true,
    base: { ref: "main" },
    head: {
      ref: "refs/pull/1/head",
      label: "agent/issue-9-add-login--spec",
      repo: { full_name: "owner/repo" },
    },
  };
  const { host } = fixture(JSON.stringify([merged]));
  const result = await planningWorkspace({
    host,
    workflow: {
      ...DEFAULT_CONFIG.workflow,
      specApproval: { required: true },
      planApproval: { required: false },
    },
    issue: {
      number: 9,
      title: "Add login",
      body: "",
      labels: [],
      state: "open",
      url: "https://host/9",
      author: "author",
      createdAt: "today",
      comments: [],
    },
    branches: [],
    baseBranch: "main",
    baseSlugs: ["add-login"],
    labels: DEFAULT_CONFIG.labels,
  });
  assert.equal(result.kind, "workspace");
  if (result.kind !== "workspace") return;
  assert.equal(result.workspace.stage, "implementation");
  assert.deepEqual(result.workspace.merged, ["spec"]);
  assert.equal(result.workspace.branch, "agent/issue-9-add-login");
});

test("pushRepository is origin's owner/repo", async () => {
  const { host } = fixture("[]", "", "forgejo-alias:owner/repo.git");
  assert.equal(await host.pushRepository(), "owner/repo");
});

test("setup operations use explicit target without origin and valid unscoped repo commands", async () => {
  const { host, runner } = fixture(
    JSON.stringify([
      { owner: { login: "owner" }, name: "repo", url: "web", ssh: "ssh" },
    ]),
  );
  assert.deepEqual(await host.getRepository(target), {
    publicUrl: "web",
    gitRemoteUrl: "ssh",
  });
  await host.createPublicRepo(target);
  await host.deleteRepo(target);
  await host.createLabel(target, label);
  await host.listLabels(target);
  await host.createIssue(target, {
    title: "Fix",
    body: "Body",
    labels: ["bug"],
  });
  assert.ok(runner.calls.every((c) => c[0] === "tea"));
  for (const call of runner.calls.filter((c) => c[1] === "repos")) {
    assert.ok(!call.includes("--repo"));
    assert.ok(call.includes("--owner"));
    assert.deepEqual(call.slice(-2), ["--login", "name"]);
  }
  assert.ok(
    runner.calls.some((c) => c.includes("--labels") && c.includes("bug")),
  );
});

test("repository absence is only a successful empty search; command and JSON errors propagate", async () => {
  assert.equal(await fixture().host.getRepository(target), undefined);
  const runner = recordingRunner([
    { match: /tea /, result: { code: 1, stderr: "authentication failed" } },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "" });
  await assert.rejects(host.getRepository(target), CommandFailedError);
  await assert.rejects(host.createPublicRepo(target), CommandFailedError);
  await assert.rejects(
    fixture("not JSON").host.listOpenIssues(),
    /invalid JSON/,
  );
});

for (const login of ["selected", ""]) {
  test(`checkCli resolves authenticated user without origin for ${login || "default"}`, async () => {
    const runner = recordingRunner([
      { match: /tea --help/, result: {} },
      {
        match: /tea logins list --output json/,
        result: {
          stdout: JSON.stringify([
            { name: "selected", user: "alice", default: false },
            { name: "other", user: "bob", default: "true" },
          ]),
        },
      },
    ]);
    assert.equal(
      (await new ForgejoHost({ runner, repoRoot: "/repo", login }).checkCli())
        .login,
      login ? "alice" : "bob",
    );
    assert.deepEqual(runner.calls, [
      ["tea", "--help"],
      ["tea", "logins", "list", "--output", "json"],
    ]);
  });
}
test("checkCli returns false for unavailable tea or missing login", async () => {
  for (const responses of [
    [{ match: /tea /, result: { code: -1, stderr: "ENOENT" } }],
    [
      { match: /tea --help/, result: {} },
      { match: /tea logins/, result: { stdout: "[]" } },
    ],
  ]) {
    const host = new ForgejoHost({
      runner: recordingRunner(responses),
      repoRoot: "/repo",
      login: "missing",
    });
    assert.equal((await host.checkCli()).ok, false);
  }
});

test("repository search checks later full pages and stops at a short final page", async () => {
  for (const found of [true, false]) {
    const runner = recordingRunner([
      {
        match: /--page 1/,
        result: {
          stdout: JSON.stringify(
            Array.from({ length: 50 }, () => ({
              owner: "owner",
              name: "similar",
              url: "other",
              ssh: "other",
            })),
          ),
        },
      },
      {
        match: /--page 2/,
        result: {
          stdout: JSON.stringify(
            found
              ? [{ owner: "owner", name: "repo", url: "web", ssh: "ssh" }]
              : [],
          ),
        },
      },
      { match: /tea repos search/, result: { stdout: "[]" } },
    ]);
    const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "name" });
    assert.deepEqual(
      await host.getRepository(target),
      found ? { publicUrl: "web", gitRemoteUrl: "ssh" } : undefined,
    );
    assert.equal(runner.calls.length, 2);
    assert.ok(
      runner.calls.every(
        (c) =>
          c.includes("--owner") &&
          c.includes("--login") &&
          !c.includes("--repo"),
      ),
    );
  }
});

test("failed issue, comment, label, PR and origin commands retain operational diagnostics", async () => {
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    { match: /^tea /, result: { code: 1, stderr: "server unavailable" } },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "" });
  for (const operation of [
    () => host.listOpenIssues(),
    () => host.viewIssue(3),
    () => host.commentIssue(3, "body"),
    () => host.setLabels(3, ["bug"], []),
    () => host.listPullRequests("topic"),
  ]) {
    await assert.rejects(operation(), (error) => {
      assert.ok(error instanceof CommandFailedError);
      assert.match(error.message, /server unavailable/);
      return true;
    });
  }
  const failedOrigin = new ForgejoHost({
    runner: recordingRunner([
      { match: /^git /, result: { code: 1, stderr: "no origin" } },
    ]),
    repoRoot: "/repo",
    login: "",
  });
  await assert.rejects(failedOrigin.repository(), CommandFailedError);
});

test("forgejo issue sync lists all states, drops pull requests, and passes since", async () => {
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
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: /page=1/,
      result: { stdout: JSON.stringify(Array.from({ length: 50 }, () => raw)) },
    },
    {
      match: /page=2/,
      result: {
        stdout: JSON.stringify([
          { ...raw, number: 13, state: "open" },
          { ...raw, pull_request: {} },
        ]),
      },
    },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "" });
  for (const since of ["2026-11-07T10:00:00.000Z", undefined]) {
    const issues = await host.listIssuesSince(since);
    assert.equal(issues.length, 51);
    assert.deepEqual(issues[0], {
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
      "/repos/{owner}/{repo}/issues?state=all&type=issues" +
      (since ? "&since=2026-11-07T10%3A00%3A00.000Z" : "");
    assert.deepEqual(runner.calls.filter((c) => c[0] === "tea").at(-2), [
      "tea",
      "api",
      endpoint + "&page=1&limit=50",
      "--repo",
      "owner/repo",
    ]);
  }
});

test("forgejo comment sync maps issue number and url", async () => {
  const raw = {
    issue_url: "https://api.github.com/repos/o/r/issues/12",
    html_url: "https://github.com/o/r/issues/12#issuecomment-5",
    user: { login: "author" },
    body: "Reply",
    created_at: "today",
  };
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    { match: /tea api/, result: { stdout: JSON.stringify([raw]) } },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "" });
  const expected = {
    issue: 12,
    url: "https://github.com/o/r/issues/12#issuecomment-5",
    author: "author",
    body: "Reply",
    createdAt: "today",
  };
  for (const since of ["2026-11-07T10:00:00.000Z", undefined]) {
    assert.deepEqual(await host.listCommentsSince(since), [expected]);
    const endpoint =
      "/repos/{owner}/{repo}/issues/comments" +
      (since ? "?since=2026-11-07T10%3A00%3A00.000Z" : "");
    assert.deepEqual(runner.calls.at(-1), [
      "tea",
      "api",
      endpoint + (since ? "&" : "?") + "page=1&limit=50",
      "--repo",
      "owner/repo",
    ]);
  }
});

test("forgejo comment sync rejects invalid issue URLs", async () => {
  const raw = {
    issue_url: "https://host/pulls/12",
    html_url: "https://host/comment",
    user: { login: "a" },
    body: "b",
    created_at: "today",
  };
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    { match: /tea api/, result: { stdout: JSON.stringify([raw]) } },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "" });
  await assert.rejects(host.listCommentsSince(), /invalid comment/);
});

test("forgejo commentIssue returns the comment url", async () => {
  const { host, runner } = fixture(
    '{"html_url":"https://github.com/o/r/issues/7#issuecomment-9"}',
    "",
  );
  assert.equal(
    await host.commentIssue(7, "Question?"),
    "https://github.com/o/r/issues/7#issuecomment-9",
  );
  assert.deepEqual(runner.calls.at(-1), [
    "tea",
    "api",
    "/repos/{owner}/{repo}/issues/7/comments",
    "--method",
    "POST",
    "-d",
    '{"body":"Question?"}',
    "--repo",
    "owner/repo",
  ]);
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
  test(`forgejo commentIssue rejects a missing or invalid URL: ${stdout}`, async () => {
    const { host } = fixture(stdout);
    await assert.rejects(
      host.commentIssue(7, "Question?"),
      /tea api comment returned no html_url/,
    );
  });
}

test("forgejo commentIssue rejects malformed JSON", async () => {
  const { host } = fixture("not JSON");
  await assert.rejects(
    host.commentIssue(7, "Question?"),
    /tea returned invalid JSON/,
  );
});

function readyFixture(pull: { title: string; draft: boolean }) {
  const runner = recordingRunner([
    {
      match: /^git remote get-url origin$/,
      result: { stdout: "git@host:owner/repo.git" },
    },
    { match: /^tea api \S+ --method PATCH/, result: { stdout: "{}" } },
    { match: /^tea api /, result: { stdout: JSON.stringify(pull) } },
  ]);
  return {
    runner,
    host: new ForgejoHost({ runner, repoRoot: "/repo", login: "" }),
  };
}
const patches = (calls: string[][]) => calls.filter((c) => c.includes("PATCH"));

test("markPullRequestReady removes the WIP prefix from the title", async () => {
  const { runner, host } = readyFixture({
    title: "WIP: Add polls",
    draft: true,
  });
  await host.markPullRequestReady(7);
  assert.deepEqual(patches(runner.calls), [
    [
      "tea",
      "api",
      "/repos/{owner}/{repo}/pulls/7",
      "--method",
      "PATCH",
      "-d",
      '{"title":"Add polls"}',
      "--repo",
      "owner/repo",
    ],
  ]);
  assert.deepEqual(runner.calls.find((c) => c[0] === "tea")?.slice(0, 3), [
    "tea",
    "api",
    "/repos/{owner}/{repo}/pulls/7",
  ]);
});

test("markPullRequestReady makes no change for a ready pull request", async () => {
  const { runner, host } = readyFixture({ title: "Add polls", draft: false });
  await host.markPullRequestReady(7);
  assert.deepEqual(patches(runner.calls), []);
});

test("markPullRequestReady throws for a draft without a known prefix", async () => {
  const { runner, host } = readyFixture({ title: "Add polls", draft: true });
  await assert.rejects(host.markPullRequestReady(7), /prefix/);
  assert.deepEqual(patches(runner.calls), []);
});

test("a comment body loses the repository root and the home directory", async () => {
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: /tea api .*\/comments --method POST/,
      result: { stdout: '{"html_url":"https://host/3#comment"}' },
    },
  ]);
  const host = new ForgejoHost({
    runner,
    repoRoot: "/home/u/proj",
    home: "/home/u",
    login: "",
  });
  await host.commentIssue(
    3,
    "Log at /home/u/proj/.patchmill/runs/x.log and /home/u/y",
  );
  const call = runner.calls.find((argv) => argv[0] === "tea")!;
  const data = call[call.indexOf("-d") + 1]!;
  assert.equal(
    (JSON.parse(data) as { body: string }).body,
    "Log at .patchmill/runs/x.log and ~/y",
  );
});

test("forgejo keeps label colours in the live listing only", async () => {
  const { host } = fixture(
    JSON.stringify([
      { ...rawIssue, labels: [{ name: "bug", color: "D73A4A" }] },
    ]),
  );
  assert.deepEqual((await host.listOpenIssues())[0]?.labelColors, {
    bug: "#d73a4a",
  });
  assert.equal("labelColors" in (await host.listIssuesSince())[0]!, false);
});

test("forgejo counts comments in the live listing only", async () => {
  const { comments: _, ...plain } = { comments: 0, ...rawIssue };
  const { host } = fixture(
    JSON.stringify([
      { ...plain, comments: 3 },
      plain,
      { ...plain, comments: "3" },
    ]),
  );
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

test("forgejo reads the milestone in the live listing only", async () => {
  const { host } = fixture(
    JSON.stringify([
      {
        ...rawIssue,
        milestone: {
          title: "v1",
          state: "open",
          due_on: "2026-12-15T00:00:00Z",
        },
      },
      {
        ...rawIssue,
        milestone: { title: "v0", state: "closed", due_on: null },
      },
      { ...rawIssue, milestone: null },
      ...[5, -1, "5"].map((closed_issues) => ({
        ...rawIssue,
        milestone: { title: "v2", state: "open", closed_issues },
      })),
    ]),
  );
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

test("forgejo viewIssue keeps a comment whose account is gone", async () => {
  const comment = { body: "yes", created_at: "later", html_url: "https://h/3" };
  const runner = recordingRunner([
    { match: /^git /, result: { stdout: "git@host:owner/repo.git" } },
    {
      match: /comments\?page=1&limit=50/,
      result: {
        stdout: JSON.stringify([
          { ...comment, user: { login: "reviewer" } },
          { ...comment, user: null },
        ]),
      },
    },
    { match: /issues\/3/, result: { stdout: JSON.stringify(rawIssue) } },
  ]);
  const host = new ForgejoHost({ runner, repoRoot: "/repo", login: "" });
  assert.deepEqual(
    (await host.viewIssue(3)).comments.map(({ author }) => author),
    ["reviewer", ""],
  );
});

test("forgejo listings keep issues and comments whose account is gone", async () => {
  const { host } = fixture(
    JSON.stringify([
      { ...rawIssue, issue_url: "https://host/o/r/issues/3", user: null },
    ]),
  );
  assert.equal((await host.listCommentsSince())[0]?.author, "");
  assert.equal((await host.listIssuesSince())[0]?.author, "");
});
