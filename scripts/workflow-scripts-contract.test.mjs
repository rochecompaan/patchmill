// The failure contract of every entry script: a missing variable or a failed
// forge read is exit 2 with a reason on stderr, empty stdout, and no change.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  HOSTS,
  SCRIPTS_DIR,
  SCRIPT_NAMES,
  createScriptFixture,
  isWriteCall,
} from "./workflow-scripts-fixture.mjs";

const ISSUE = "agent/issue-7-x";
const SPEC = "agent/issue-7-x--spec";
const LOOKUP = "state=all";

/**
 * A fixture whose origin has a commit that the main checkout has not fetched,
 * and a local branch one commit ahead of origin, so a skipped fetch or a push
 * would show.
 */
function contractFixture(host, { branch = ISSUE, pulls = [] } = {}) {
  const fixture = createScriptFixture({
    host,
    title: "x",
    issueState: "closed",
    pulls,
  });
  if (branch) {
    const path = join(fixture.root, ".worktrees", branch.replaceAll("/", "-"));
    fixture.git(["worktree", "add", "-b", branch, path, "main"]);
    fixture.commit(path, "a.txt", "a\n");
    fixture.git(["push", "origin", branch]);
    fixture.commit(path, "b.txt", "b\n");
  }
  const upstream = join(fixture.root, "..", "upstream");
  fixture.git(
    ["clone", "-q", fixture.origin, upstream],
    join(fixture.root, ".."),
  );
  fixture.commit(upstream, "upstream.txt", "upstream\n");
  fixture.git(["push", "origin", "main"], upstream);
  fixture.clearCalls();
  return fixture;
}

const openDraft = {
  number: 12,
  head: ISSUE,
  state: "open",
  draft: true,
  title: "WIP: Add x",
  body: "Closes #7",
};

/** Arguments, state, and the reads of each script, in the order it reads. */
const CASES = {
  workspace: { branch: null, needsBranch: false, reads: ["issues/7"] },
  "has-label": { args: ["bug"], needsBranch: false, reads: ["issues/7"] },
  "planning-pr-create": {
    branch: SPEC,
    stdin: "Spec.",
    reads: [LOOKUP, "issues/7"],
  },
  "planning-pr-create (open pull request)": {
    script: "planning-pr-create",
    branch: SPEC,
    pulls: [{ number: 30, head: SPEC, state: "open", body: "Refs #7" }],
    reads: [LOOKUP, "pulls/30"],
  },
  "pr-ready": {
    pulls: [openDraft],
    reads: { "github-gh": [LOOKUP], "forgejo-tea": [LOOKUP, "pulls/12"] },
  },
  "pr-check": { pulls: [openDraft], reads: [LOOKUP, "pulls/12"] },
  "pr-merged": { pulls: [openDraft], reads: [LOOKUP] },
  "pr-body-section": {
    args: ["notes"],
    stdin: "x",
    pulls: [openDraft],
    reads: [LOOKUP, "pulls/12"],
  },
  cleanup: {
    pulls: [{ ...openDraft, state: "merged", draft: false }],
    reads: [LOOKUP, "pulls/12", "issues/7"],
  },
};

function snapshot(fixture) {
  return {
    origin: fixture.originRefs(),
    worktrees: fixture.worktrees(),
    branches: fixture.localBranches(),
  };
}

async function assertNoChange(fixture, setup, env, reason) {
  const before = snapshot(fixture);
  const result = await fixture.run(setup.script, setup.args ?? [], {
    env: {
      PATCHMILL_BRANCH:
        setup.branch === null ? undefined : (setup.branch ?? ISSUE),
      ...env,
    },
    stdin: setup.stdin,
  });
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, reason);
  assert.equal(result.stdout, "");
  assert.deepEqual(fixture.writes(), []);
  assert.deepEqual(snapshot(fixture), before);
  return result;
}

