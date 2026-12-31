import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  setupRun,
  spec,
  plan,
  branch,
  done,
  implement,
  kernelComments,
  merge,
} from "../../test-support/run-once-fixture.ts";
import { fakeHuman } from "../../test-support/fake-human.ts";
import { collectFacts } from "./facts.ts";
import { derivePhase } from "./phase.ts";
import { planningWorkspace } from "./planning-workspace.ts";

const planning = (files: Record<string, string>, pr = false) => ({
  writeFiles: files,
  commit: "Planning",
  push: true,
  ...(pr ? { pullRequest: { draft: false, body: "Refs #9" } } : {}),
  result: done,
});

/** Collects the envelope of each implementation launch. */
function implementationEnvelopes(human: ReturnType<typeof fakeHuman>) {
  const envelopes: string[] = [];
  const launch = human.runImplementation.bind(human);
  human.runImplementation = (request) => {
    envelopes.push(request.envelope);
    return launch(request);
  };
  return envelopes;
}

test("no-PR spec approval pushes the planning head and continues without a gate stop", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "approved spec" }),
    planning({ [plan]: "plan" }),
    implement,
  ]);
  c.config.workflow.specApproval.required = true;
  const human = fakeHuman(c);
  const launch = human.runPlanning.bind(human);
  let calls = 0;
  human.runPlanning = async (request, feedback) => {
    if (++calls === 2) {
      assert.equal(
        await c.git(["rev-parse", `origin/${branch}`]),
        await c.git(["rev-parse", "origin/agent/issue-9-add-login--spec"]),
      );
      assert.equal(kernelComments(c).length, 0);
      assert.equal(request.worktree, c.worktree);
    }
    const run = await launch(request, feedback);
    return calls === 1 ? { ...run, planningApproval: "no-pr" } : run;
  };
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.equal(human.calls.includes("wait:gate"), false);
  assert.equal(
    (await c.records()).result.sessions[0].planningApproval,
    "no-pr",
  );
  assert.equal(c.host.state().pullRequests.length, 1);
  assert.equal(kernelComments(c).length, 1);
  assert.equal(
    await c.git(["show", `origin/${branch}:${spec}`]),
    "approved spec",
  );
});

test("approval plus PR still asks for a missing gate PR and waits for its merge", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }),
    { pullRequest: { draft: false, body: "Refs #9" }, result: done },
    planning({ [plan]: "plan" }),
    implement,
  ]);
  c.config.workflow.specApproval.required = true;
  const human = fakeHuman(c, {
    onWait: async (wait) => {
      if (wait.kind === "gate") {
        await merge(c, "agent/issue-9-add-login--spec");
        return "continue";
      }
      return "quit";
    },
  });
  const launch = human.runPlanning.bind(human);
  human.runPlanning = async (request, feedback) => ({
    ...(await launch(request, feedback)),
    planningApproval: "pr",
  });
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.match(human.feedback[0]!, /No planning pull request/);
  assert.ok(human.calls.includes("wait:gate"));
});

test("approval plus draft PR asks for a missing draft PR", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }),
    { pullRequest: { draft: true, body: "Refs #9" }, result: done },
    planning({ [plan]: "plan" }),
    implement,
  ]);
  c.config.workflow.specApproval.required = true;
  const human = fakeHuman(c, {
    onWait: async (wait) => {
      if (wait.kind === "gate") {
        await merge(c, "agent/issue-9-add-login--spec");
        return "continue";
      }
      return "quit";
    },
  });
  const launch = human.runPlanning.bind(human);
  human.runPlanning = async (request, feedback) => ({
    ...(await launch(request, feedback)),
    planningApproval: "pr-draft",
  });
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.ok(
    human.feedback[0]!.startsWith(
      "The maintainer chose a draft PR. Open the planning pull request as a draft.",
    ),
  );
  assert.ok(human.calls.includes("wait:gate"));
});

test("later plan gate stays on implementation and offers chat-only approval", async (t) => {
  const c = await setupRun(t, [
    planning({ [spec]: "spec" }),
    { ...planning({ [plan]: "plan" }), push: false },
    implement,
  ]);
  c.config.workflow.specApproval.required = true;
  c.config.workflow.planApproval.required = true;
  const human = fakeHuman(c, { quitPlanningAt: 3 });
  const launch = human.runPlanning.bind(human);
  let calls = 0;
  human.runPlanning = async (request, feedback) => {
    if (++calls === 2) {
      assert.equal(request.worktree, c.worktree);
      assert.deepEqual(request.planningGate, {
        required: true,
        pullRequest: false,
      });
      assert.match(request.envelope, /earlier unmerged document/i);
    }
    return { ...(await launch(request, feedback)), planningApproval: "no-pr" };
  };
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.equal(c.host.state().pullRequests.length, 1);
  assert.equal(await c.git(["show", `origin/${branch}:${plan}`]), "plan");
  assert.equal(human.calls.includes("wait:gate"), false);
});

for (const planRequired of [false, true]) {
  test(`restart derives ${planRequired ? "plan" : "implementation"} from a pushed spec, ignoring local-only plan`, async (t) => {
    const c = await setupRun(t);
    c.config.workflow.specApproval.required = true;
    c.config.workflow.planApproval.required = planRequired;
    await c.seed({ [spec]: "approved" });
    await c.deps.git.fetch();
    await c.deps.git.ensureWorktree({
      path: c.worktree,
      branch,
      base: "main",
      remoteExists: true,
    });
    await fs.mkdir(join(c.worktree, "docs/plans"), { recursive: true });
    await fs.writeFile(join(c.worktree, plan), "not pushed or approved");
    const result = await collectFacts(
      { ...c.deps, config: c.config },
      await c.host.viewIssue(9),
    );
    assert.equal(result.kind, "facts");
    if (result.kind === "facts") {
      assert.equal(
        result.facts.stage,
        planRequired ? "plan" : "implementation",
      );
      assert.equal(result.facts.branch, branch);
    }
  });
}

