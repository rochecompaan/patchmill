import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  setupRun,
  spec,
  plan,
  done,
  branch,
  implement,
  merge,
} from "../../test-support/run-once-fixture.ts";
import { parseConfig } from "../config/config.ts";
import { collectFacts } from "./facts.ts";
import { acquireLock } from "./lock.ts";

const specBranch = "agent/issue-9-add-login--spec";
const planBranch = "agent/issue-9-add-login--plan";
const legacySpecBranch = "agent/issue-9--spec";
const planning = (files: Record<string, string>, pr = true) => ({
  writeFiles: files,
  commit: "Planning",
  push: true,
  ...(pr ? { pullRequest: { draft: false, body: "Refs #9" } } : {}),
  result: done,
});
type Scenario = Awaited<ReturnType<typeof setupRun>>;
function gates(c: Scenario, specRequired: boolean, planRequired: boolean) {
  Object.assign(c.config.workflow, {
    specApproval: { required: specRequired },
    planApproval: { required: planRequired },
  });
}
/** Adds and removes labels of issue 9, as a maintainer does. */
function relabel(c: Scenario, add: string[], remove: string[] = []) {
  return c.mutate((s) => {
    const issue = s.issues[0]!;
    issue.labels = [
      ...issue.labels.filter((label) => !remove.includes(label)),
      ...add,
    ];
  });
}
const heads = (c: Scenario) =>
  c.host.state().pullRequests.map((p) => p.headBranch);
async function factsOf(c: Scenario) {
  const result = await collectFacts(
    { ...c.deps, config: c.config },
    await c.host.viewIssue(9),
  );
  assert.equal(result.kind, "facts");
  if (result.kind !== "facts") throw new Error("Expected facts");
  return result.facts;
}
/** Issue 9 still waits at its first planning pull request. */
async function assertStillWaiting(c: Scenario) {
  assert.equal((await c.run({ issue: 9 })).status, "stopped");
  assert.ok(c.host.state().issues[0]!.labels.includes("in-progress"));
  assert.equal(await count(c), 1);
  assert.equal(c.host.state().pullRequests.length, 1);
}
async function count(c: Scenario) {
  return Number(
    await fs.readFile(`${c.script}.counter`, "utf8").catch(() => "0"),
  );
}

