import type { LabelsConfig, PatchmillConfig } from "../config/config.ts";
import type { Host, Issue, PullRequest } from "../host/types.ts";
import {
  carriedByPlan,
  chooseApprovals,
  completed,
  keepGate,
  type Approvals,
} from "./approval.ts";
import {
  branchName,
  parsePlanningBranch,
  planningBranchName,
  slugify,
  type ArtifactKind,
} from "./names.ts";
import { findPullRequest, wrongTarget } from "./pull-request.ts";

export type WorkflowStage = "spec" | "plan" | "implementation";
export type PlanningWorkspace = {
  stage: WorkflowStage;
  branch: string;
  pullRequest?: PullRequest;
  merged: ("spec" | "plan")[];
  /** The Approval choice of both stages, with the rules of a started stage. */
  approvals: Approvals;
};
/** The workspace of a running session. Its approvals, when set, are kept. */
export type SelectedWorkspace = Pick<PlanningWorkspace, "stage" | "branch"> & {
  approvals?: Approvals;
};
export type WorkspaceResult =
  | { kind: "workspace"; workspace: PlanningWorkspace }
  | { kind: "ambiguous-branches"; branches: string[] };

type StageBranch = { branch: string; pullRequest?: PullRequest | undefined };

/**
 * Gate heads are stable across title edits and deletion of merged branches.
 * A planning branch keeps the slug it was created with: Patchmill finds it
 * again through remote branches, the other stage's slug, and the slugs of
 * the issue's artifacts on the base branch, never only through the title.
 */
export async function planningWorkspace(input: {
  host: Host;
  workflow: PatchmillConfig["workflow"];
  labels: LabelsConfig;
  issue: Issue;
  branches: string[];
  baseBranch: string;
  /** Valid slugs of the newest spec and plan artifacts on base, spec first. */
  baseSlugs: string[];
  selected?: SelectedWorkspace | undefined;
  implementationArtifacts?: Partial<Record<"spec" | "plan", boolean>>;
}): Promise<WorkspaceResult> {
  const { host, workflow, issue, branches, baseBranch, selected } = input;
  const pullRequest = (branch: string) =>
    findPullRequest(host, branch, baseBranch);
  const planningBranches = (stage: ArtifactKind) =>
    branches.filter(
      (b) => parsePlanningBranch(issue.number, b)?.stage === stage,
    );
  const implementation = branches.filter(
    (b) => parsePlanningBranch(issue.number, b) === undefined,
  );
  if (implementation.length > 1)
    return { kind: "ambiguous-branches", branches: implementation };
  for (const stage of ["spec", "plan"] as const) {
    const found = planningBranches(stage);
    if (found.length > 1)
      return { kind: "ambiguous-branches", branches: found };
  }
  const approvals =
    selected?.approvals ??
    chooseApprovals({
      issueLabels: issue.labels,
      labels: input.labels,
      workflow,
    });
  const merged: PlanningWorkspace["merged"] = [];
  let chatApproved = false;
  const workspace = async (
    stage: WorkflowStage,
    branch: string,
    pr?: PullRequest,
  ): Promise<WorkspaceResult> => ({
    kind: "workspace",
    workspace: {
      stage,
      branch,
      merged,
      approvals,
      ...(pr ? { pullRequest: pr } : {}),
    },
  });
  // Post-session verification must inspect the same head the agent was given,
  // not silently switch to a later branch if a PR merged during its session.
  if (selected)
    return workspace(
      selected.stage,
      selected.branch,
      await pullRequest(selected.branch),
    );
  const stageBranch = async (stage: ArtifactKind): Promise<StageBranch> => {
    const [existing] = planningBranches(stage);
    if (existing)
      return { branch: existing, pullRequest: await pullRequest(existing) };
    const otherSlugs = planningBranches(stage === "spec" ? "plan" : "spec").map(
      (b) => parsePlanningBranch(issue.number, b)!.slug,
    );
    const titleSlug = slugify(issue.title);
    const candidates = [
      ...new Set([...otherSlugs, ...input.baseSlugs, titleSlug, ""]),
    ].map((slug) => planningBranchName(issue.number, stage, slug));
    const found = await Promise.all(candidates.map(pullRequest));
    for (const state of ["open", "merged", "closed"] as const) {
      const index = found.findIndex((pr) => pr?.state === state);
      if (index >= 0)
        return { branch: candidates[index]!, pullRequest: found[index] };
    }
    const slug =
      [...otherSlugs, ...input.baseSlugs, titleSlug].find((s) => s !== "") ??
      "";
    return { branch: planningBranchName(issue.number, stage, slug) };
  };
  // First settle both choices, so that both reasons are correct also when the
  // spec stage stops first.
  const passed = (pr?: PullRequest) =>
    pr?.state === "merged" && !wrongTarget(pr, baseBranch);
  const written = input.implementationArtifacts ?? {};
  const found: Partial<Record<ArtifactKind, StageBranch>> = {};
  const kept = new Set<ArtifactKind>();
  for (const stage of ["spec", "plan"] as const) {
    const [own] = planningBranches(stage);
    const choice = approvals[stage];
    // Off by configuration and never started: no host request.
    if (!choice.required && choice.label === undefined && own === undefined)
      continue;
    const at = await stageBranch(stage);
    found[stage] = at;
    if (passed(at.pullRequest)) {
      approvals[stage] = completed(choice, "merged");
    } else if (written[stage]) {
      if (choice.required) approvals[stage] = completed(choice, "written");
    } else if (
      !choice.required &&
      (own !== undefined || at.pullRequest?.state === "open")
    ) {
      approvals[stage] = keepGate(choice, own);
      kept.add(stage);
    }
  }
  const specCarrier = async () => {
    const plan = found.plan ?? (await stageBranch("plan"));
    if (passed(plan.pullRequest)) return "merged";
    return planningBranches("plan").length > 0 ? "branch" : undefined;
  };
  // Then select the first incomplete stage.
  for (const stage of ["spec", "plan"] as const) {
    const at = found[stage];
    if (at === undefined) continue;
    const [own] = planningBranches(stage);
    const choice = approvals[stage];
    // A merge into another branch stays at this gate; derivePhase reports it.
    if (passed(at.pullRequest)) {
      // A gate that only the configuration turned off gets no document check.
      if (choice.required || choice.label !== undefined) merged.push(stage);
      continue;
    }
    if (
      stage === "spec" &&
      choice.required &&
      choice.label !== undefined &&
      own === undefined &&
      at.pullRequest === undefined
    ) {
      const carrier = await specCarrier();
      // The spec is still required, so its merged document is checked, also
      // when the plan gate is off or the Issue branch has its own copy.
      if (carrier === "merged") merged.push(stage);
      if (carrier === "merged" || (carrier === "branch" && !written.spec)) {
        approvals.spec = {
          ...carriedByPlan(choice),
          ...(carrier === "merged" ? { merged: true } : {}),
        };
        continue;
      }
    }
    if (written[stage]) {
      if (choice.required || own !== undefined) chatApproved = true;
      continue;
    }
    if (!choice.required) continue;
    // After a chat approval, a later gate continues on the Issue branch, but
    // not past its own open PR or the unusable PR of a kept gate.
    const waits =
      at.pullRequest?.state === "open" ||
      (at.pullRequest !== undefined && kept.has(stage));
    return chatApproved && !waits
      ? workspace(stage, implementation[0]!)
      : workspace(stage, at.branch, at.pullRequest);
  }
  const branch = implementation[0] ?? branchName(issue.number, issue.title);
  return workspace("implementation", branch, await pullRequest(branch));
}
