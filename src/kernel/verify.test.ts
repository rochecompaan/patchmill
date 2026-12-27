import assert from "node:assert/strict";
import { test } from "node:test";
import { skippedApprovals } from "../../test-support/approvals.ts";
import type { Facts } from "./facts.ts";
import { MISSING_RESULT_REASON, REMINDED_RESULT_REASON } from "./result.ts";
import { closesIssue, verifyOutcome, type VerifyInput } from "./verify.ts";

const facts: Facts = {
  branch: "agent/issue-12-example",
  remoteBranchExists: true,
  worktree: "/worktree",
  baseBranch: "main",
  specPath: "docs/specs/example.md",
  approvals: skippedApprovals,
  expectedSpecPath: "docs/specs/example.md",
  expectedPlanPath: "docs/plans/example.md",
  stage: "implementation",
  planPath: "docs/plans/example.md",
  pullRequest: {
    number: 21,
    url: "https://example.test/pulls/21",
    state: "open",
    draft: false,
    body: "Fixes #12",
    headRepository: "fixture/repo",
    headBranch: "agent/issue-12-example",
    baseBranch: "main",
  },
};
const input: VerifyInput = {
  issue: 12,
  repository: { owner: "owner", repo: "repo" },
  phase: "implementation",
  result: {
    ok: true,
    result: { status: "done", summary: "The work is ready." },
  },
  session: { exitCode: 0, timedOut: false, aborted: false },
  facts,
  runId: "20261119-063951-ab12",
  logReference: ".patchmill/runs/issue-12/20261119-063951-ab12/session-1.log",
  uncommitted: false,
  unpushed: 0,
};

const LOG_SENTENCE =
  "Run ID: 20261119-063951-ab12. The session log is at `.patchmill/runs/issue-12/20261119-063951-ab12/session-1.log` in the checkout that ran Patchmill.";