const specBranch = "agent/issue-9-add-login--spec";
const planBranch = "agent/issue-9-add-login--plan";
for (const row of [
  {
    name: "a late spec skip keeps the plan on the issue branch",
    label: "skip-spec-approval",
    remote: specBranch,
    expected: { branch, derived: { kind: "phase", phase: "planning" } },
  },
  {
    name: "an open plan PR stays at its gate",
    remote: planBranch,
    pullRequest: "open" as const,
    expected: {
      branch: planBranch,
      derived: { kind: "stop", label: "inProgress" },
    },
  },
  {
    name: "a kept plan gate with a closed PR needs input",
    label: "skip-plan-approval",
    remote: planBranch,
    pullRequest: "closed" as const,
    expected: {
      branch: planBranch,
      derived: { kind: "stop", label: "needsInfo" },
    },
  },
]) {
  test(`after chat approval of the spec, ${row.name}`, async (t) => {
    const c = await setupRun(t);
    c.config.workflow.specApproval.required = true;
    c.config.workflow.planApproval.required = true;
    await c.seed({ [spec]: "approved" });
    await c.git(["push", "origin", `HEAD:${row.remote}`], join(c.dir, "seed"));
    await c.mutate((s) => {
      if (row.label) s.issues[0]!.labels.push(row.label);
      if (row.pullRequest)
        s.pullRequests.push({
          number: 1,
          url: "https://example.invalid/1",
          state: row.pullRequest,
          draft: false,
          body: "Refs #9",
          headRepository: "fixture/repo",
          headBranch: row.remote,
          baseBranch: "main",
        });
    });
    const result = await collectFacts(
      { ...c.deps, config: c.config },
      await c.host.viewIssue(9),
    );
    assert.equal(result.kind, "facts");
    if (result.kind !== "facts") return;
    assert.equal(result.facts.stage, "plan");
    assert.equal(result.facts.branch, row.expected.branch);
    assert.equal(
      result.facts.pullRequest?.number,
      row.pullRequest ? 1 : undefined,
    );
    assert.deepEqual(derivePhase(result.facts), row.expected.derived);
  });
}

test("pushed gated documents do not weaken the ambiguous implementation branch refusal", async (t) => {
  const c = await setupRun(t);
  const result = await planningWorkspace({
    host: c.host,
    workflow: c.config.workflow,
    issue: await c.host.viewIssue(9),
    branches: [branch, "agent/issue-9-other"],
    baseBranch: "main",
    baseSlugs: [],
    labels: c.config.labels,
  });
  assert.equal(result.kind, "ambiguous-branches");
});

const unpushed = (files: Record<string, string>) => ({
  ...planning(files),
  push: false,
});

test("an ungated review pushes the committed documents, then implements", async (t) => {
  const c = await setupRun(t, [
    unpushed({ [spec]: "s", [plan]: "p" }),
    implement,
  ]);
  const human = fakeHuman(c);
  const launch = human.runPlanning.bind(human);
  human.runPlanning = async (request, feedback) => {
    const run = await launch(request, feedback);
    // Nothing is pushed before the maintainer confirms the documents.
    assert.equal(
      await c.git(["ls-remote", "origin", `refs/heads/${branch}`]),
      "",
    );
    return { ...run, planningApproval: "no-pr" };
  };
  const envelopes = implementationEnvelopes(human);
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.deepEqual(human.calls.slice(0, 2), ["planning", "implementation"]);
  assert.equal(await c.git(["show", `origin/${branch}:${plan}`]), "p");
  assert.match(envelopes[0]!, /\n- System design approval: approved\n/);
});

test("pushed documents that nobody approved are named as not approved", async (t) => {
  const c = await setupRun(t, [implement]);
  await c.seed({ [spec]: "s", [plan]: "p" });
  const human = fakeHuman(c);
  const envelopes = implementationEnvelopes(human);
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.equal(human.calls[0], "implementation");
  assert.match(
    envelopes[0]!,
    /\n- Review rounds: 5\n- Run mode: interactive\n- System design approval: none\n/,
  );
});

test("a pause before the review keeps local documents in planning on Resume", async (t) => {
  const c = await setupRun(t, [
    unpushed({ [spec]: "s", [plan]: "p" }),
    { result: done },
    implement,
  ]);
  const human = fakeHuman(c);
  const launch = human.runPlanning.bind(human);
  let calls = 0;
  human.runPlanning = async (request, feedback) => {
    const run = await launch(request, feedback);
    // The first session commits, then the console pauses at the dialog.
    if (++calls === 1)
      return {
        session: { exitCode: null, timedOut: false, aborted: true },
        result: { ok: false, reason: "Console shut down." },
      };
    return { ...run, planningApproval: "no-pr" };
  };
  assert.equal((await c.run({ issue: 9 }, { human })).status, "paused");
  // The committed but unreviewed documents do not start implementation.
  assert.equal((await c.run({ issue: 9 }, { human })).status, "completed");
  assert.deepEqual(human.calls.slice(0, 3), [
    "planning",
    "planning",
    "implementation",
  ]);
  assert.equal(await c.git(["show", `origin/${branch}:${spec}`]), "s");
});