for (const row of [
  {
    name: "neither gate",
    spec: false,
    plan: false,
    heads: [],
    steps: [planning({ [spec]: "spec", [plan]: "plan" }, false), implement],
  },
  {
    name: "spec gate only",
    spec: true,
    plan: false,
    heads: [specBranch],
    steps: [
      planning({ [spec]: "spec" }),
      planning({ [plan]: "plan" }, false),
      implement,
    ],
  },
  {
    name: "plan gate only",
    spec: false,
    plan: true,
    heads: [planBranch],
    steps: [planning({ [spec]: "spec", [plan]: "plan" }), implement],
  },
  {
    name: "both gates",
    spec: true,
    plan: true,
    heads: [specBranch, planBranch],
    steps: [
      planning({ [spec]: "spec" }),
      planning({ [plan]: "plan" }),
      implement,
    ],
  },
]) {
  test(`${row.name}: only merged planning PRs advance; ungated artifacts reach implementation`, async (t) => {
    const c = await setupRun(t, row.steps);
    gates(c, row.spec, row.plan);
    for (const [index, head] of row.heads.entries()) {
      const first = await c.run();
      assert.equal(first.status, "stopped");
      assert.deepEqual(c.host.state().issues[0]!.labels, ["in-progress"]);
      const pull = c.host.state().pullRequests.at(-1)!;
      assert.equal(pull.headBranch, head);
      assert.equal(
        pull.body.split("<!-- patchmill-run-cost:start -->")[0]!.trimEnd(),
        "Refs #9",
      );
      assert.doesNotMatch(pull.body, /\b(?:closes|fixes|resolves) #9/i);
      const calls = await count(c);
      // Automatic selection skips the waiting issue; name it to see its gate.
      const waiting = await c.run({ issue: 9 });
      assert.equal(waiting.status, "stopped");
      assert.equal(
        await count(c),
        calls,
        "an open planning PR must not launch Pi",
      );
      assert.equal(
        c.host.state().pullRequests.length,
        index + 1,
        "retry must not duplicate PRs",
      );
      assert.match(c.host.state().issues[0]!.comments.at(-1)!.body, /merge/i);
      await merge(c, head);
      // Hosting services commonly delete merged heads; merge evidence must survive it.
      await c.git(["push", "origin", "--delete", head]);
    }
    assert.equal((await c.run()).status, "completed");
    assert.deepEqual(c.host.state().issues[0]!.labels, ["agent-done"]);
    assert.deepEqual(
      c.host.state().pullRequests.map((p) => p.headBranch),
      [...row.heads, branch],
    );
    assert.equal(await c.git(["show", `origin/${branch}:${spec}`]), "spec");
    assert.equal(await c.git(["show", `origin/${branch}:${plan}`]), "plan");
    assert.equal(await c.git(["show", `origin/${branch}:login.ts`]), "code");
    assert.equal(await count(c), row.steps.length);
  });
}

for (const head of [planBranch, branch]) {
  test(`${head}: a stale later branch cannot replace a merged spec with older content`, async (t) => {
    const c = await setupRun(t, [
      planning({ [spec]: "approved spec" }),
      implement,
    ]);
    gates(c, true, head === planBranch);
    await c.run();
    // Create a stale later workspace while the first gate is still waiting.
    await c.seed({ [spec]: "old spec", [plan]: "old plan" }, head);
    await c.git(["reset", "--hard", "origin/main"], join(c.dir, "seed"));
    await merge(c, specBranch);
    await c.run();
    assert.equal(await count(c), 1, "a stale artifact must stop before Pi");
    assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
    assert.match(
      c.host.state().issues[0]!.comments.at(-1)!.body,
      /merged.*artifact.*base/i,
    );
  });
}

test("omitted gates continue planning and implementation without a planning PR", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec", [plan]: "plan" }, false),
    implement,
  ]);
  c.config.workflow = parseConfig({}).workflow;
  assert.equal((await c.run()).status, "completed");
  assert.equal(c.host.state().pullRequests.length, 1);
  assert.equal(await count(c), 2);
});

test("legacy workflow settings parse, default off, and reject mistyped plan gates", () => {
  assert.deepEqual(parseConfig({}).workflow, {
    stateTracking: "labels",
    specApproval: { required: false },
    planApproval: { required: false },
  });
  assert.deepEqual(
    parseConfig({
      workflow: {
        specApproval: { required: true },
        planApproval: { required: true },
      },
    }).workflow,
    {
      stateTracking: "labels",
      specApproval: { required: true },
      planApproval: { required: true },
    },
  );
  assert.throws(
    () => parseConfig({ workflow: { planApproval: { required: "yes" } } }),
    /workflow.planApproval.required/,
  );
  const migrated = parseConfig({
    labels: {
      specReview: "old-review",
      specApproved: "old-approved",
      planReview: "old-plan",
      planApproved: "old-plan-approved",
    },
  });
  assert.equal(Object.hasOwn(migrated.labels, "specReview"), false);
  assert.equal(Object.hasOwn(migrated.labels, "specApproved"), false);
});

