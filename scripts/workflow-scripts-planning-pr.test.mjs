import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { closesIssue } from "../src/kernel/verify.ts";
import {
  CLOSING_REFERENCE_CASES,
  HOSTS,
  createScriptFixture,
} from "./workflow-scripts-fixture.mjs";

const BRANCH = "agent/issue-7-x--spec";

/**
 * A fixture whose origin has `develop` and the planning branch, with the local
 * branch one commit ahead, so a push would change origin.
 */
function planningFixture(host, options = {}) {
  const fixture = createScriptFixture({
    host,
    title: 'Ship "it" $now',
    ...options,
  });
  fixture.git(["push", "origin", "main:refs/heads/develop"]);
  const path = join(fixture.root, ".worktrees", "spec");
  fixture.git(["worktree", "add", "-b", BRANCH, path, "main"]);
  fixture.commit(path, "spec.md", "spec v1\n");
  fixture.git(["push", "origin", `${BRANCH}:${BRANCH}`]);
  fixture.commit(path, "spec.md", "spec v2\n");
  fixture.worktree = path;
  return fixture;
}

const env = { PATCHMILL_BRANCH: BRANCH, PATCHMILL_BASE: "develop" };

function creates(fixture) {
  return fixture.writes().filter((call) => call.args.includes("create"));
}

