import assert from "node:assert/strict";
import { test } from "node:test";
import { closesIssue } from "../src/kernel/verify.ts";
import {
  CLOSING_REFERENCE_CASES,
  HOSTS,
  createScriptFixture,
} from "./workflow-scripts-fixture.mjs";

const BRANCH = "agent/issue-7-ship-it";
const withBranch = { env: { PATCHMILL_BRANCH: BRANCH } };

function pull(fields) {
  return {
    head: BRANCH,
    title: "feat(x): ship it",
    body: "Closes #7",
    ...fields,
  };
}

for (const host of HOSTS) {
  test(`${host}/pr-merged reports merged, open, and closed`, async () => {
    for (const [state, code] of [
      ["merged", 0],
      ["open", 1],
      ["closed", 3],
    ]) {
      const fixture = createScriptFixture({
        host,
        pulls: [pull({ number: 12, state })],
      });
      const result = await fixture.run("pr-merged", [], withBranch);
      assert.equal(result.code, code, result.stderr);
      assert.equal(result.stdout, `PR_STATE=${state}\n`);
    }
  });

  test(`${host}/pr-merged waits when no pull request exists`, async () => {
    const fixture = createScriptFixture({ host });
    const result = await fixture.run("pr-merged", [], withBranch);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /No pull request exists/);
  });

  test(`${host}/pr-merged fails for a merge into another base`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ number: 12, state: "merged", base: "dev" })],
    });
    const result = await fixture.run("pr-merged", [], withBranch);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /merged into dev, not main/);
    assert.equal(result.stdout, "");
  });

  test(`${host}/lookup prefers open over merged and the base in a state`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [
        pull({ number: 10, state: "merged" }),
        pull({ number: 11, state: "open", base: "dev" }),
        pull({ number: 12, state: "open" }),
        pull({ number: 13, state: "closed" }),
      ],
    });
    const result = await fixture.run("pr-check", [], withBranch);
    assert.equal(result.code, 0, result.stderr);
    fixture.update((state) => {
      state.pulls = state.pulls.filter((entry) => entry.number !== 12);
    });
    const second = await fixture.run("pr-check", [], withBranch);
    assert.equal(second.code, 1);
    assert.match(second.stderr, /targets dev, not main/);
  });

  test(`${host}/lookup ignores a fork head`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ number: 12, state: "merged", headRepo: "fork/widgets" })],
    });
    const result = await fixture.run("pr-merged", [], withBranch);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
  });

  test(`${host}/lookup matches the head repository in any letter case`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ number: 12, state: "merged", headRepo: "ACME/Widgets" })],
    });
    const result = await fixture.run("pr-merged", [], withBranch);
    assert.equal(result.code, 0, result.stderr);
  });

  test(`${host}/PATCHMILL_PR wins over the branch`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [
        pull({ number: 12, state: "open" }),
        pull({ number: 13, state: "merged" }),
      ],
    });
    const result = await fixture.run("pr-merged", [], {
      env: { PATCHMILL_BRANCH: BRANCH, PATCHMILL_PR: "13" },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "PR_STATE=merged\n");
  });

  test(`${host}/PATCHMILL_PR with another head branch or a fork head is exit 2`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [
        pull({ number: 12, state: "open", head: "agent/issue-8-other" }),
        pull({ number: 13, state: "open", headRepo: "fork/widgets" }),
      ],
    });
    for (const number of ["12", "13"]) {
      const result = await fixture.run("pr-check", [], {
        env: { PATCHMILL_BRANCH: BRANCH, PATCHMILL_PR: number },
      });
      assert.equal(result.code, 2, number);
      assert.match(result.stderr, /not acme\/widgets:agent\/issue-7-ship-it/);
    }
  });

  test(`${host}/pr-check passes an open ready pull request that closes the issue`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ number: 12, state: "open" })],
    });
    const result = await fixture.run("pr-check", [], withBranch);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "");
  });

  test(`${host}/pr-check prints each gap`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [
        pull({
          number: 12,
          state: "closed",
          draft: true,
          base: "dev",
          body: "Refs #7",
        }),
      ],
    });
    const closed = await fixture.run("pr-check", [], withBranch);
    assert.equal(closed.code, 1);
    assert.equal(
      closed.stderr,
      [
        "The pull request is closed, not open.",
        "The pull request is a draft.",
        "The pull request body does not close #7.",
        "",
      ].join("\n"),
    );
    fixture.update((state) => (state.pulls[0].state = "open"));
    const open = await fixture.run("pr-check", [], withBranch);
    assert.equal(open.code, 1);
    assert.equal(
      open.stderr,
      [
        "The pull request is a draft.",
        "The pull request targets dev, not main.",
        "The pull request body does not close #7.",
        "",
      ].join("\n"),
    );
  });

  test(`${host}/pr-check reports a missing pull request`, async () => {
    const fixture = createScriptFixture({ host });
    const result = await fixture.run("pr-check", [], withBranch);
    assert.equal(result.code, 1);
    assert.equal(result.stderr, "No pull request exists for the branch.\n");
  });

  test(`${host}/pr-check closing references match closesIssue`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ number: 12, state: "open" })],
    });
    for (const body of CLOSING_REFERENCE_CASES) {
      fixture.update((state) => (state.pulls[0].body = body));
      const result = await fixture.run("pr-check", [], withBranch);
      const expected = closesIssue(body, 7, { owner: "acme", repo: "widgets" });
      assert.equal(result.code, expected ? 0 : 1, JSON.stringify(body));
    }
  });

  test(`${host}/pr-check exits 2 when the forge fails`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ number: 12, state: "open" })],
    });
    fixture.failNext("pulls");
    const result = await fixture.run("pr-check", [], withBranch);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /boom/);
    assert.equal(result.stdout, "");
  });
}