for (const head of [specBranch, planBranch]) {
  test(`${head}: closed unmerged planning PR needs input, never implementation`, async (t) => {
    const c = await setupRun(t);
    gates(c, head === specBranch, true);
    await c.seed({ [spec]: "spec", [plan]: "plan" }, head);
    await c.mutate((s) => {
      s.pullRequests.push({
        number: 1,
        url: "https://example.invalid/1",
        state: "closed",
        draft: false,
        body: "Refs #9",
        headRepository: "fixture/repo",
        headBranch: head,
        baseBranch: "main",
      });
    });
    const r = await c.run();
    assert.equal(r.status, "stopped");
    assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
    assert.match(
      c.host.state().issues[0]!.comments.at(-1)!.body,
      /closed.*not merged/i,
    );
    assert.equal(await count(c), 0);
  });

  test(`${head}: host merge without base artifacts does not bypass planning`, async (t) => {
    const c = await setupRun(t);
    gates(c, head === specBranch, head === planBranch);
    await c.seed({ [spec]: "spec", [plan]: "plan" }, head);
    await c.mutate((s) => {
      s.pullRequests.push({
        number: 1,
        url: "https://example.invalid/1",
        state: "merged",
        draft: false,
        body: "Refs #9",
        headRepository: "fixture/repo",
        headBranch: head,
        baseBranch: "main",
      });
    });
    const r = await c.run();
    assert.equal(r.status, "stopped");
    assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
    assert.match(
      c.host.state().issues[0]!.comments.at(-1)!.body,
      /merged.*artifact.*base/i,
    );
    assert.equal(await count(c), 0);
  });

  test(`${head}: a planning PR merged into another branch does not pass its gate`, async (t) => {
    const c = await setupRun(t);
    gates(c, head === specBranch, head === planBranch);
    await c.seed({ [spec]: "spec", [plan]: "plan" }, head);
    await c.mutate((s) => {
      s.pullRequests.push({
        number: 1,
        url: "https://example.invalid/1",
        state: "open",
        draft: false,
        body: "Refs #9",
        headRepository: "fixture/repo",
        headBranch: head,
        baseBranch: "release",
      });
    });
    await merge(c, head);
    assert.equal((await c.run()).status, "stopped");
    assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
    assert.match(
      c.host.state().issues[0]!.comments.at(-1)!.body,
      /merged into release, not main/,
    );
    assert.equal(await count(c), 0);
  });
}

for (const head of [specBranch, planBranch]) {
  test(`${head}: an existing issue-closing planning PR needs correction, not a merge prompt`, async (t) => {
    const c = await setupRun(t);
    gates(c, head === specBranch, head === planBranch);
    await c.seed({ [spec]: "spec", [plan]: "plan" }, head);
    await c.mutate((s) => {
      s.pullRequests.push({
        number: 1,
        url: "https://example.invalid/1",
        state: "open",
        draft: false,
        body: "Closes #9",
        headRepository: "fixture/repo",
        headBranch: head,
        baseBranch: "main",
      });
    });
    await c.run();
    assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
    assert.match(c.host.state().issues[0]!.comments.at(-1)!.body, /Refs #9/);
    assert.equal(await count(c), 0);
  });
}

test("a title edit after a merged spec keeps the gate and the spec slug", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }),
    planning({ [plan]: "plan" }),
  ]);
  gates(c, true, true);
  assert.equal((await c.run()).status, "stopped");
  assert.equal(c.host.state().pullRequests.at(-1)!.headBranch, specBranch);
  await merge(c, specBranch);
  await c.git(["push", "origin", "--delete", specBranch]);
  await c.mutate((s) => {
    s.issues[0]!.title = "Sign in with passkeys";
  });
  assert.equal((await c.run()).status, "stopped");
  const heads = c.host.state().pullRequests.map((p) => p.headBranch);
  assert.deepEqual(heads, [specBranch, planBranch]);
  assert.equal(await count(c), 2);
});

