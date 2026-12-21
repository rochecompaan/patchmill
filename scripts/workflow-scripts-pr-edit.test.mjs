import assert from "node:assert/strict";
import { test } from "node:test";
import { upsertRunCostSection } from "../src/kernel/pr-cost.ts";
import { HOSTS, createScriptFixture } from "./workflow-scripts-fixture.mjs";

const BRANCH = "agent/issue-7-ship-it";
const withBranch = (stdin) => ({ env: { PATCHMILL_BRANCH: BRANCH }, stdin });
const START = "<!-- patchmill-run-cost:start -->";
const END = "<!-- patchmill-run-cost:end -->";

function pull(fields) {
  return { number: 12, head: BRANCH, state: "open", title: "Add x", ...fields };
}

function bodyOf(fixture) {
  return fixture.state().pulls.find((entry) => entry.number === 12).body;
}

function costReport() {
  const usage = {
    inputTokens: 1200,
    outputTokens: 300,
    costUsd: 0.5,
  };
  return {
    rows: [{ phase: "planning", model: "anthropic/model|x", usage }],
    total: usage,
  };
}

for (const host of HOSTS) {
  test(`${host}/pr-ready marks a draft ready`, async () => {
    const titles =
      host === "github-gh"
        ? ["Add x"]
        : [
            "WIP: Add x",
            "[WIP] Add x",
            "Draft - Add x",
            "wip:Add x",
            "[draft]  Add x",
          ];
    for (const title of titles) {
      const fixture = createScriptFixture({
        host,
        pulls: [pull({ title, draft: host === "github-gh" })],
      });
      const result = await fixture.run("pr-ready", [], withBranch());
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stdout, "");
      const stored = fixture.state().pulls[0];
      assert.equal(stored.title, "Add x", title);
      assert.equal(stored.draft, false);
      assert.equal(fixture.writes().length, 1);
      if (host === "github-gh")
        assert.deepEqual(fixture.writes()[0].args, [
          "pr",
          "ready",
          "12",
          "--repo",
          "acme/widgets",
        ]);
      fixture.clearCalls();
      const again = await fixture.run("pr-ready", [], withBranch());
      assert.equal(again.code, 0, again.stderr);
      assert.deepEqual(fixture.writes(), []);
    }
  });

  test(`${host}/pr-ready leaves a ready pull request alone`, async () => {
    const fixture = createScriptFixture({ host, pulls: [pull({})] });
    const result = await fixture.run("pr-ready", [], withBranch());
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(fixture.writes(), []);
  });

  test(`${host}/pr-ready fails for a closed pull request`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ state: "closed", draft: true, title: "WIP: Add x" })],
    });
    const result = await fixture.run("pr-ready", [], withBranch());
    assert.equal(result.code, 2);
    assert.match(result.stderr, /closed, not open/);
    assert.deepEqual(fixture.writes(), []);
  });

  test(`${host}/pr-body-section appends a section`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ body: "Intro" })],
    });
    const result = await fixture.run(
      "pr-body-section",
      ["patchmill-run-cost"],
      withBranch("Cost\n"),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(bodyOf(fixture), `Intro\n\n${START}\n\nCost\n\n${END}`);
  });

  test(`${host}/pr-body-section replaces a section and keeps the text after it`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ body: `Intro\n\n${START}\n\nOld\n\n${END}\n\nOutro` })],
    });
    const result = await fixture.run(
      "pr-body-section",
      ["patchmill-run-cost"],
      withBranch("New"),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      bodyOf(fixture),
      `Intro\n\n${START}\n\nNew\n\n${END}\n\nOutro`,
    );
  });

  test(`${host}/pr-body-section matches upsertRunCostSection`, async () => {
    const report = costReport();
    const section = upsertRunCostSection("", report);
    const stdin = section.slice(`${START}\n\n`.length, -`\n\n${END}`.length);
    for (const body of [
      "",
      "a\n",
      "a\n\n",
      "a",
      `x\n${START}\n\nold\n\n${END}\ny`,
    ]) {
      const fixture = createScriptFixture({ host, pulls: [pull({ body })] });
      const result = await fixture.run(
        "pr-body-section",
        ["patchmill-run-cost"],
        withBranch(stdin),
      );
      assert.equal(result.code, 0, result.stderr);
      assert.equal(bodyOf(fixture), upsertRunCostSection(body, report));
    }
  });

  test(`${host}/pr-body-section keeps quotes, $, new lines, and Unicode`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ body: 'é "q"\n' })],
    });
    const text = '"q" $HOME é `x` \\n\n\nline';
    const result = await fixture.run(
      "pr-body-section",
      ["notes"],
      withBranch(text),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      bodyOf(fixture),
      `é "q"\n\n<!-- notes:start -->\n\n${text}\n\n<!-- notes:end -->`,
    );
  });

  test(`${host}/pr-body-section does not write an equal body`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [pull({ body: "Intro" })],
    });
    const first = await fixture.run(
      "pr-body-section",
      ["notes"],
      withBranch("A"),
    );
    assert.equal(first.code, 0, first.stderr);
    fixture.clearCalls();
    const second = await fixture.run(
      "pr-body-section",
      ["notes"],
      withBranch("A\n"),
    );
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(fixture.writes(), []);
  });

  test(`${host}/pr-body-section rejects malformed markers and a bad marker name`, async () => {
    for (const body of [
      `<!-- notes:start -->\n<!-- notes:start -->\n<!-- notes:end -->`,
      `<!-- notes:end -->\n<!-- notes:start -->`,
      `<!-- notes:start -->`,
    ]) {
      const fixture = createScriptFixture({ host, pulls: [pull({ body })] });
      const result = await fixture.run(
        "pr-body-section",
        ["notes"],
        withBranch("x"),
      );
      assert.equal(result.code, 2, body);
      assert.match(result.stderr, /Malformed notes markers/);
      assert.deepEqual(fixture.writes(), []);
    }
    const fixture = createScriptFixture({ host, pulls: [pull({ body: "" })] });
    const result = await fixture.run(
      "pr-body-section",
      ["Bad Marker"],
      withBranch("x"),
    );
    assert.equal(result.code, 2);
    assert.deepEqual(fixture.calls(), []);
  });

  test(`${host}/pr-body-section refuses a NUL character`, async () => {
    const fromStdin = createScriptFixture({
      host,
      pulls: [pull({ body: "" })],
    });
    const first = await fromStdin.run(
      "pr-body-section",
      ["notes"],
      withBranch("a\0b"),
    );
    assert.equal(first.code, 2);
    assert.match(first.stderr, /NUL/);
    assert.deepEqual(fromStdin.writes(), []);
    const fromBody = createScriptFixture({
      host,
      pulls: [pull({ body: "a\u0000b" })],
    });
    const second = await fromBody.run(
      "pr-body-section",
      ["notes"],
      withBranch("x"),
    );
    assert.equal(second.code, 2);
    assert.match(second.stderr, /NUL/);
    assert.deepEqual(fromBody.writes(), []);
  });

  test(`${host}/pr-body-section stops on a failed local read`, async () => {
    const body = createScriptFixture({
      host,
      catWrapper: true,
      pulls: [pull({ body: "FAIL-LOCAL-READ" })],
    });
    const first = await body.run("pr-body-section", ["notes"], withBranch("x"));
    assert.equal(first.code, 2);
    assert.match(first.stderr, /read failed/);
    assert.deepEqual(body.writes(), []);
    const stdin = createScriptFixture({
      host,
      catWrapper: true,
      pulls: [pull({ body: "" })],
    });
    const second = await stdin.run(
      "pr-body-section",
      ["notes"],
      withBranch("FAIL-LOCAL-READ"),
    );
    assert.equal(second.code, 2);
    assert.deepEqual(stdin.writes(), []);
  });

  test(`${host}/pr-body-section refuses stdin with a marker`, async () => {
    const fixture = createScriptFixture({ host, pulls: [pull({ body: "" })] });
    const result = await fixture.run(
      "pr-body-section",
      ["patchmill-run-cost"],
      withBranch(`x\n${END}\n`),
    );
    assert.equal(result.code, 2);
    assert.deepEqual(fixture.writes(), []);
  });

  test(`${host}/pr-body-section keeps trailing new lines of the body`, async () => {
    const fixture = createScriptFixture({
      host,
      pulls: [
        pull({
          body: `<!-- notes:start -->\n\nold\n\n<!-- notes:end -->\n\ntail\n\n`,
        }),
      ],
    });
    const first = await fixture.run(
      "pr-body-section",
      ["notes"],
      withBranch("new"),
    );
    assert.equal(first.code, 0, first.stderr);
    assert.equal(
      bodyOf(fixture),
      `<!-- notes:start -->\n\nnew\n\n<!-- notes:end -->\n\ntail\n\n`,
    );
    fixture.clearCalls();
    const second = await fixture.run(
      "pr-body-section",
      ["notes"],
      withBranch("new"),
    );
    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(fixture.writes(), []);
  });

  test(`${host}/pr-body-section fails without a pull request`, async () => {
    const fixture = createScriptFixture({ host });
    const result = await fixture.run(
      "pr-body-section",
      ["notes"],
      withBranch("x"),
    );
    assert.equal(result.code, 2);
    assert.match(result.stderr, /No pull request exists/);
  });
}

