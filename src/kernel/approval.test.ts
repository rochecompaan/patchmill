import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../config/config.ts";
import {
  approvalLine,
  approvalLines,
  carriedByPlan,
  chooseApprovals,
  completed,
  keepGate,
} from "./approval.ts";
import type { ArtifactKind } from "./names.ts";

const choose = (issueLabels: string[], configured = false) =>
  chooseApprovals({
    issueLabels,
    labels: DEFAULT_CONFIG.labels,
    workflow: {
      specApproval: { required: configured },
      planApproval: { required: configured },
    },
  });

const rows: {
  stage: ArtifactKind;
  issueLabels: string[];
  configured: boolean;
  required: boolean;
  reason: string;
}[] = [
  {
    stage: "spec",
    issueLabels: [],
    configured: false,
    required: false,
    reason: "skipped, repository default",
  },
  {
    stage: "spec",
    issueLabels: [],
    configured: true,
    required: true,
    reason: "required, repository default",
  },
  {
    stage: "spec",
    issueLabels: ["require-spec-approval"],
    configured: false,
    required: true,
    reason: "required by label `require-spec-approval`",
  },
  {
    stage: "spec",
    issueLabels: ["Skip-Spec-Approval"],
    configured: true,
    required: false,
    reason: "skipped by label `skip-spec-approval`",
  },
  {
    stage: "spec",
    issueLabels: ["require-spec-approval", "skip-spec-approval"],
    configured: false,
    required: true,
    reason:
      "required by label `require-spec-approval`, which wins over label `skip-spec-approval`",
  },
  {
    stage: "plan",
    issueLabels: ["require-plan-approval"],
    configured: false,
    required: true,
    reason: "required by label `require-plan-approval`",
  },
  {
    stage: "plan",
    issueLabels: ["Skip-Plan-Approval"],
    configured: true,
    required: false,
    reason: "skipped by label `skip-plan-approval`",
  },
];

for (const row of rows) {
  test(`${row.stage} with labels [${row.issueLabels.join(", ")}] and configuration ${row.configured ? "on" : "off"}: ${row.reason}`, () => {
    const approvals = choose(row.issueLabels, row.configured);
    assert.equal(approvals[row.stage].required, row.required);
    assert.equal(approvals[row.stage].reason, row.reason);
    // The other stage follows its own labels and configuration only.
    const other = row.stage === "spec" ? "plan" : "spec";
    assert.deepEqual(approvals[other], choose([], row.configured)[other]);
    assert.equal(approvals[other].required, row.configured);
  });
}

test("custom label names decide and appear in the reason", () => {
  const { spec } = chooseApprovals({
    issueLabels: ["ask-me", "require-spec-approval"],
    labels: { ...DEFAULT_CONFIG.labels, requireSpecApproval: "Ask-Me" },
    workflow: DEFAULT_CONFIG.workflow,
  });
  assert.deepEqual(spec, {
    required: true,
    label: "Ask-Me",
    reason: "required by label `Ask-Me`",
  });
});

test("the state of a stage changes its approval and reason", () => {
  const skippedByDefault = choose([]).spec;
  const skippedByLabel = choose(["skip-spec-approval"], true).spec;
  const requiredByLabel = choose(["require-spec-approval"]).spec;
  const requiredPlan = choose(["require-plan-approval"]).plan;
  const kept = keepGate(skippedByLabel, "agent/issue-9-x--spec");
  assert.equal(kept.required, true);
  assert.equal(
    kept.reason,
    "required, because its planning branch `agent/issue-9-x--spec` already exists; label `skip-spec-approval` does not apply",
  );
  assert.equal(
    keepGate(skippedByDefault, "agent/issue-9-x--spec").reason,
    "required, because its planning branch `agent/issue-9-x--spec` already exists",
  );
  assert.equal(
    keepGate(skippedByLabel).reason,
    "required, because its planning pull request is still open; label `skip-spec-approval` does not apply",
  );
  assert.deepEqual(carriedByPlan(requiredByLabel), {
    required: false,
    label: "require-spec-approval",
    reason:
      "no separate gate, because the plan branch already has the spec; label `require-spec-approval` does not apply",
  });
  assert.deepEqual(completed(requiredByLabel, "written"), {
    required: true,
    label: "require-spec-approval",
    reason:
      "required by label `require-spec-approval`; the document is already on the issue branch",
  });
  assert.deepEqual(completed(skippedByLabel, "merged"), {
    required: false,
    label: "skip-spec-approval",
    reason:
      "skipped by label `skip-spec-approval`; its planning pull request merged",
    merged: true,
  });
  const approvals = { spec: skippedByDefault, plan: requiredPlan };
  assert.equal(
    approvalLine("plan", approvals),
    "Plan approval: required by label `require-plan-approval`.",
  );
  assert.equal(
    approvalLines(approvals),
    "Spec approval: skipped, repository default.\nPlan approval: required by label `require-plan-approval`.",
  );
});