test("an in-flight legacy spec branch stays at its gate and passes after merge", async (t) => {
  const c = await setupRun(t, [planning({ [plan]: "plan" })]);
  gates(c, true, true);
  await c.seed({ [spec]: "spec" }, legacySpecBranch);
  await c.mutate((s) => {
    s.pullRequests.push({
      number: 1,
      url: "https://example.invalid/1",
      state: "open",
      draft: false,
      body: "Refs #9",
      headRepository: "fixture/repo",
      headBranch: legacySpecBranch,
      baseBranch: "main",
    });
  });
  assert.equal((await c.run({ issue: 9 })).status, "stopped");
  assert.equal(await count(c), 0);
  assert.equal(await c.git(["ls-remote", "--heads", "origin", specBranch]), "");
  await merge(c, legacySpecBranch);
  assert.equal((await c.run()).status, "stopped");
  assert.equal(await count(c), 1);
  assert.equal(c.host.state().pullRequests.at(-1)!.headBranch, planBranch);
  await c.git(["push", "origin", "--delete", legacySpecBranch]);
  assert.equal((await c.run({ issue: 9 })).status, "stopped");
  assert.equal(await count(c), 1);
  assert.deepEqual(
    c.host.state().pullRequests.map((p) => p.headBranch),
    [legacySpecBranch, planBranch],
  );
});

test("two spec branches for one issue stop as ambiguous", async (t) => {
  const c = await setupRun(t);
  gates(c, true, false);
  await c.seed({ [spec]: "legacy" }, legacySpecBranch);
  await c.seed({ [spec]: "slugged" }, specBranch);
  const r = await c.run();
  assert.equal(r.status, "stopped");
  assert.equal(await count(c), 0);
  assert.match(
    r.status === "stopped" ? r.summary : "",
    new RegExp(
      `${legacySpecBranch}.*${specBranch}|${specBranch}.*${legacySpecBranch}`,
    ),
  );
});

test("a new commit on an open spec branch keeps its PR at the gate", async (t) => {
  const c = await setupRun(t, [planning({ [spec]: "spec" })]);
  gates(c, true, false);
  await c.run();
  const [pull] = c.host.state().pullRequests;
  const cwd = join(c.dir, "seed");
  await c.git(["fetch", "origin", specBranch], cwd);
  await c.git(["checkout", "--detach", "FETCH_HEAD"], cwd);
  await c.seed({ [spec]: "revised spec" }, specBranch);
  assert.equal((await c.run({ issue: 9 })).status, "stopped");
  assert.deepEqual(c.host.state().pullRequests, [pull]);
  assert.match(c.host.state().issues[0]!.comments.at(-1)!.body, /merge/i);
  assert.equal(await count(c), 1);
});

test("approval labels and agent-ready cannot bypass an open spec PR", async (t) => {
  const c = await setupRun(t, [planning({ [spec]: "spec" })]);
  gates(c, true, true);
  await c.run();
  await c.mutate((s) => {
    s.issues[0]!.labels.push("spec-approved", "plan-approved", "agent-ready");
  });
  await c.run({ issue: 9 });
  assert.equal(await count(c), 1);
  assert.ok(c.host.state().issues[0]!.labels.includes("in-progress"));
  assert.ok(!c.host.state().issues[0]!.labels.includes("agent-done"));
});

test("plan-only never runs implementation when the artifacts already exist", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  const r = await c.run({ planOnly: true });
  assert.equal(r.status, "stopped");
  assert.equal(await count(c), 0);
  assert.equal(c.host.state().pullRequests.length, 0);
});

test("a merged non-closing legacy planning PR is not implementation completion", async (t) => {
  const c = await setupRun(t);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  await c.mutate((s) => {
    s.pullRequests.push({
      number: 1,
      url: "https://example.invalid/1",
      state: "merged",
      draft: false,
      body: "Refs #9",
      headRepository: "fixture/repo",
      headBranch: branch,
      baseBranch: "main",
    });
  });
  assert.equal((await c.run()).status, "stopped");
  assert.deepEqual(c.host.state().issues[0]!.labels, ["needs-info"]);
  assert.match(
    c.host.state().issues[0]!.comments.at(-1)!.body,
    /merged.*does not close/i,
  );
  assert.equal(await count(c), 0);
});

