import fs from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { trustedAuthors, type PatchmillConfig } from "../config/config.ts";
import type { ParsedResult } from "./result.ts";
import type { PiSession } from "./pi-supervisor.ts";
import type { Issue } from "../host/types.ts";
import type { RunOnceDeps } from "./run-once.ts";
import { derivePhase, type Phase } from "./phase.ts";
import { renderRunEnvelope } from "./envelope.ts";
import { resolvePhaseSkill } from "./phase-skill.ts";
import type { HumanChannel } from "./human-channel.ts";
import {
  rpcModeLauncher,
  type PhaseLaunch,
  type PhaseLauncher,
  type PhaseRun,
} from "./launch.ts";
import { closesIssue, type Outcome, type OutcomeLabel } from "./verify.ts";
import type { Facts } from "./facts.ts";
import { parsePlanningBranch } from "./names.ts";
import { approvalLine } from "./approval.ts";
import { designApproved, type SessionRecord } from "./design-approval.ts";
import { planningGateComment } from "./comments.ts";
import { readStallBlock } from "./stall-block.ts";
import { provisionSubagentLimits } from "../pi/subagent-limits.ts";
import { provisionReviewerAgent } from "../cli/commands/init/agent-dir.ts";
import {
  commandLimits,
  commandLimitsEnv,
} from "../pi/command-timeout-extension.ts";
import type { WorktreeSetup } from "./worktree-setup.ts";

export function gateWaitReason(facts: Facts): string {
  if (facts.stage === "spec") return "Merge the spec PR";
  if (facts.stage === "plan") return "Merge the plan PR";
  return "Merge the planning PR";
}

export async function continueGate(
  facts: Facts,
  human?: HumanChannel,
  onWait?: () => void | Promise<void>,
): Promise<boolean> {
  if (human) await onWait?.();
  return (
    !!human &&
    (await human.awaitContinue({
      kind: "gate",
      message:
        facts.stage === "implementation"
          ? planningGateComment(facts)
          : `${planningGateComment(facts)}\n\n${approvalLine(facts.stage, facts.approvals)}`,
    })) === "continue"
  );
}

/** Keep channel methods bound to their owner (Console channels hold state). */
export function launchPhase(
  launch: PhaseLaunch,
  fallback: PhaseLauncher,
  human?: HumanChannel,
  feedback?: string,
  guidance?: string,
): Promise<PhaseRun> {
  if (!human) return fallback(launch);
  if (guidance !== undefined)
    return human.resumeImplementation(launch, guidance);
  return launch.phase === "planning"
    ? human.runPlanning(launch, feedback)
    : human.runImplementation(launch);
}

export function phaseDecision(
  facts: Facts,
  feedback?: string,
  resuming = false,
) {
  if (resuming)
    return { kind: "phase" as const, phase: "implementation" as const };
  if (feedback !== undefined)
    return { kind: "phase" as const, phase: "planning" as const };
  return derivePhase(facts);
}

export function planningStopSummary(
  summary: string,
  before: Facts,
  after: Facts,
): string {
  if (!after.specPath)
    return `${summary}\nExpected artifact: ${after.expectedSpecPath}`;
  if (before.stage !== "spec" && !after.planPath)
    return `${summary}\nExpected artifact: ${after.expectedPlanPath}`;
  return summary;
}

export function planningFeedback(
  phase: PhaseLaunch["phase"],
  run: PhaseRun,
  verified: Outcome,
  human?: HumanChannel,
): string | undefined {
  if (
    human &&
    phase === "planning" &&
    !run.session.aborted &&
    verified.kind === "stop" &&
    verified.label === "needsInfo"
  )
    return verified.comment;
  return undefined;
}

/** Preserve the non-interactive stop explanation before considering a gate wait. */
export function derivedStop(
  facts: Facts,
  issue: number,
  repository: Pick<import("../host/types.ts").Repository, "owner" | "repo">,
  initialLabel: OutcomeLabel,
): { label: OutcomeLabel; summary: string } {
  let label = initialLabel;
  let summary =
    label === "done"
      ? "The pull request is merged."
      : planningGateComment(facts);
  const closing =
    facts.pullRequest && closesIssue(facts.pullRequest.body, issue, repository);
  if (label === "done" && !closing) {
    label = "needsInfo";
    summary = `The merged pull request does not close issue #${issue}; it cannot prove implementation completion.`;
  } else if (facts.stage !== "implementation" && closing) {
    label = "needsInfo";
    summary = `The planning pull request would close issue #${issue}. Replace its closing reference with Refs #${issue} before merging it.`;
  }
  return { label, summary };
}

/** Only a successful unattended needs-input stop requires an upstream question. */
export function workerQuestion(input: {
  status: OutcomeLabel;
  human: boolean;
  session: Pick<PiSession, "aborted" | "timedOut">;
  result: ParsedResult;
}): string | undefined {
  const { status, human, session, result } = input;
  return status === "needsInfo" &&
    !human &&
    !session.aborted &&
    !session.timedOut &&
    result.ok &&
    result.result.status === "needs-input"
    ? result.result.summary
    : undefined;
}