test("forgejo-tea/pr-ready fails for a draft flag without a prefix", async () => {
  const fixture = createScriptFixture({
    host: "forgejo-tea",
    pulls: [pull({ draft: true, title: "Add x" })],
  });
  const result = await fixture.run("pr-ready", [], withBranch());
  assert.equal(result.code, 2);
  assert.match(result.stderr, /no known work-in-progress prefix/);
  assert.deepEqual(fixture.writes(), []);
});

test("forgejo-tea/pr-ready refuses a title with a NUL character", async () => {
  const fixture = createScriptFixture({
    host: "forgejo-tea",
    pulls: [pull({ title: "WIP: a\u0000b" })],
  });
  const result = await fixture.run("pr-ready", [], withBranch());
  assert.equal(result.code, 2);
  assert.match(result.stderr, /NUL/);
  assert.deepEqual(fixture.writes(), []);
});

test("forgejo-tea/pr-ready keeps Unicode and quotes in the title", async () => {
  const fixture = createScriptFixture({
    host: "forgejo-tea",
    pulls: [pull({ title: 'WIP:\u00a0Add "é" $x' })],
  });
  const result = await fixture.run("pr-ready", [], withBranch());
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fixture.state().pulls[0].title, 'Add "é" $x');
});

test("forgejo-tea/pr-ready removes stacked prefixes in one write (R1-6)", async () => {
  const fixture = createScriptFixture({
    host: "forgejo-tea",
    pulls: [pull({ title: "WIP: Draft: [wip] Add x" })],
  });
  const first = await fixture.run("pr-ready", [], withBranch());
  assert.equal(first.code, 0, first.stderr);
  assert.equal(fixture.state().pulls[0].title, "Add x");
  assert.equal(fixture.writes().length, 1);
  fixture.clearCalls();
  const second = await fixture.run("pr-ready", [], withBranch());
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(fixture.writes(), []);
});

test("forgejo-tea/pr-ready refuses a title that is only a prefix (R2-8)", async () => {
  const fixture = createScriptFixture({
    host: "forgejo-tea",
    pulls: [pull({ title: "WIP: " })],
  });
  const result = await fixture.run("pr-ready", [], withBranch());
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /empty/);
  assert.deepEqual(fixture.writes(), []);
});
