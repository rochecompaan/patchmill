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
import type { EligibilityProgress } from "./issue-selection.ts";
import { parseJsonBlock } from "./result.ts";
import type { RunOnceDeps } from "./run-once.ts";
import { durationText } from "./stall-text.ts";
import type { TrackedIssue } from "./workflow-state.ts";

/** One eligible issue in its final Issue ranking position. */
export type RankedIssue = { issue: TrackedIssue; reason: string };

/** A ranking blocks the Runner, so its Session cap never exceeds this. */
export const SELECTION_LIMIT_MINUTES = 15;

export const NOT_RANKED_REASON = "not ranked; oldest first";
export const FALLBACK_REASON = "oldest first (selection skill failed)";
export const IN_PROGRESS_PREFIX = "In Progress before Ready work; ";
const REASON_LIMIT = 200;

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

type Entry = { issue: number; reason: string };

export function selectionTimeoutMs(timeoutMinutes: number | null): number {
  return (
    Math.min(
      timeoutMinutes ?? SELECTION_LIMIT_MINUTES,
      SELECTION_LIMIT_MINUTES,
    ) * 60_000
  );
}

function validateOrder(value: unknown): Entry[] | string {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return "result is not a JSON object";
  const order = (value as Record<string, unknown>).order;
  if (!Array.isArray(order)) return "order is not an array";
  const entries: Entry[] = [];
  for (const [index, item] of order.entries()) {
    if (item === null || typeof item !== "object" || Array.isArray(item))
      return `order[${index}] is not an object`;
    const { issue, reason } = item as Record<string, unknown>;
    if (typeof issue !== "number" || !Number.isInteger(issue))
      return `order[${index}].issue is not an integer`;
    if (typeof reason !== "string" || reason.trim() === "")
      return `order[${index}].reason is not a non-empty string`;
    entries.push({ issue, reason: reason.trim().slice(0, REASON_LIMIT) });
  }
  return entries;
}

/** Moves In Progress issues before Ready ones; each group keeps its order. */
function inProgressFirst(ranked: RankedIssue[]): RankedIssue[] {
  const result: RankedIssue[] = [];
  const ready: RankedIssue[] = [];
  for (const entry of ranked) {
    if (entry.issue.status !== "inProgress") {
      ready.push(entry);
      continue;
    }
    // It moved when a Ready issue was ranked before it.
    result.push(
      ready.length
        ? { ...entry, reason: IN_PROGRESS_PREFIX + entry.reason }
        : entry,
    );
  }
  return [...result, ...ready];
}

type SessionOutcome =
  | { kind: "aborted" }
  | { kind: "failed"; reason: string }
  | { kind: "ranked"; entries: Entry[] };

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
  const parsed = parseJsonBlock(session.stdout, validateOrder);
  return parsed.ok
    ? { kind: "ranked", entries: parsed.value }
    : { kind: "failed", reason: parsed.reason };
}

/**
 * The Issue ranking: every eligible issue once, in final order, with its
 * reason. Skill failures fall back to oldest first with one warning.
 */
export async function rankEligibleIssues(
  input: RankingInput,
): Promise<RankedIssue[] | "aborted"> {
  if (input.signal?.aborted) return "aborted";
  const outcome = await runSession(input);
  if (outcome.kind === "aborted") return "aborted";
  const fallback = (reason: string) => {
    input.warn(`Selection skill failed: ${reason}; using oldest first.`);
    return inProgressFirst(
      input.eligible.map((issue) => ({ issue, reason: FALLBACK_REASON })),
    );
  };
  if (outcome.kind === "failed") return fallback(outcome.reason);

  const byNumber = new Map(input.eligible.map((i) => [i.number, i]));
  const ranked: RankedIssue[] = [];
  const dropped: number[] = [];
  for (const entry of outcome.entries) {
    const issue = byNumber.get(entry.issue);
    if (!issue || ranked.some((r) => r.issue.number === entry.issue)) {
      dropped.push(entry.issue);
      continue;
    }
    ranked.push({ issue, reason: entry.reason });
  }
  if (!ranked.length) return fallback("the result ranks no eligible issue");
  if (dropped.length)
    input.warn(
      `Selection skill ranked unknown or repeated issues: ${dropped.map((n) => `#${n}`).join(", ")}; ignoring them.`,
    );
  for (const issue of input.eligible)
    if (!ranked.some((r) => r.issue.number === issue.number))
      ranked.push({ issue, reason: NOT_RANKED_REASON });
  return inProgressFirst(ranked);
}

/**
 * The `rank` and `lockHeld` inputs of `selectRunIssue` for a run. Empty when
 * no Selection skill is configured, so selection stays oldest first.
 */
export function rankingInputs(input: {
  config: PatchmillConfig;
  deps: RankingDeps;
  signal?: AbortSignal;
  report: (line: string) => void;
}): {
  rank?: (eligible: TrackedIssue[]) => Promise<RankedIssue[] | "aborted">;
  lockHeld?: (issue: number) => Promise<boolean>;
  progress?: EligibilityProgress;
} {
  const { config, deps, signal, report } = input;
  if (config.skills.selection === null) return {};
  const skillPath = resolve(deps.repoRoot, config.skills.selection);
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
    rank: (eligible) =>
      rankEligibleIssues({
        eligible,
        skillPath,
        config,
        deps,
        ...(signal ? { signal } : {}),
        warn: (message) => report(`Warning: ${message}`),
        progress: report,
      }),
    lockHeld: (issue) =>
      probeIssueLock(
        join(
          resolve(deps.repoRoot, config.paths.runsDir, `issue-${issue}`),
          "lock",
        ),
      ),
  };
}