test("resumed in-progress issue still respects the active issue lock", async (t) => {
  const c = await setupRun(t);
  await c.mutate((s) => {
    s.issues[0]!.labels = ["in-progress"];
  });
  const lock = await acquireLock(c.lockPath);
  try {
    const r = await c.run({ issue: 9 });
    assert.equal(r.status, "refused");
    if (r.status === "refused") assert.match(r.reason, /active/);
    assert.equal(await count(c), 0);
    assert.equal(c.host.state().issues[0]!.comments.length, 0);
  } finally {
    await lock.release();
  }
});

for (const row of [
  {
    choice: "spec only",
    spec: true,
    plan: false,
    heads: [specBranch],
    steps: [
      planning({ [spec]: "spec" }),
      planning({ [plan]: "plan" }, false),
      implement,
    ],
  },
  {
    choice: "plan only",
    spec: false,
    plan: true,
    heads: [planBranch],
    steps: [planning({ [spec]: "spec", [plan]: "plan" }), implement],
  },
  {
    choice: "both",
    spec: true,
    plan: true,
    heads: [specBranch, planBranch],
    steps: [
      planning({ [spec]: "spec" }),
      planning({ [plan]: "plan" }),
      implement,
    ],
  },
  {
    choice: "neither",
    spec: false,
    plan: false,
    heads: [],
    steps: [planning({ [spec]: "spec", [plan]: "plan" }, false), implement],
  },
]) {
  test(`labels choose ${row.choice} against the opposite configuration`, async (t) => {
    const c = await setupRun(t, row.steps);
    gates(c, !row.spec, !row.plan);
    await relabel(c, [
      `${row.spec ? "require" : "skip"}-spec-approval`,
      `${row.plan ? "require" : "skip"}-plan-approval`,
    ]);
    for (const [index, head] of row.heads.entries()) {
      assert.equal((await c.run()).status, "stopped");
      assert.deepEqual(heads(c), row.heads.slice(0, index + 1));
      await merge(c, head);
      await c.git(["push", "origin", "--delete", head]);
    }
    assert.equal((await c.run()).status, "completed");
    assert.deepEqual(heads(c), [...row.heads, branch]);
    assert.equal(await count(c), row.steps.length);
  });
}

test("a plan label added during the spec gate applies to the plan stage", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }),
    planning({ [plan]: "plan" }),
  ]);
  gates(c, false, false);
  await relabel(c, ["require-spec-approval"]);
  assert.equal((await c.run()).status, "stopped");
  await relabel(c, ["require-plan-approval"]);
  await merge(c, specBranch);
  assert.equal((await c.run()).status, "stopped");
  assert.deepEqual(heads(c), [specBranch, planBranch]);
});

test("a late skip label keeps the open spec PR at its gate", async (t) => {
  const c = await setupRun(t, [planning({ [spec]: "spec" })]);
  gates(c, true, false);
  await c.run();
  await relabel(c, ["skip-spec-approval"]);
  await assertStillWaiting(c);
});

test("a removed require label keeps the open spec PR at its gate", async (t) => {
  const c = await setupRun(t, [planning({ [spec]: "spec" })]);
  gates(c, false, false);
  await relabel(c, ["require-spec-approval"]);
  await c.run();
  await relabel(c, [], ["require-spec-approval"]);
  await assertStillWaiting(c);
});

test("a gate that the configuration turns off finishes", async (t) => {
  const c = await setupRun(t, [planning({ [spec]: "spec" })]);
  gates(c, true, false);
  await c.run();
  gates(c, false, false);
  await assertStillWaiting(c);
});

