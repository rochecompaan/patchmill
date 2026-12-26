import { basename, relative, resolve } from "node:path";
import {
  artifactFileName,
  artifactSlug,
  parsePlanningBranch,
  worktreeDirName,
  type ArtifactKind,
} from "./names.ts";
import type { PatchmillConfig } from "../config/config.ts";
import type { Host, Issue, PullRequest } from "../host/types.ts";
import { refArtifacts, worktreeArtifacts } from "./artifact-source.ts";
import type { KernelGit, MergeConflict } from "./git.ts";
import type { Approvals } from "./approval.ts";
import {
  planningWorkspace,
  type SelectedWorkspace,
  type WorkflowStage,
} from "./planning-workspace.ts";

export type Facts = {
  stage: WorkflowStage;
  branch: string;
  remoteBranchExists: boolean;
  worktree: string;
  baseBranch: string;
  specPath?: string;
  planPath?: string;
  parentSpec?: { issue: number; path: string };
  expectedSpecPath: string;
  expectedPlanPath: string;
  pullRequest?: PullRequest;
  /** Set when the open implementation pull request conflicts with base. */
  mergeConflict?: MergeConflict;
  approvals: Approvals;
};
export type FactsResult =
  | { kind: "facts"; facts: Facts }
  | { kind: "ambiguous-branches"; branches: string[] };

type Deps = {
  git: KernelGit;
  host: Host;
  config: PatchmillConfig;
  repoRoot: string;
  now: () => Date;
  /** Replaces `git.fetch`, so a selection pass can share one fetch. */
  fetch?: () => Promise<void>;
};
type Workspace = Pick<
  Facts,
  | "stage"
  | "branch"
  | "remoteBranchExists"
  | "worktree"
  | "baseBranch"
  | "pullRequest"
  | "approvals"
> & { merged: ("spec" | "plan")[] };
type WorkspaceResult =
  | { kind: "workspace"; workspace: Workspace }
  | { kind: "ambiguous-branches"; branches: string[] };
/** Observes facts without creating branches or worktrees. */
export async function collectFacts(
  deps: Deps,
  issue: Issue,
  selected?: SelectedWorkspace,
): Promise<FactsResult> {
  const selection = await selectWorkspace(deps, issue, selected);
  if (selection.kind === "ambiguous-branches") return selection;
  return observe(deps, issue, selection.workspace);
}

/**
 * Observes facts for many issues in one selection pass. All reads share one
 * `git fetch`, so a pass over N candidates fetches once, not N times. A failed
 * fetch is not kept: the next read fetches again.
 */
export function passFactsReader(
  deps: Deps,
): (issue: Issue) => Promise<FactsResult> {
  let fetched: Promise<void> | undefined;
  const fetch = () =>
    (fetched ??= deps.git.fetch().catch((error: unknown) => {
      fetched = undefined;
      throw error;
    }));
  return (issue) => collectFacts({ ...deps, fetch }, issue);
}

/** Creates the selected worktree, then observes it. Hold the issue lock. */
export async function provisionWorkspace(
  deps: Deps,
  issue: Issue,
): Promise<FactsResult> {
  const selection = await selectWorkspace(deps, issue);
  if (selection.kind === "ambiguous-branches") return selection;
  await deps.git.ensureWorktree(worktreeInput(selection.workspace));
  return observe(deps, issue, selection.workspace);
}

async function selectWorkspace(
  deps: Deps,
  issue: Issue,
  selected?: SelectedWorkspace,
): Promise<WorkspaceResult> {
  const { git, host, config, repoRoot } = deps;
  await (deps.fetch ? deps.fetch() : git.fetch());
  const baseBranch = await resolveBaseBranch(deps);
  const branches = await git.remoteBranches(issue.number);
  const implementation = branches.filter(
    (branch) => parsePlanningBranch(issue.number, branch) === undefined,
  );
  const approved =
    implementation.length === 1
      ? refArtifacts(git, repoRoot, `origin/${implementation[0]}`, issue.number)
      : undefined;
  const selection = await planningWorkspace({
    host,
    workflow: config.workflow,
    labels: config.labels,
    issue,
    branches,
    baseBranch,
    baseSlugs: await baseSlugs(deps, issue.number, baseBranch),
    selected,
    implementationArtifacts: {
      spec: !!(await approved?.find(config.paths.specsDir, "spec")),
      plan: !!(await approved?.find(config.paths.plansDir, "plan")),
    },
  });
  if (selection.kind === "ambiguous-branches") return selection;
  const { branch } = selection.workspace;
  return {
    kind: "workspace",
    workspace: {
      ...selection.workspace,
      remoteBranchExists: branches.includes(branch),
      worktree: resolve(
        repoRoot,
        config.paths.worktreeDir,
        worktreeDirName(branch),
      ),
      baseBranch,
    },
  };
}