/** Prepare the on-disk prompt shared by interactive and print launchers. */
export async function preparePhasePrompt(
  config: PatchmillConfig,
  deps: Pick<
    RunOnceDeps,
    "host" | "repoRoot" | "piCommand" | "extensionPaths" | "human"
  >,
  runDir: string,
  issue: Issue,
  phase: Phase,
  facts: Facts,
  sessionNumber: number,
  signal?: AbortSignal,
  conflictResolution?: boolean,
  worktreeSetup?: WorktreeSetup,
  sessions: readonly SessionRecord[] = [],
) {
  const { host, repoRoot } = deps;
  const skill = resolvePhaseSkill(config, repoRoot, phase);
  const promptPath = join(runDir, "prompt.md");
  const limits = commandLimits(config.pi);
  // An unattended planning or implementation session gets the Stall policy.
  const stallPolicy = !deps.human;
  const stallStop =
    stallPolicy &&
    (config.pi.stallStopMinutes > 0 ||
      limits.defaultSeconds > 0 ||
      limits.maxSeconds > 0)
      ? { minutes: config.pi.stallStopMinutes, maxStalls: config.pi.maxStalls }
      : undefined;
  const previousStalls = await readStallBlock(dirname(runDir));
  const envelope = renderRunEnvelope({
    repository: await host.repository(),
    issue,
    phase,
    facts,
    skill,
    interactive: !!deps.human,
    draftPullRequests: config.draftPullRequests,
    systemDesignPageLabel: config.labels.includeSystemDesignPage,
    ...(conflictResolution ? { conflictResolution } : {}),
    timeoutMinutes: config.pi.timeoutMinutes,
    commandLimits: limits,
    ...(stallStop ? { stallStop } : {}),
    ...(previousStalls ? { previousStalls } : {}),
    ...(worktreeSetup ? { worktreeSetup } : {}),
    ...(phase === "implementation"
      ? {
          review: {
            maxRounds: config.review.maxRounds,
            designApproved: await designApproved({
              approvals: facts.approvals,
              issueDir: dirname(runDir),
              sessions,
            }),
          },
        }
      : {}),
    trusted: trustedAuthors(config, (await host.checkCli()).login),
  });
  await fs.writeFile(promptPath, envelope);
  // Children follow the Session cap, also when init or the Console never ran.
  await provisionSubagentLimits(
    resolve(repoRoot, config.pi.agentDir),
    config.pi.timeoutMinutes,
  );
  await provisionReviewerAgent(
    repoRoot,
    config.pi.agentDir,
    config.pi.timeoutMinutes,
  );
  const launcher = rpcModeLauncher({
    command: deps.piCommand,
    agentDir: resolve(repoRoot, config.pi.agentDir),
    extensionPaths: deps.extensionPaths,
    env: commandLimitsEnv(limits),
    ...(stallPolicy
      ? {
          stall: {
            limits: {
              stopAfterMs: config.pi.stallStopMinutes * 60_000,
              maxStalls: config.pi.maxStalls,
              command: limits,
            },
            phase,
          },
        }
      : {}),
  });
  const launch: PhaseLaunch = {
    phase,
    ...(deps.human && phase === "planning"
      ? {
          planningReview: {
            issue: { number: issue.number, title: issue.title },
            stage: facts.stage,
            branch: facts.branch,
            specsDir: config.paths.specsDir,
            plansDir: config.paths.plansDir,
            ...(facts.parentSpec ? { parentSpec: facts.parentSpec } : {}),
            ...(facts.stage === "plan" &&
            parsePlanningBranch(issue.number, facts.branch)?.stage !==
              facts.stage
              ? { earlierStage: "spec" as const }
              : {}),
          },
          planningGate: {
            required: facts.stage !== "implementation",
            pullRequest:
              facts.stage !== "implementation" &&
              parsePlanningBranch(issue.number, facts.branch)?.stage ===
                facts.stage,
            ...(config.draftPullRequests.planning ? { draftFirst: true } : {}),
          },
        }
      : {}),
    envelope,
    worktree: facts.worktree,
    sessionDir: join(runDir, "sessions", String(sessionNumber)),
    skillPath: skill.path,
    promptPath,
    logPath: join(runDir, `session-${sessionNumber}.log`),
    aggregateLogPath: join(runDir, "pi.log"),
    ...(config.pi.timeoutMinutes !== null
      ? { timeoutMs: config.pi.timeoutMinutes * 60_000 }
      : {}),
    ...(signal ? { signal } : {}),
  };
  return { launch, launcher };
}

/** Only a completed needs-input implementation can be resumed upstream. */
export async function workerGuidance(
  phase: Phase,
  run: PhaseRun,
  verified: Outcome,
  deps: Pick<RunOnceDeps, "human">,
  onBlocked: () => void | Promise<void>,
  onWaitEnd?: () => void | Promise<void>,
): Promise<string | undefined> {
  const { human } = deps;
  if (
    !human ||
    phase !== "implementation" ||
    verified.kind !== "stop" ||
    !run.result.ok ||
    run.result.result.status !== "needs-input" ||
    run.session.aborted ||
    run.session.timedOut
  )
    return undefined;
  await onBlocked();
  try {
    const answer = await human.awaitGuidance(run.result.result.summary);
    if (answer.kind === "quit") return undefined;
    return answer.text;
  } finally {
    await onWaitEnd?.();
  }
}