test("an aborted session comment points to the log without an absolute path", () => {
  const outcome = verifyOutcome({
    ...input,
    result: { ok: false, reason: "Console shut down." },
    session: { exitCode: null, timedOut: false, aborted: true },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.match(
    outcome.comment,
    /The session was aborted\. Console shut down\./,
  );
  assert.ok(outcome.comment.includes(`Run ID: ${input.runId}.`));
  assert.ok(outcome.comment.includes(`\`${input.logReference}\``));
  assert.doesNotMatch(outcome.comment, /(^|[\s`(])\/[^\s/]/m);
});

for (const [body, expected] of [
  ["Fixes #12", true],
  ["Fixes #123", false],
  ["resolves owner/repo#12", true],
  ["see #12", false],
  ["CLOSE #12", true],
  ["closes #12", true],
  ["closed #12", true],
  ["fix #12", true],
  ["fixed #12", true],
  ["resolve #12", true],
  ["resolved owner-name/repo.name#12", false],
  ["Fixes\n#12", true],
  ["prefixfixes #12", false],
  ["Fixing #12", false],
  ["Fixes#12", false],
  ["Fixes https://example.test/owner/repo/issues/12", false],
  ["Fixes owner/repo #12", false],
  ["Fixes #12suffix", true],
] as const) {
  test(`closesIssue(${JSON.stringify(body)}) is ${expected}`, () => {
    assert.equal(closesIssue(body, 12, input.repository), expected);
  });
}

test("closesIssue uses the supplied issue number", () => {
  assert.equal(closesIssue("Fixes #123", 123, input.repository), true);
  assert.equal(closesIssue("Fixes #12", 123, input.repository), false);
});

for (const [name, result, session, reasons] of [
  [
    "parser failure",
    { ok: false, reason: "invalid JSON" },
    input.session,
    [/invalid JSON/],
  ],
  [
    "timeout overrides done",
    input.result,
    { exitCode: null, signal: "SIGTERM", timedOut: true, aborted: false },
    [/timed out/i, /The work is ready\./],
  ],
  [
    "abort overrides done",
    input.result,
    { exitCode: 1, timedOut: false, aborted: true },
    [/abort/i, /The work is ready\./],
  ],
  [
    "all failures remain visible",
    { ok: false, reason: MISSING_RESULT_REASON, missing: true },
    { exitCode: 2, timedOut: true, aborted: true },
    [/without a result block/, /timed out/i, /abort/i],
  ],
] satisfies [
  string,
  VerifyInput["result"],
  VerifyInput["session"],
  RegExp[],
][]) {
  test(name, () => {
    const outcome = verifyOutcome({ ...input, result, session });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "needsInfo");
    for (const reason of reasons) assert.match(outcome.comment, reason);
    assert.match(
      outcome.comment,
      new RegExp(`exit code: ${session.exitCode}`, "i"),
    );
    assert.ok(outcome.comment.includes(LOG_SENTENCE));
    assert.doesNotMatch(outcome.comment, /after a done result/);
  });
}

for (const [name, session, reason, exitLine] of [
  [
    "exit 7",
    { exitCode: 7 },
    /Pi exited with code 7 after a done result\./,
    /Exit code: 7$/,
  ],
  [
    "SIGKILL",
    { exitCode: null, signal: "SIGKILL" },
    /Pi was stopped by signal SIGKILL after a done result\./,
    /Exit code: null \(signal SIGKILL\)$/,
  ],
  [
    "no exit code",
    { exitCode: null },
    /Pi exited without an exit code after a done result\./,
    /Exit code: null$/,
  ],
] satisfies [string, Partial<VerifyInput["session"]>, RegExp, RegExp][]) {
  test(`done after an abnormal exit fails verification: ${name}`, () => {
    const outcome = verifyOutcome({
      ...input,
      session: { ...input.session, ...session },
    });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "needsInfo");
    assert.match(outcome.comment, reason);
    assert.match(outcome.comment, exitLine);
    assert.match(outcome.comment, /The work is ready\./);
    assert.ok(outcome.comment.includes(LOG_SENTENCE));
    assert.doesNotMatch(outcome.comment, /claim was not verified/i);
  });
}

for (const status of ["needs-input", "failed"] as const) {
  test(`${status} stops despite valid PR facts`, () => {
    const outcome = verifyOutcome({
      ...input,
      result: {
        ok: true,
        result: { status, summary: "Please supply the missing token." },
      },
      session: { ...input.session, exitCode: 1 },
    });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "needsInfo");
    assert.match(outcome.comment, /Please supply the missing token\./);
    assert.match(outcome.comment, /exit code: 1/i);
  });
}

for (const stage of ["spec", "plan", "implementation"] as const) {
  test(`planning ${stage} requires its PR only for gated stages`, () => {
    const outcome = verifyOutcome({
      ...input,
      phase: "planning",
      facts: {
        ...facts,
        stage,
        pullRequest:
          stage === "implementation"
            ? undefined
            : { ...facts.pullRequest!, body: "Refs #12" },
      },
    });
    if (stage === "implementation")
      assert.deepEqual(outcome, { kind: "advance" });
    else {
      assert.equal(outcome.kind, "stop");
      if (outcome.kind === "stop") {
        assert.equal(outcome.label, "inProgress");
        assert.match(outcome.comment, /merged/);
      }
    }
  });
  for (const body of ["Closes #12", "Fixes owner/repo#12", "Resolves #12"]) {
    test(`planning ${stage} rejects issue-closing PR: ${body}`, () => {
      const outcome = verifyOutcome({
        ...input,
        phase: "planning",
        facts: {
          ...facts,
          stage,
          pullRequest: { ...facts.pullRequest!, draft: true, body },
        },
      });
      assert.equal(outcome.kind, "stop");
      if (outcome.kind === "stop") {
        assert.equal(outcome.label, "needsInfo");
        assert.match(outcome.comment, /planning.*close.*#12/i);
      }
    });
  }
}

test("a gated planning claim without a PR needs input rather than advancing", () => {
  const outcome = verifyOutcome({
    ...input,
    phase: "planning",
    facts: { ...facts, stage: "spec", pullRequest: undefined },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind === "stop") {
    assert.equal(outcome.label, "needsInfo");
    assert.match(outcome.comment, /No planning pull request/);
  }
});

for (const [name, patch, diagnostic] of [
  ["remote branch missing", { remoteBranchExists: false }, /remote branch/i],
  ["spec missing", { specPath: undefined }, /spec/i],
  [
    "its PR targets another branch",
    {
      stage: "spec",
      pullRequest: {
        ...facts.pullRequest!,
        body: "Refs #12",
        baseBranch: "release",
      },
    },
    /planning pull request targets release, not main/,
  ],
] satisfies [string, Partial<Facts>, RegExp][]) {
  test(`planning cannot advance or request review when ${name}`, () => {
    const outcome = verifyOutcome({
      ...input,
      phase: "planning",
      facts: { ...facts, ...patch },
    });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "needsInfo");
    assert.match(outcome.comment, /claim was not verified/i);
    assert.match(outcome.comment, diagnostic);
    assert.match(outcome.comment, /The work is ready\./);
  });
}

for (const [name, pullRequest, diagnostic] of [
  ["missing PR", undefined, /no pull request/i],
  ["draft PR", { ...facts.pullRequest!, draft: true }, /draft/i],
  ["closed PR", { ...facts.pullRequest!, state: "closed" }, /closed/i],
  ["merged PR", { ...facts.pullRequest!, state: "merged" }, /merged/i],
  [
    "a PR into another branch",
    { ...facts.pullRequest!, baseBranch: "release" },
    /targets release, not main/,
  ],
  ["wrong issue", { ...facts.pullRequest!, body: "Closes #123" }, /clos.*#12/i],
  ["empty body", { ...facts.pullRequest!, body: "" }, /clos.*#12/i],
] satisfies [string, Facts["pullRequest"], RegExp][]) {
  test(`implementation rejects ${name} with a specific diagnostic`, () => {
    const outcome = verifyOutcome({
      ...input,
      facts: { ...facts, pullRequest },
      session: { ...input.session, exitCode: 0 },
    });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "needsInfo");
    assert.match(outcome.comment, /claim was not verified/i);
    assert.match(outcome.comment, diagnostic);
    assert.match(outcome.comment, /The work is ready\./);
    assert.match(outcome.comment, /exit code: 0/i);
  });
}

for (const exitCode of [0]) {
  test(`verified PR succeeds with exit code ${exitCode} and no extra planning gate`, () => {
    const outcome = verifyOutcome({
      ...input,
      session: { ...input.session, exitCode },
      facts: { ...facts, specPath: undefined, remoteBranchExists: false },
    });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "done");
    assert.match(outcome.comment, /The work is ready\./);
    assert.match(outcome.comment, new RegExp(`exit code: ${exitCode}`, "i"));
    assert.deepEqual(outcome.warnings, []);
  });
}

for (const [uncommitted, unpushed, warnings] of [
  [false, 0, []],
  [true, 0, ["uncommitted changes in the worktree"]],
  [false, 2, ["unpushed commits"]],
  [false, "no-remote-branch", ["unpushed commits"]],
  [true, 1, ["uncommitted changes in the worktree", "unpushed commits"]],
] satisfies [boolean, VerifyInput["unpushed"], string[]][]) {
  test(`warnings do not fail a valid PR: dirty=${uncommitted}, unpushed=${unpushed}`, () => {
    const outcome = verifyOutcome({ ...input, uncommitted, unpushed });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "done");
    assert.deepEqual(outcome.warnings, warnings);
  });
}

test("warnings remain available on a parser failure", () => {
  const outcome = verifyOutcome({
    ...input,
    result: { ok: false, reason: "invalid JSON" },
    uncommitted: true,
    unpushed: "no-remote-branch",
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "needsInfo");
  assert.deepEqual(outcome.warnings, [
    "uncommitted changes in the worktree",
    "unpushed commits",
  ]);
});

for (const body of [
  "Fixes other/repo#12",
  "Fixes owner/other#12",
  "Fixes prefixowner/repo#12",
  "Fixes owner/repo#123",
  "Fixes other/owner/repo#12",
]) {
  test(`foreign or partial reference cannot verify done: ${body}`, () => {
    const result = verifyOutcome({
      ...input,
      facts: { ...facts, pullRequest: { ...facts.pullRequest!, body } },
    });
    assert.equal(result.kind, "stop");
    if (result.kind === "stop") assert.equal(result.label, "needsInfo");
  });
}

const FALLBACK_WARNING =
  "the worker ended without a result block, so Patchmill verified the ready pull request";
const missingResult: VerifyInput["result"] = {
  ok: false,
  reason: REMINDED_RESULT_REASON,
  missing: true,
};

test("a missing block with a ready closing PR is done with a warning", () => {
  const outcome = verifyOutcome({ ...input, result: missingResult });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "done");
  assert.match(outcome.comment, /The pull request was verified\./);
  assert.match(outcome.comment, /Exit code: 0/);
  assert.deepEqual(outcome.warnings, [FALLBACK_WARNING]);
});

test("a missing block keeps the worktree warnings after the fallback warning", () => {
  const outcome = verifyOutcome({
    ...input,
    result: missingResult,
    uncommitted: true,
    unpushed: 2,
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.deepEqual(outcome.warnings, [
    FALLBACK_WARNING,
    "uncommitted changes in the worktree",
    "unpushed commits",
  ]);
});

test("a missing block with a draft PR names both causes", () => {
  const outcome = verifyOutcome({
    ...input,
    result: missingResult,
    facts: { ...facts, pullRequest: { ...facts.pullRequest!, draft: true } },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "needsInfo");
  assert.ok(
    outcome.comment.startsWith(
      `${REMINDED_RESULT_REASON} The repository does not prove completion. The pull request is a draft. ${LOG_SENTENCE}`,
    ),
    outcome.comment,
  );
  assert.match(outcome.comment, /Exit code: 0/);
  assert.ok(!outcome.warnings.includes(FALLBACK_WARNING));
});

test("a missing block without a PR says no pull request exists", () => {
  const outcome = verifyOutcome({
    ...input,
    result: missingResult,
    facts: { ...facts, pullRequest: undefined },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "needsInfo");
  assert.ok(
    outcome.comment.includes(
      `${REMINDED_RESULT_REASON} The repository does not prove completion. No pull request exists for the branch.`,
    ),
    outcome.comment,
  );
});

for (const [kind, session] of [
  ["exit code 1", { exitCode: 1, timedOut: false, aborted: false }],
  ["exit code null", { exitCode: null, timedOut: false, aborted: false }],
  ["timeout", { exitCode: 0, timedOut: true, aborted: false }],
  ["abort", { exitCode: 0, timedOut: false, aborted: true }],
] satisfies [string, VerifyInput["session"]][]) {
  test(`a missing block after an abnormal end gets no fallback: ${kind}`, () => {
    const outcome = verifyOutcome({ ...input, result: missingResult, session });
    assert.equal(outcome.kind, "stop");
    if (outcome.kind !== "stop") return;
    assert.equal(outcome.label, "needsInfo");
    assert.ok(outcome.comment.includes(REMINDED_RESULT_REASON));
    assert.ok(outcome.comment.includes(LOG_SENTENCE));
    assert.ok(!outcome.warnings.includes(FALLBACK_WARNING));
  });
}

test("a missing block in planning gets no fallback", () => {
  const outcome = verifyOutcome({
    ...input,
    phase: "planning",
    result: missingResult,
    facts: { ...facts, pullRequest: undefined },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "needsInfo");
  assert.ok(outcome.comment.includes(REMINDED_RESULT_REASON));
  assert.ok(!outcome.warnings.includes(FALLBACK_WARNING));
});

test("conflict gaps make a verified pull request needsInfo", () => {
  const verified = verifyOutcome({ ...input, conflictGaps: ["X."] });
  assert.equal(verified.kind, "stop");
  if (verified.kind !== "stop") return;
  assert.equal(verified.label, "needsInfo");
  assert.ok(verified.comment.startsWith("The claim was not verified."));
  assert.match(verified.comment, /X\./);
});

test("a stall block stops with needsInfo and the reason first", () => {
  const outcome = verifyOutcome({
    ...input,
    result: { ok: false, reason: "No result block.", missing: true },
    stallBlock: "The implementation stopped after 3 stalls.",
    uncommitted: true,
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "needsInfo");
  assert.match(outcome.comment, /^The implementation stopped after 3 stalls\./);
  assert.ok(outcome.warnings.includes("uncommitted changes in the worktree"));
});

test("a draft that closes the issue verifies with a draft handoff", () => {
  const outcome = verifyOutcome({
    ...input,
    draftHandoff: true,
    facts: {
      ...facts,
      pullRequest: { ...facts.pullRequest!, draft: true, body: "Closes #12" },
    },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "done");
});

test("a draft that only refers to the issue fails with a draft handoff", () => {
  const outcome = verifyOutcome({
    ...input,
    draftHandoff: true,
    facts: {
      ...facts,
      pullRequest: { ...facts.pullRequest!, draft: true, body: "Refs #12" },
    },
  });
  assert.equal(outcome.kind, "stop");
  if (outcome.kind !== "stop") return;
  assert.equal(outcome.label, "needsInfo");
  assert.match(outcome.comment, /does not close #12/);
  assert.doesNotMatch(outcome.comment, /is a draft/);
});
