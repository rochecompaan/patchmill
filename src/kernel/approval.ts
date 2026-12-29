import type { LabelsConfig, PatchmillConfig } from "../config/config.ts";
import type { ArtifactKind } from "./names.ts";

/** Whether a stage needs approval, and why. */
export type Approval = {
  required: boolean;
  /** Text after "Spec approval: ", without a final period. */
  reason: string;
  /** The label that decided, or undefined for the repository default. */
  label?: string;
  /** Set when a person merged the planning pull request with the document. */
  merged?: true;
};
export type Approvals = Record<ArtifactKind, Approval>;

/** For each stage: the require label, then the skip label, then the default. */
export function chooseApprovals(input: {
  issueLabels: readonly string[];
  labels: LabelsConfig;
  workflow: Pick<PatchmillConfig["workflow"], "specApproval" | "planApproval">;
}): Approvals {
  const { labels, workflow } = input;
  const present = new Set(input.issueLabels.map((name) => name.toLowerCase()));
  const choose = (
    requireLabel: string,
    skipLabel: string,
    configured: boolean,
  ): Approval => {
    const skip = present.has(skipLabel.toLowerCase());
    if (present.has(requireLabel.toLowerCase()))
      return {
        required: true,
        label: requireLabel,
        reason: `required by label \`${requireLabel}\`${skip ? `, which wins over label \`${skipLabel}\`` : ""}`,
      };
    if (skip)
      return {
        required: false,
        label: skipLabel,
        reason: `skipped by label \`${skipLabel}\``,
      };
    return {
      required: configured,
      reason: `${configured ? "required" : "skipped"}, repository default`,
    };
  };
  return {
    spec: choose(
      labels.requireSpecApproval,
      labels.skipSpecApproval,
      workflow.specApproval.required,
    ),
    plan: choose(
      labels.requirePlanApproval,
      labels.skipPlanApproval,
      workflow.planApproval.required,
    ),
  };
}

const notApplied = (approval: Approval) =>
  approval.label === undefined
    ? ""
    : `; label \`${approval.label}\` does not apply`;

/**
 * A skipped stage that already started: required again. Without a branch, its
 * planning pull request is still open.
 */
export function keepGate(approval: Approval, branch?: string): Approval {
  const started =
    branch === undefined
      ? "its planning pull request is still open"
      : `its planning branch \`${branch}\` already exists`;
  return {
    ...approval,
    required: true,
    reason: `required, because ${started}${notApplied(approval)}`,
  };
}

/** A required Spec gate that the plan branch already covers: not required. */
export function carriedByPlan(approval: Approval): Approval {
  return {
    ...approval,
    required: false,
    reason: `no separate gate, because the plan branch already has the spec${notApplied(approval)}`,
  };
}

/** The stage is complete: a merged planning PR, or a pushed document. */
export function completed(
  approval: Approval,
  how: "merged" | "written",
): Approval {
  const suffix =
    how === "merged"
      ? "its planning pull request merged"
      : "the document is already on the issue branch";
  return {
    ...approval,
    reason: `${approval.reason}; ${suffix}`,
    ...(how === "merged" ? { merged: true } : {}),
  };
}

export function approvalLine(
  stage: ArtifactKind,
  approvals: Approvals,
): string {
  const title = stage === "spec" ? "Spec" : "Plan";
  return `${title} approval: ${approvals[stage].reason}.`;
}

/** Both lines, joined by "\n". */
export function approvalLines(approvals: Approvals): string {
  return `${approvalLine("spec", approvals)}\n${approvalLine("plan", approvals)}`;
}