test("a skip label applies after the PR is closed and its branch is deleted", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }),
    planning({ [spec]: "spec", [plan]: "plan" }, false),
    implement,
  ]);
  gates(c, true, false);
  await c.run();
  await c.mutate((s) => {
    s.pullRequests[0]!.state = "closed";
  });
  await c.git(["push", "origin", "--delete", specBranch]);
  await relabel(c, ["skip-spec-approval"]);
  assert.equal((await c.run({ issue: 9 })).status, "completed");
  assert.deepEqual(heads(c), [specBranch, branch]);
  assert.equal(await count(c), 3);
});

test("a late spec label does not restart a spec in the plan PR", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec", [plan]: "plan" }),
    implement,
  ]);
  gates(c, false, true);
  await c.run();
  await relabel(c, ["require-spec-approval"]);
  await assertStillWaiting(c);
  assert.match(
    (await factsOf(c)).approvals.spec.reason,
    /^no separate gate, because the plan branch already has the spec/,
  );
  assert.equal((await factsOf(c)).approvals.spec.merged, undefined);
  await merge(c, planBranch);
  assert.equal((await factsOf(c)).approvals.spec.merged, true);
  await c.git(["push", "origin", "--delete", planBranch]);
  assert.equal((await c.run()).status, "completed");
  assert.deepEqual(heads(c), [planBranch, branch]);
});

for (const row of [
  { name: "missing", files: { "early.ts": "early" } },
  { name: "older spec", files: { [spec]: "old spec" } },
  { name: "older documents", files: { [spec]: "old spec", [plan]: "old" } },
]) {
  test(`a spec label that replaces the plan label checks the merged spec: ${row.name}`, async (t) => {
    const c = await setupRun(t, [
      planning({ [spec]: "approved spec", [plan]: "plan" }),
      planning({ [spec]: "another spec", [plan]: "plan" }, false),
    ]);
    gates(c, false, false);
    await relabel(c, ["require-plan-approval"]);
    await c.run();
    // This Issue branch is from before the merge.
    await c.seed(row.files, branch);
    await c.git(["reset", "--hard", "origin/main"], join(c.dir, "seed"));
    await relabel(c, ["require-spec-approval"], ["require-plan-approval"]);
    await merge(c, planBranch);
    await c.git(["push", "origin", "--delete", planBranch]);
    assert.equal((await c.run()).status, "stopped");
    assert.equal(await count(c), 1, "an unreviewed spec must stop before Pi");
    assert.ok(c.host.state().issues[0]!.labels.includes("needs-info"));
    assert.match(
      c.host.state().issues[0]!.comments.at(-1)!.body,
      /Reconcile the merged documents/,
    );
  });
}

test("a late plan label does not reopen a plan on the issue branch", async (t) => {
  const c = await setupRun(t, [implement]);
  gates(c, false, false);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  await relabel(c, ["require-plan-approval"]);
  assert.equal((await c.run()).status, "completed");
  assert.deepEqual(heads(c), [branch]);
});

test("a late skip label keeps the merged document check", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "approved spec" }),
    implement,
  ]);
  gates(c, true, false);
  await c.run();
  await c.seed({ [spec]: "old spec", [plan]: "old plan" }, branch);
  await c.git(["reset", "--hard", "origin/main"], join(c.dir, "seed"));
  await merge(c, specBranch);
  await c.git(["push", "origin", "--delete", specBranch]);
  await relabel(c, ["skip-spec-approval"]);
  assert.equal((await c.run()).status, "stopped");
  assert.equal(await count(c), 1, "a stale artifact must stop before Pi");
  assert.ok(c.host.state().issues[0]!.labels.includes("needs-info"));
  assert.match(
    c.host.state().issues[0]!.comments.at(-1)!.body,
    /Reconcile the merged documents/,
  );
});