for (const host of HOSTS) {
  for (const [name, raw] of Object.entries(CASES)) {
    const setup = { script: name, ...raw };
    const listed = Array.isArray(setup.reads) ? setup.reads : setup.reads[host];
    // Forgejo reads pages until an empty one, so a lookup that finds a pull
    // request is two reads.
    const reads =
      host === "forgejo-tea" && setup.pulls?.length
        ? listed.flatMap((read) =>
            read === LOOKUP ? [LOOKUP, "page=2"] : [read],
          )
        : listed;
    const fixtureFor = () =>
      contractFixture(host, {
        branch: setup.branch === undefined ? ISSUE : setup.branch,
        pulls: setup.pulls,
      });

    test(`${host}/${name} needs PATCHMILL_ISSUE`, async () => {
      const fixture = fixtureFor();
      await assertNoChange(
        fixture,
        setup,
        { PATCHMILL_ISSUE: undefined },
        /PATCHMILL_ISSUE/,
      );
      assert.deepEqual(fixture.calls(), []);
    });

    if (setup.needsBranch !== false) {
      test(`${host}/${name} needs PATCHMILL_BRANCH`, async () => {
        const fixture = fixtureFor();
        await assertNoChange(
          fixture,
          { ...setup, branch: null },
          {},
          /PATCHMILL_BRANCH/,
        );
      });
    }

    test(`${host}/${name} reports a failed first forge call`, async () => {
      const fixture = fixtureFor();
      fixture.failNext(reads[0]);
      await assertNoChange(fixture, setup, {}, /boom/);
      assert.ok(fixture.calls()[0].args.join(" ").includes(reads[0]));
    });

    if (reads.length > 1) {
      test(`${host}/${name} reports a failed last read`, async () => {
        const fixture = fixtureFor();
        fixture.failNext(reads.at(-1));
        await assertNoChange(fixture, setup, {}, /boom/);
        const calls = fixture.calls().map((call) => call.args.join(" "));
        assert.equal(calls.length, reads.length);
        reads.forEach((read, index) =>
          assert.ok(calls[index].includes(read), read),
        );
      });
    }
  }

  for (const [script, pattern, text] of [
    ["has-label", "issues/7", ""],
    ["has-label", "issues/7", "[]"],
    ["pr-merged", LOOKUP, ""],
    ["pr-merged", LOOKUP, "{}"],
    ["pr-check", "pulls/12", ""],
    ["has-label", "issues/7", "{}"],
    ["has-label", "issues/7", '{"labels":[{"name":7}]}'],
    ["pr-merged", LOOKUP, "[{}]"],
    ["pr-body-section", "pulls/12", '{"body":{"a":1}}'],
  ]) {
    test(`${host}/${script} exits 2 for the forge answer ${JSON.stringify(text)} (R1-4, R2-4)`, async () => {
      const fixture = contractFixture(host, { pulls: [openDraft] });
      fixture.replyNext(pattern, text);
      const args = { "has-label": ["bug"], "pr-body-section": ["notes"] };
      const result = await fixture.run(script, args[script] ?? [], {
        env: { PATCHMILL_BRANCH: ISSUE },
        stdin: "x",
      });
      assert.equal(result.code, 2, result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /unexpected answer/);
    });
  }

  test(`${host}/pr-merged exits 2 for a malformed merge field (R4-4)`, async () => {
    const record = {
      number: 12,
      state: "open",
      draft: false,
      title: "Add x",
      base: { ref: "main" },
      head: { ref: ISSUE, repo: { full_name: "acme/widgets" } },
      html_url: "u12",
      ...(host === "github-gh" ? { merged_at: false } : { merged: "yes" }),
    };
    const fixture = contractFixture(host, { pulls: [openDraft] });
    fixture.replyNext(LOOKUP, JSON.stringify([record]));
    const result = await fixture.run("pr-merged", [], {
      env: { PATCHMILL_BRANCH: ISSUE },
    });
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /unexpected answer/);
  });

  test(`${host}/pr-body-section exits 2 for a record without a body (R4-4)`, async () => {
    const fixture = contractFixture(host, { pulls: [openDraft] });
    fixture.replyNext("pulls/12", "{}");
    const result = await fixture.run("pr-body-section", ["notes"], {
      env: { PATCHMILL_BRANCH: ISSUE },
      stdin: "x",
    });
    assert.equal(result.code, 2, result.stderr);
    assert.match(result.stderr, /unexpected answer/);
    assert.ok(!fixture.calls().some(isWriteCall), "no write");
  });

  const goodRecord = {
    number: 12,
    state: "open",
    draft: false,
    title: "Add x",
    base: { ref: "main" },
    head: { ref: ISSUE, repo: { full_name: "acme/widgets" } },
    html_url: "u12",
    ...(host === "github-gh" ? { merged_at: null } : { merged: false }),
  };
  const malformed = {
    "an unknown state": { state: "merging" },
    ...(host === "github-gh"
      ? {
          "an empty merged_at": { merged_at: "" },
          "a merged_at on an open pull request": {
            merged_at: "2026-12-01T00:00:00Z",
          },
          "no merged_at": { merged_at: undefined },
          "a draft that is not a boolean": { draft: "yes" },
        }
      : { "merged on an open pull request": { merged: true } }),
  };
  const malformedHead = {
    "a head without a ref": {
      head: { repo: { full_name: "acme/widgets" } },
    },
    "a head repository without a name": {
      head: { ref: ISSUE, repo: { name: "widgets" } },
    },
  };
  for (const [name, change, id] of [
    ...Object.entries(malformed).map(([n, c]) => [n, c, "R5-4"]),
    ...Object.entries(malformedHead).map(([n, c]) => [n, c, "R6-4"]),
  ]) {
    test(`${host}/pr-merged exits 2 for a record with ${name} (${id})`, async () => {
      const fixture = contractFixture(host, { pulls: [openDraft] });
      fixture.replyNext(LOOKUP, JSON.stringify([{ ...goodRecord, ...change }]));
      const result = await fixture.run("pr-merged", [], {
        env: { PATCHMILL_BRANCH: ISSUE },
      });
      assert.equal(result.code, 2, result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /unexpected answer/);
    });
  }

  if (host === "forgejo-tea")
    test(`${host}/pr-merged exits 2 for two lists in one page (R6-4)`, async () => {
      const fixture = contractFixture(host, { pulls: [openDraft] });
      fixture.replyNext(LOOKUP, "[]\n[]");
      const result = await fixture.run("pr-merged", [], {
        env: { PATCHMILL_BRANCH: ISSUE },
      });
      assert.equal(result.code, 2, result.stderr);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /unexpected answer/);
    });

  test(`${host}/pr-body-section exits 2 for two records in one answer (R5-4)`, async () => {
    const fixture = contractFixture(host, { pulls: [openDraft] });
    fixture.replyNext("pulls/12", '{"body":"Closes "}\n{"body":"#7"}');
    const result = await fixture.run("pr-body-section", ["notes"], {
      env: { PATCHMILL_BRANCH: ISSUE },
      stdin: "x",
    });
    assert.equal(result.code, 2, result.stderr);
    assert.match(result.stderr, /unexpected answer/);
    assert.ok(!fixture.calls().some(isWriteCall), "no write");
  });

  test(`${host} entry scripts are executable and name their host directory`, () => {
    for (const name of SCRIPT_NAMES) {
      const path = join(SCRIPTS_DIR, host, name);
      accessSync(path, constants.X_OK);
      const text = readFileSync(path, "utf8");
      assert.match(text, /^#!\/usr\/bin\/env bash\n/);
      assert.match(text, new RegExp(`\\nload_context ${host}\\n`));
    }
  });
}

for (const host of HOSTS) {
  test(`${host}/pr-merged exits 2 when a temporary file cannot be made (R5-7)`, async () => {
    const fixture = contractFixture(host, { pulls: [openDraft] });
    const bin = join(fixture.root, "..", "mktemp-bin");
    mkdirSync(bin);
    const real = execFileSync("sh", ["-c", "command -v mktemp"], {
      encoding: "utf8",
    }).trim();
    writeFileSync(
      join(bin, "mktemp"),
      `#!/bin/sh\n[ "$1" = -d ] && exec ${real} "$@"\nexit 1\n`,
      { mode: 0o755 },
    );
    const result = await fixture.run("pr-merged", [], {
      env: {
        PATCHMILL_BRANCH: ISSUE,
        PATH: `${bin}:${fixture.env.PATH}`,
      },
    });
    assert.equal(result.code, 2, result.stderr);
    assert.equal(result.stdout, "");
  });
}