function assertUnchanged(fixture, result, refs) {
  assert.equal(result.code, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(fixture.originRefs(), refs);
  assert.deepEqual(creates(fixture), []);
}

for (const host of HOSTS) {
  test(`${host}/planning-pr-create creates a ready planning pull request`, async () => {
    const fixture = planningFixture(host);
    const result = await fixture.run("planning-pr-create", [], {
      env,
      stdin: "Spec and plan.\n",
    });
    assert.equal(result.code, 0, result.stderr);
    const created = fixture.state().pulls.at(-1);
    assert.equal(
      result.stdout,
      `PR=${created.number}\nPR_URL=${created.url}\n`,
    );
    assert.equal(created.base, "develop");
    assert.equal(created.head, BRANCH);
    assert.equal(created.body, "Spec and plan.\n\nRefs #7");
    assert.equal(created.title, 'docs(planning): Ship "it" $now');
    assert.equal(created.draft, false);
    assert.equal(
      fixture.git(["rev-parse", BRANCH], fixture.origin),
      fixture.git(["rev-parse", BRANCH]),
    );
  });

  test(`${host}/planning-pr-create uses PATCHMILL_PR_TITLE`, async () => {
    const fixture = planningFixture(host);
    const title = 'docs(x): "quoted" $HOME `tick` é';
    const result = await fixture.run("planning-pr-create", [], {
      env: { ...env, PATCHMILL_PR_TITLE: title },
    });
    assert.equal(result.code, 0, result.stderr);
    const created = fixture.state().pulls.at(-1);
    assert.equal(created.title, title);
    assert.equal(created.body, "Refs #7");
    assert.ok(
      !fixture.calls().some((call) => call.args.join(" ").includes("issues/7")),
    );
  });

  test(`${host}/planning-pr-create creates a draft`, async () => {
    const fixture = planningFixture(host);
    const result = await fixture.run("planning-pr-create", ["--draft"], {
      env: { ...env, PATCHMILL_PR_TITLE: "docs(x): plan" },
    });
    assert.equal(result.code, 0, result.stderr);
    const created = fixture.state().pulls.at(-1);
    if (host === "github-gh") {
      assert.equal(created.draft, true);
      assert.equal(created.title, "docs(x): plan");
    } else {
      assert.equal(created.title, "WIP: docs(x): plan");
    }
  });

  test(`${host}/planning-pr-create reuses an open pull request`, async () => {
    const fixture = planningFixture(host);
    const first = await fixture.run("planning-pr-create", [], {
      env,
      stdin: "S",
    });
    assert.equal(first.code, 0, first.stderr);
    fixture.clearCalls();
    const second = await fixture.run("planning-pr-create", [], {
      env,
      stdin: "S",
    });
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout, first.stdout);
    assert.deepEqual(fixture.writes(), []);
  });

  test(`${host}/planning-pr-create refuses a body that closes the issue`, async () => {
    const fixture = planningFixture(host);
    const refs = fixture.originRefs();
    for (const body of CLOSING_REFERENCE_CASES) {
      if (!closesIssue(body, 7, { owner: "acme", repo: "widgets" })) continue;
      const result = await fixture.run("planning-pr-create", [], {
        env,
        stdin: body,
      });
      assertUnchanged(fixture, result, refs);
      assert.match(result.stderr, /must not close #7/);
    }
  });

  test(`${host}/planning-pr-create accepts a body that does not close the issue`, async () => {
    for (const body of CLOSING_REFERENCE_CASES) {
      if (closesIssue(body, 7, { owner: "acme", repo: "widgets" })) continue;
      const fixture = createScriptFixture({ host });
      fixture.git(["branch", "agent/issue-7--plan"]);
      const result = await fixture.run("planning-pr-create", [], {
        env: {
          PATCHMILL_BRANCH: "agent/issue-7--plan",
          PATCHMILL_PR_TITLE: "t",
        },
        stdin: body,
      });
      assert.equal(result.code, 0, `${JSON.stringify(body)}: ${result.stderr}`);
    }
  });

  for (const [name, fields, reason] of [
    [
      "into another base",
      { base: "main", body: "Refs #7" },
      /targets main, not develop/,
    ],
    [
      "that closes the issue",
      { base: "develop", body: "Refs #7\nFixes #7" },
      /closes #7/,
    ],
    [
      "without Refs #7",
      { base: "develop", body: "Refs #70" },
      /no Refs #7 line/,
    ],
  ]) {
    test(`${host}/planning-pr-create refuses an open pull request ${name}`, async () => {
      const fixture = planningFixture(host, {
        pulls: [{ number: 30, head: BRANCH, state: "open", ...fields }],
      });
      const refs = fixture.originRefs();
      const result = await fixture.run("planning-pr-create", [], { env });
      assertUnchanged(fixture, result, refs);
      assert.match(result.stderr, reason);
    });
  }

  test(`${host}/planning-pr-create fails when the push is rejected`, async () => {
    const fixture = planningFixture(host);
    const other = join(fixture.root, ".worktrees", "other");
    fixture.git(["worktree", "add", "--detach", other, `origin/${BRANCH}`]);
    fixture.commit(other, "other.md", "other\n");
    fixture.git(["push", "origin", `HEAD:refs/heads/${BRANCH}`], other);
    const refs = fixture.originRefs();
    const result = await fixture.run("planning-pr-create", [], {
      env: { ...env, PATCHMILL_PR_TITLE: "t" },
    });
    assertUnchanged(fixture, result, refs);
    assert.match(result.stderr, /Cannot push/);
  });

  test(`${host}/planning-pr-create reads the title before the push`, async () => {
    const fixture = planningFixture(host);
    const refs = fixture.originRefs();
    fixture.failNext("issues/7");
    const result = await fixture.run("planning-pr-create", [], { env });
    assertUnchanged(fixture, result, refs);
    assert.match(result.stderr, /boom/);
  });

  test(`${host}/planning-pr-create ignores a stale PATCHMILL_PR`, async () => {
    const fixture = planningFixture(host, {
      pulls: [
        {
          number: 40,
          head: "agent/issue-8-other",
          state: "open",
          base: "develop",
          body: "Refs #7",
        },
      ],
    });
    const result = await fixture.run("planning-pr-create", [], {
      env: { ...env, PATCHMILL_PR: "40", PATCHMILL_PR_TITLE: "t" },
    });
    assert.equal(result.code, 0, result.stderr);
    const created = fixture.state().pulls.at(-1);
    assert.notEqual(created.number, 40);
    assert.equal(created.head, BRANCH);
    assert.match(result.stdout, new RegExp(`^PR=${created.number}\\n`));
  });

  test(`${host}/planning-pr-create refuses stdin with a NUL character`, async () => {
    const fixture = planningFixture(host);
    const refs = fixture.originRefs();
    const result = await fixture.run("planning-pr-create", [], {
      env,
      stdin: "a\0b",
    });
    assertUnchanged(fixture, result, refs);
    assert.match(result.stderr, /NUL/);
  });
}