test("both reasons are correct when the spec stage stops first", async (t) => {
  const c = await setupRun(t);
  gates(c, true, false);
  await c.seed({ [plan]: "plan" }, planBranch);
  await relabel(c, ["skip-plan-approval"]);
  const facts = await factsOf(c);
  assert.equal(facts.stage, "spec");
  assert.deepEqual(facts.approvals, {
    spec: { required: true, reason: "required, repository default" },
    plan: {
      required: true,
      label: "skip-plan-approval",
      reason: `required, because its planning branch \`${planBranch}\` already exists; label \`skip-plan-approval\` does not apply`,
    },
  });
});

test("a skip label keeps the gate of an open spec PR without a remote branch", async (t) => {
  const c = await setupRun(t);
  gates(c, true, false);
  await relabel(c, ["skip-spec-approval"]);
  await c.mutate((s) => {
    s.pullRequests.push({
      number: 1,
      url: "https://example.invalid/1",
      state: "open",
      draft: false,
      body: "Refs #9",
      headRepository: "fixture/repo",
      headBranch: specBranch,
      baseBranch: "main",
    });
  });
  const facts = await factsOf(c);
  assert.equal(facts.stage, "spec");
  assert.equal(facts.pullRequest?.number, 1);
  assert.equal(
    facts.approvals.spec.reason,
    "required, because its planning pull request is still open; label `skip-spec-approval` does not apply",
  );
});

test("a gate stop and a completed run show the decision for both stages", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }),
    planning({ [plan]: "plan" }, false),
    implement,
  ]);
  gates(c, false, false);
  await relabel(c, ["require-spec-approval"]);
  const lastComment = () => c.host.state().issues[0]!.comments.at(-1)!.body;
  const stopped = await c.run();
  assert.equal(stopped.status, "stopped");
  assert.match(
    lastComment(),
    /^Spec approval: required by label `require-spec-approval`\.\nPlan approval: skipped, repository default\.$/m,
  );
  assert.equal(
    stopped.status === "stopped" && lastComment().includes(stopped.summary),
    true,
    "the outcome records the published text",
  );
  await merge(c, specBranch);
  assert.equal((await c.run()).status, "completed");
  assert.match(
    lastComment(),
    /^Spec approval: required by label `require-spec-approval`; its planning pull request merged\.$/m,
  );
});

test("a completed run without labels shows the repository default", async (t) => {
  const c = await setupRun(t, [implement]);
  gates(c, false, false);
  await c.seed({ [spec]: "spec", [plan]: "plan" });
  assert.equal((await c.run()).status, "completed");
  assert.match(
    c.host.state().issues[0]!.comments.at(-1)!.body,
    /^Spec approval: skipped, repository default\.\nPlan approval: skipped, repository default\.$/m,
  );
});

test("a dry run shows the decision for both stages", async (t) => {
  const c = await setupRun(t);
  gates(c, true, false);
  await relabel(c, ["require-plan-approval"]);
  assert.equal((await c.run({ dryRun: true })).status, "dry-run");
  // The terminal wraps long lines.
  const output = c.output.join("\n").replace(/\s+/g, " ");
  assert.match(output, /Spec approval: required, repository default\./);
  assert.match(
    output,
    /Plan approval: required by label `require-plan-approval`\./,
  );
});

for (const row of [
  {
    stage: "spec",
    state: "open",
    outcome: "Specification approval required",
  },
  { stage: "plan", state: "open", outcome: "Plan approval required" },
  { stage: "plan", state: "closed", outcome: "Needs information" },
] as const) {
  test(`a dry run names the outcome when the ${row.stage} PR is ${row.state}`, async (t) => {
    const c = await setupRun(t, [planning({ [spec]: "spec", [plan]: "plan" })]);
    gates(c, false, false);
    await relabel(c, [`require-${row.stage}-approval`]);
    await c.run();
    await c.mutate((s) => {
      s.pullRequests[0]!.state = row.state;
    });
    c.output.length = 0;
    await c.run({ issue: 9, dryRun: true });
    const output = c.output.join("\n").replace(/\s+/g, " ");
    assert.match(output, new RegExp(`Next outcome:? ${row.outcome}`));
  });
}
