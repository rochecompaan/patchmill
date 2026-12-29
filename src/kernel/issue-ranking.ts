import fs from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { PatchmillConfig } from "../config/config.ts";
import { renderSelectionEnvelope } from "./envelope.ts";
import { probeIssueLock } from "./lock.ts";
import { newRunId } from "./names.ts";
import { supervisePi } from "./pi-supervisor.ts";
import { endUsageSource, writeSourceFile } from "./usage-source-file.ts";
import {
  lastProviderFailure,
  providerFailureNotice,
} from "./provider-failure.ts";
import {
  parseOrder,
  settleRanking,
  type RankedIssue,
  type RankingOutcome,
} from "./issue-order.ts";
import type { EligibilityProgress } from "./issue-selection.ts";
import { parseJsonBlock } from "./result.ts";
import type { RunOnceDeps } from "./run-once.ts";
import { durationText } from "./stall-text.ts";
import { rankWithHook } from "./selection-hook.ts";
import type { TrackedIssue } from "./workflow-state.ts";

/** A ranking blocks the Runner, so its Session cap never exceeds this. */
export const SELECTION_LIMIT_MINUTES = 15;

export type RankingDeps = Pick<
  RunOnceDeps,
  "host" | "piCommand" | "repoRoot" | "now" | "usage"
>;

export type RankingInput = {
  /** The eligible issues, oldest first, at least two. */
  eligible: TrackedIssue[];
  /** The absolute path of the Selection skill. */
  skillPath: string;
  config: PatchmillConfig;
  deps: RankingDeps;
  signal?: AbortSignal;
  warn: (message: string) => void;
  /** Writes one progress line about the ranking session. */
  progress?: (line: string) => void;
};

export function selectionTimeoutMs(timeoutMinutes: number | null): number {
  return (
    Math.min(
      timeoutMinutes ?? SELECTION_LIMIT_MINUTES,
      SELECTION_LIMIT_MINUTES,
    ) * 60_000
  );
}

type SessionOutcome = RankingOutcome | { kind: "aborted" };

async function runSession(input: RankingInput): Promise<SessionOutcome> {
  const { config, deps, signal, skillPath } = input;
  let repository;
  try {
    repository = await deps.host.repository();
  } catch (error) {
    return {
      kind: "failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  const runDir = resolve(
    deps.repoRoot,
    config.paths.runsDir,
    "selection",
    newRunId(deps.now()),
  );
  await fs.mkdir(runDir, { recursive: true });
  await writeSourceFile(runDir, { warn: input.warn });
  const promptPath = join(runDir, "prompt.md");
  await fs.writeFile(
    promptPath,
    renderSelectionEnvelope({
      repository,
      provider: config.host.provider,
      skillPath,
      issues: input.eligible,
    }),
  );
  const sessionDir = join(runDir, "sessions", "1");
  const logPath = join(runDir, "session-1.log");
  // A cancel while the prompt was prepared starts no session to report.
  if (signal?.aborted) return { kind: "aborted" };
  const started = deps.now().getTime();
  input.progress?.(
    `Selection: ranking ${input.eligible.length} issues with the skill.`,
  );
  let session: Awaited<ReturnType<typeof supervisePi>>;
  try {
    session = await supervisePi({
      command: deps.piCommand,
      cwd: deps.repoRoot,
      agentDir: resolve(deps.repoRoot, config.pi.agentDir),
      sessionDir,
      skillPath,
      promptPath,
      logPath,
      onOutput: () => {},
      extensionPaths: [],
      timeoutMs: selectionTimeoutMs(config.pi.timeoutMinutes),
      ...(signal ? { signal } : {}),
    });
  } finally {
    await endUsageSource(runDir, {
      ...(deps.usage ? { usage: deps.usage } : {}),
      now: deps.now,
      warn: input.warn,
    });
    input.progress?.(
      `Selection: skill finished after ${durationText(deps.now().getTime() - started)}; log: ${relative(deps.repoRoot, logPath)}`,
    );
  }
  if (session.aborted || signal?.aborted) return { kind: "aborted" };
  if (session.timedOut)
    return { kind: "failed", reason: "the session timed out" };
  if (session.exitCode !== 0) {
    const failure = await lastProviderFailure(sessionDir);
    return {
      kind: "failed",
      reason: failure
        ? providerFailureNotice(failure)
        : `the session exited with code ${session.exitCode}`,
    };
  }
  const parsed = parseJsonBlock(session.stdout, (value) =>
    parseOrder(value, "skill"),
  );
  return parsed.ok
    ? { kind: "ranked", entries: parsed.value }
    : { kind: "failed", reason: parsed.reason };
}

/**
 * The Issue ranking of the Selection skill. Skill failures fall back to oldest
 * first with one warning.
 */
export async function rankEligibleIssues(
  input: RankingInput,
): Promise<RankedIssue[] | "aborted"> {
  if (input.signal?.aborted) return "aborted";
  const outcome = await runSession(input);
  if (outcome.kind === "aborted") return "aborted";
  return settleRanking({
    eligible: input.eligible,
    outcome,
    source: "skill",
    warn: input.warn,
  });
}

/** The deprecation warning for skills.selection, when the project sets it. */
export function selectionSkillWarning(
  config: PatchmillConfig,
): string | undefined {
  if (config.skills.selection === null) return undefined;
  return config.selectionHook === undefined
    ? "skills.selection is deprecated and will be removed in a later release. Use selectionHook instead."
    : "skills.selection is deprecated and ignored, because selectionHook is set. Remove skills.selection.";
}

/** Whether a Selection hook or a Selection skill ranks the issues. */
export function hasIssueRanking(config: PatchmillConfig): boolean {
  return config.selectionHook !== undefined || config.skills.selection !== null;
}

/**
 * The ranking inputs of `selectRunIssue` for a run. The Selection hook wins
 * over the Selection skill. Empty when neither is configured, so selection
 * stays oldest first.
 */
export function rankingInputs(input: {
  config: PatchmillConfig;
  deps: RankingDeps & Pick<RunOnceDeps, "runner">;
  signal?: AbortSignal;
  report: (line: string) => void;
}): {
  rank?: (eligible: TrackedIssue[]) => Promise<RankedIssue[] | "aborted">;
  lockHeld?: (issue: number) => Promise<boolean>;
  progress?: EligibilityProgress;
} {
  const { config, deps, signal, report } = input;
  if (!hasIssueRanking(config)) return {};
  const warn = (message: string) => report(`Warning: ${message}`);
  let started = 0;
  return {
    progress: {
      checking: (candidates) => {
        started = deps.now().getTime();
        report(`Selection: checking ${candidates} candidate issues.`);
      },
      checked: (eligible, candidates) =>
        report(
          `Selection: ${eligible} of ${candidates} eligible after ${durationText(deps.now().getTime() - started)}.`,
        ),
    },
    rank: (eligible) => {
      const shared = { eligible, warn, ...(signal ? { signal } : {}) };
      const hook = config.selectionHook;
      if (hook === undefined)
        return rankEligibleIssues({
          ...shared,
          skillPath: resolve(deps.repoRoot, config.skills.selection!),
          config,
          deps,
          progress: report,
        });
      report(`Selection: ranking ${eligible.length} issues with ${hook}.`);
      return rankWithHook({
        ...shared,
        hook,
        repoRoot: deps.repoRoot,
        runner: deps.runner,
        host: deps.host,
      });
    },
    lockHeld: (issue) =>
      probeIssueLock(
        join(
          resolve(deps.repoRoot, config.paths.runsDir, `issue-${issue}`),
          "lock",
        ),
      ),
  };
}
