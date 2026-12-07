import type { Repository } from "../host/types.ts";
import { planningGateComment } from "./comments.ts";
import type { Facts } from "./facts.ts";
import type { Phase } from "./phase.ts";
import type { PiSession } from "./pi-supervisor.ts";
import { wrongTarget } from "./pull-request.ts";
import type { ParsedResult } from "./result.ts";

export type OutcomeLabel = "done" | "needsInfo" | "inProgress";
export type Outcome =
  | { kind: "advance" }
  | { kind: "stop"; label: OutcomeLabel; comment: string; warnings: string[] };
export type VerifyInput = {
  chatApproval?: boolean;
  issue: number;
  repository: Pick<Repository, "owner" | "repo">;
  phase: Phase;
  result: ParsedResult;
  session: Pick<PiSession, "exitCode" | "timedOut" | "aborted"> &
    Partial<Pick<PiSession, "signal">>;
  facts: Facts;
  runId: string;
  /** Where the session log is, without an absolute path; see log-reference.ts. */
  logReference: string;
  uncommitted: boolean;
  unpushed: number | "no-remote-branch";
  /** Failed checks of a merge conflict resolution; see merge-conflicts.ts. */
  conflictGaps?: string[];
  /** The reason when the session reached the Stall limit. */
  stallBlock?: string;
  /** A Draft handoff applies: a draft that closes the issue completes it. */
  draftHandoff?: boolean;
};

export function closesIssue(
  body: string,
  issue: number,
  repository: Pick<Repository, "owner" | "repo">,
): boolean {
  const references = body.matchAll(
    new RegExp(
      `\\b(close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\\s+(?:([\\w.-]+\\/[\\w.-]+))?#${issue}(?!\\d)`,
      "gi",
    ),
  );
  const slug = `${repository.owner}/${repository.repo}`.toLowerCase();
  return [...references].some(
    (match) => !match[2] || match[2].toLowerCase() === slug,
  );
}

export const MISSING_RESULT_WARNING =
  "the worker ended without a result block, so Patchmill verified the ready pull request";

/** A normal end without a result block, which the repository facts can decide. */
function missingResultBlock(input: VerifyInput): boolean {
  const { result, session } = input;
  return (
    !result.ok &&
    result.missing === true &&
    session.exitCode === 0 &&
    !session.signal &&
    !session.timedOut &&
    !session.aborted &&
    input.phase === "implementation"
  );
}

function pullRequestGaps(input: VerifyInput): string[] {
  const { facts } = input;
  const pr = facts.pullRequest;
  const missing: string[] = [];
  if (!pr) {
    missing.push("No pull request exists for the branch.");
  } else {
    if (pr.state !== "open")
      missing.push(`The pull request is ${pr.state}, not open.`);
    if (pr.draft && !input.draftHandoff)
      missing.push("The pull request is a draft.");
    if (wrongTarget(pr, facts.baseBranch)) {
      missing.push(
        `The pull request targets ${pr.baseBranch}, not ${facts.baseBranch}.`,
      );
    }
    if (!closesIssue(pr.body, input.issue, input.repository)) {
      missing.push(`The pull request body does not close #${input.issue}.`);
    }
  }
  return missing;
}

/** A clean exit is code 0 without a signal; anything else is abnormal. */
function abnormalExit(session: VerifyInput["session"]): string | undefined {
  if (session.signal)
    return `Pi was stopped by signal ${session.signal} after a done result.`;
  if (session.exitCode === 0) return undefined;
  if (session.exitCode === null)
    return "Pi exited without an exit code after a done result.";
  return `Pi exited with code ${session.exitCode} after a done result.`;
}

/** Points the operator to the session log without an absolute path. */
function logSentence(input: VerifyInput): string {
  return `Run ID: ${input.runId}. The session log is at \`${input.logReference}\` in the checkout that ran Patchmill.`;
}

export function verifyOutcome(input: VerifyInput): Outcome {
  const { result, session, facts } = input;
  const missingBlock = missingResultBlock(input);
  const failures: string[] = [];
  if (input.stallBlock) failures.push(input.stallBlock);
  if (session.timedOut) failures.push("The session timed out.");
  if (session.aborted) failures.push("The session was aborted.");
  if (!result.ok) {
    if (!missingBlock) failures.push(result.reason);
  } else if (
    result.result.status === "done" &&
    !session.timedOut &&
    !session.aborted
  ) {
    const abnormal = abnormalExit(session);
    if (abnormal) failures.push(abnormal);
  }

  let label: OutcomeLabel = "needsInfo";
  let reason: string;
  const warnings: string[] = [];
  if (failures.length > 0) {
    reason = `${failures.join(" ")} ${logSentence(input)}`;
  } else if (result.ok && result.result.status !== "done") {
    reason = `The agent reported ${result.result.status}.`;
  } else if (input.phase === "planning") {
    const missing: string[] = [];
    // After a chat review at the implementation stage Patchmill pushes.
    if (
      !facts.remoteBranchExists &&
      !(input.chatApproval && facts.stage === "implementation")
    )
      missing.push("The remote branch does not exist.");
    if (!facts.specPath) missing.push("The spec path is missing.");
    if (facts.stage !== "spec" && !facts.planPath)
      missing.push("The plan path is missing.");
    if (facts.stage !== "implementation" && !input.chatApproval) {
      if (!facts.pullRequest)
        missing.push("No planning pull request exists for the branch.");
      else {
        if (facts.pullRequest.state === "closed")
          missing.push("The planning pull request is closed, not merged.");
        if (wrongTarget(facts.pullRequest, facts.baseBranch))
          missing.push(
            `The planning pull request targets ${facts.pullRequest.baseBranch}, not ${facts.baseBranch}.`,
          );
      }
    }
    if (
      facts.pullRequest?.state === "open" &&
      closesIssue(facts.pullRequest.body, input.issue, input.repository)
    ) {
      missing.push(
        `The planning pull request must not close #${input.issue}. Replace the closing reference with Refs #${input.issue} before merging it.`,
      );
    }
    if (missing.length > 0) {
      reason = `The claim was not verified. ${missing.join(" ")}`;
    } else if (facts.stage !== "implementation" && !input.chatApproval) {
      label = "inProgress";
      reason = planningGateComment(facts);
    } else {
      return { kind: "advance" };
    }
  } else {
    const missing = [...pullRequestGaps(input), ...(input.conflictGaps ?? [])];
    if (missing.length > 0 && missingBlock && !result.ok) {
      reason = `${result.reason} The repository does not prove completion. ${missing.join(" ")} ${logSentence(input)}`;
    } else if (missing.length > 0) {
      reason = `The claim was not verified. ${missing.join(" ")}`;
    } else {
      label = "done";
      reason = "The pull request was verified.";
      if (missingBlock) warnings.push(MISSING_RESULT_WARNING);
    }
  }

  if (input.uncommitted) warnings.push("uncommitted changes in the worktree");
  if (input.unpushed === "no-remote-branch" || input.unpushed > 0) {
    warnings.push("unpushed commits");
  }
  const summary = result.ok ? result.result.summary : "";
  return {
    kind: "stop",
    label,
    comment: [
      reason,
      summary,
      `Exit code: ${session.exitCode}${session.signal ? ` (signal ${session.signal})` : ""}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    warnings,
  };
}
