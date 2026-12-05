import type { Facts } from "./facts.ts";
import { wrongTarget } from "./pull-request.ts";

export const KERNEL_COMMENT = "<!-- patchmill:kernel-comment -->";

export function planningGateComment(facts: Facts): string {
  const pr = facts.pullRequest;
  const reason =
    pr && wrongTarget(pr, facts.baseBranch)
      ? pr.state === "merged"
        ? `The ${facts.stage} pull request merged into ${pr.baseBranch}, not ${facts.baseBranch}. Merge the change into ${facts.baseBranch} before continuing.`
        : `The ${facts.stage} pull request targets ${pr.baseBranch}, not ${facts.baseBranch}. Retarget it to ${facts.baseBranch} before continuing.`
      : pr?.state === "closed"
        ? `The ${facts.stage} pull request is closed, not merged. Reopen or replace it before continuing.`
        : pr?.state === "merged"
          ? `The ${facts.stage} pull request is merged. Run Patchmill again to continue.`
          : pr?.draft
            ? `The ${facts.stage} pull request is a draft. Mark it ready and merge it before continuing.`
            : `The ${facts.stage} pull request is ready. Waiting for it to be merged before continuing. Review approval alone does not advance this gate.`;
  return [reason, facts.specPath, facts.planPath, pr?.url]
    .filter(Boolean)
    .join("\n\n");
}

export function kernelComment(input: {
  issue: number;
  label: string;
  summary: string;
  cost?: string;
  warnings?: string[];
}): string {
  return [
    KERNEL_COMMENT,
    `Issue #${input.issue}: ${input.label}`,
    input.summary,
    input.cost,
    ...(input.warnings ?? []),
  ]
    .filter(Boolean)
    .join("\n\n");
}