/** The configured base, else origin's default branch, else the host's. */
export async function resolveBaseBranch(
  deps: Pick<Deps, "git" | "host" | "config">,
): Promise<string> {
  return (
    deps.config.git.baseBranch ??
    (await deps.git.remoteDefaultBranch()) ??
    (await deps.host.repository()).defaultBranch
  );
}

/** Slugs of the issue's newest artifacts on base, which fix planning names. */
async function baseSlugs(
  deps: Deps,
  issue: number,
  baseBranch: string,
): Promise<string[]> {
  const base = refArtifacts(
    deps.git,
    deps.repoRoot,
    `origin/${baseBranch}`,
    issue,
  );
  const slugs: string[] = [];
  for (const [directory, kind] of [
    [deps.config.paths.specsDir, "spec"],
    [deps.config.paths.plansDir, "plan"],
  ] as const) {
    const path = await base.find(directory, kind);
    const slug =
      path === undefined
        ? undefined
        : artifactSlug(kind, issue, basename(path));
    if (slug !== undefined && slug !== "" && !slugs.includes(slug))
      slugs.push(slug);
  }
  return slugs;
}

function worktreeInput(workspace: Workspace) {
  return {
    path: workspace.worktree,
    branch: workspace.branch,
    base: workspace.baseBranch,
    remoteExists: workspace.remoteBranchExists,
  };
}

async function observe(
  deps: Deps,
  issue: Issue,
  workspace: Workspace,
): Promise<FactsResult> {
  const { git, config, now } = deps;
  const { merged, worktree, baseBranch, pullRequest, ...rest } = workspace;
  const source = await git.workspaceSource(worktreeInput(workspace));
  const artifacts =
    source.kind === "worktree"
      ? worktreeArtifacts(git, worktree, issue.number)
      : refArtifacts(git, worktree, source.ref, issue.number);
  const today = now();
  const expectedPath = (directory: string, kind: ArtifactKind) =>
    relative(
      worktree,
      resolve(
        worktree,
        directory,
        artifactFileName(kind, today, issue.number, issue.title),
      ),
    );
  const specPath = await artifacts.find(config.paths.specsDir, "spec");
  let planPath = await artifacts.find(config.paths.plansDir, "plan");
  const parent = await deps.host.parentIssue(issue);
  const parentPath =
    parent === undefined
      ? undefined
      : await refArtifacts(git, worktree, `origin/${baseBranch}`, parent).find(
          config.paths.specsDir,
          "spec",
        );
  // A hardlink would otherwise let one document satisfy both gates.
  if (specPath && planPath && (await artifacts.sameFile(specPath, planPath)))
    planPath = undefined;
  if (merged.length > 0) {
    const required = merged.includes("plan")
      ? [specPath, planPath]
      : [specPath];
    if (
      !required.every((path) => path !== undefined) ||
      !(await artifacts.matchBase(baseBranch, required))
    )
      throw new Error(
        `A merged planning PR's artifact is missing from, or differs from, base ${baseBranch}. Reconcile the merged documents before continuing.`,
      );
  }
  const mergeConflict =
    rest.stage === "implementation" &&
    pullRequest?.state === "open" &&
    pullRequest.baseBranch === baseBranch &&
    rest.remoteBranchExists
      ? await git.mergeConflict(`origin/${baseBranch}`, `origin/${rest.branch}`)
      : undefined;
  return {
    kind: "facts",
    facts: {
      ...rest,
      worktree,
      baseBranch,
      ...(specPath === undefined ? {} : { specPath }),
      ...(planPath === undefined ? {} : { planPath }),
      ...(parentPath === undefined
        ? {}
        : { parentSpec: { issue: parent!, path: parentPath } }),
      expectedSpecPath: expectedPath(config.paths.specsDir, "spec"),
      expectedPlanPath: expectedPath(config.paths.plansDir, "plan"),
      ...(pullRequest === undefined ? {} : { pullRequest }),
      ...(mergeConflict === undefined ? {} : { mergeConflict }),
    },
  };
}
