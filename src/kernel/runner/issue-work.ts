import type { CommandRunner } from "../../process/command.ts";
import { cleanupGit, readCleanupWorktrees } from "../cleanup-workspaces.ts";
import { errorMessage } from "../errors.ts";
import type { KernelGit } from "../git.ts";
import { isIssueBranch } from "../names.ts";

/**
 * True when work on the issue started in this checkout: a local branch, a
 * remote-tracking branch, or a worktree on an issue branch. A failed fetch
 * counts as work started, which keeps the assignment.
 */
export async function hasIssueWork(input: {
  git: Pick<KernelGit, "fetch" | "remoteBranches">;
  runner: CommandRunner;
  repoRoot: string;
  issue: number;
  report?: (line: string) => void;
}): Promise<boolean> {
  try {
    await input.git.fetch();
  } catch (error) {
    input.report?.(
      `Cannot fetch origin to check issue #${input.issue} for work: ${errorMessage(error)}`,
    );
    return true;
  }
  if ((await input.git.remoteBranches(input.issue)).length > 0) return true;
  const git = cleanupGit(input.runner, input.repoRoot);
  const heads = (
    await git(["for-each-ref", "--format=%(refname:short)", "refs/heads"])
  )
    .split("\n")
    .filter(Boolean);
  if (heads.some((branch) => isIssueBranch(input.issue, branch))) return true;
  return (await readCleanupWorktrees(git)).some(
    (worktree) =>
      worktree.branch !== undefined &&
      isIssueBranch(input.issue, worktree.branch),
  );
}