for (const host of HOSTS) {
  test(`${host}/lookup keeps +, & and # in the branch name (R1-5)`, async () => {
    const branch = "feature/a+b&c#d";
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ number: 12, state: "merged", head: branch })],
    });
    const result = await fixture.run("pr-merged", [], {
      env: { PATCHMILL_BRANCH: branch },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "PR_STATE=merged\n");
  });
}

test("forgejo-tea/lookup finds a deleted head through head.label", async () => {
  const fixture = createScriptFixture({
    host: "forgejo-tea",
    pulls: [pull({ number: 12, state: "merged", headDeleted: true })],
  });
  const result = await fixture.run("pr-merged", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "PR_STATE=merged\n");
});

test("forgejo-tea/pr-check treats a WIP title as a draft", async () => {
  for (const title of ["WIP: Add x", "[wip] Add x", "Draft - Add x", "wip:x"]) {
    const fixture = createScriptFixture({
      host: "forgejo-tea",
      pulls: [pull({ number: 12, state: "open", title })],
    });
    const result = await fixture.run("pr-check", [], withBranch);
    assert.equal(result.code, 1, title);
    assert.equal(result.stderr, "The pull request is a draft.\n");
  }
});

test("forgejo-tea/pr-check reads every page of pull requests", async () => {
  const others = Array.from({ length: 55 }, (_, index) =>
    pull({ number: 200 + index, state: "closed", head: `other-${index}` }),
  );
  const fixture = createScriptFixture({
    host: "forgejo-tea",
    pulls: [...others, pull({ number: 12, state: "open" })],
  });
  const result = await fixture.run("pr-check", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    fixture
      .calls()
      .some((call) => call.args.some((arg) => arg.includes("page=2"))),
  );
});

test("forgejo-tea/lookup reads past a short page (R2-5)", async () => {
  const pulls = [];
  for (let number = 1; number <= 5; number++)
    pulls.push(pull({ number, state: "closed", head: `other-${number}` }));
  pulls.push(pull({ number: 12, state: "merged" }));
  const fixture = createScriptFixture({ host: "forgejo-tea", pulls });
  fixture.update((state) => (state.pageSize = 2));
  const result = await fixture.run("pr-merged", [], withBranch);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "PR_STATE=merged\n");
});
