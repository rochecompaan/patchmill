import fs from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  trustedAuthors,
  type LabelsConfig,
  type PatchmillConfig,
} from "../config/config.ts";
import type { Issue, PullRequest } from "../host/types.ts";
import type { RunOnceDeps } from "./run-once.ts";
import { closesDependencyLoop } from "./dependency-loop.ts";
import { renderTriageEnvelope } from "./envelope.ts";
import { stateTrackingMode } from "./state-tracking-mode.ts";
import { newRunId } from "./names.ts";
import { endUsageSource, writeSourceFile } from "./usage-source-file.ts";
import { supervisePi } from "./pi-supervisor.ts";
import {
  lastProviderFailure,
  providerFailureNotice,
} from "./provider-failure.ts";
import { linkedPullRequests } from "./pull-request.ts";
import { parseJsonBlock } from "./result.ts";
import type { TrackedIssue } from "./workflow-state.ts";
import type { WorkflowStatus } from "./workflow-state.ts";

/** The Session cap of a triage session without a configured one. */
export const TRIAGE_BACKSTOP_MINUTES = 90;

/** Triage has no Stall policy, so it keeps a backstop when no cap is set. */
export function triageTimeoutMs(timeoutMinutes: number | null): number {
  return (timeoutMinutes ?? TRIAGE_BACKSTOP_MINUTES) * 60_000;
}

export type TriageResult = {
  status: WorkflowStatus;
  comment: string;
  blockedBy: number[];
};
export type TriageDeps = Pick<
  RunOnceDeps,
  "workflow" | "host" | "piCommand" | "repoRoot" | "now" | "output" | "usage"
>;
export type TriageProgressEvent =
  | { type: "selected"; total: number }
  | {
      type: "started";
      issue: Pick<Issue, "number" | "title" | "url">;
      logPath: string;
    }
  | {
      type: "triaged";
      previousStatus: TrackedIssue["status"];
      finalStatus: TrackedIssue["status"];
      comment: string;
      commentKind: "preview" | "posted" | "recorded" | "asked";
      blockedBy: number[];
      applied: boolean;
      completed: number;
      total: number;
    };
export type TriageOptions = {
  issue?: number;
  dryRun?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: TriageProgressEvent) => void;
  /**
   * Called before each write: a dependency link, or a status record (which
   * also posts any question). A throw stops triage before that write, and
   * `runTriage` rejects with the same error.
   */
  beforeWrite?: () => Promise<void>;
};

/** Carries a pre-write check failure past the per-issue error handler. */
class TriageStopped extends Error {
  constructor(cause: unknown) {
    super("Triage stopped by its pre-write check.", { cause });
    this.name = "TriageStopped";
  }
}

export function hasReply(issue: TrackedIssue, trusted: string[]): boolean {
  const latest = issue.comments.reduce<
    TrackedIssue["comments"][number] | undefined
  >(
    (last, comment) =>
      !last || Date.parse(comment.createdAt) >= Date.parse(last.createdAt)
        ? comment
        : last,
    undefined,
  );
  return (
    latest !== undefined &&
    trusted.includes(latest.author) &&
    !latest.fromPatchmill &&
    (issue.statusSince === undefined ||
      Date.parse(latest.createdAt) > Date.parse(issue.statusSince))
  );
}

export function selectTriageCandidates(
  issues: TrackedIssue[],
  trusted: string[],
): TrackedIssue[] {
  return issues.filter(
    (issue) =>
      issue.state === "open" &&
      (issue.status === "untriaged" ||
        (issue.status === "needsInfo" && hasReply(issue, trusted))),
  );
}

function validateResult(
  value: unknown,
  labels: LabelsConfig,
  issue: number,
): TriageResult | string {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return "result must be an object";
  const result = value as Record<string, unknown>;
  if (
    Object.keys(result).some(
      (key) => !["label", "comment", "blockedBy"].includes(key),
    )
  )
    return "unexpected result field";
  const status = (["ready", "unsuitable", "needsInfo"] as const).find(
    (status) => labels[status] === result.label,
  );
  if (status === undefined) return "label must be a configured triage outcome";
  if (typeof result.comment !== "string") return "comment must be a string";
  if (
    !Array.isArray(result.blockedBy) ||
    result.blockedBy.some(
      (number) =>
        !Number.isSafeInteger(number) || number <= 0 || number === issue,
    ) ||
    new Set(result.blockedBy).size !== result.blockedBy.length
  )
    return "blockedBy must contain distinct positive issue numbers other than the target";
  if (result.blockedBy.length && status !== "ready")
    return "only a ready result can propose blockers";
  return {
    status,
    comment: result.comment,
    blockedBy: result.blockedBy,
  };
}

/**
 * The candidates without a Linked pull request. It warns for each skipped one,
 * and reads pull requests only when there is a candidate.
 */
async function withoutLinkedPullRequests(
  host: TriageDeps["host"],
  candidates: number[],
  warn: (issue: number, message: string) => void,
): Promise<number[]> {
  if (!candidates.length) return [];
  let pullRequests: PullRequest[];
  let pushRepository: string;
  try {
    [pullRequests, pushRepository] = await Promise.all([
      host.listOpenPullRequests(),
      host.pushRepository(),
    ]);
  } catch (error) {
    throw new Error(
      `Cannot read open pull requests: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return candidates.filter((issue) => {
    const linked = linkedPullRequests(issue, pullRequests, pushRepository);
    if (!linked.length) return true;
    const list = linked.map((pr) => `#${pr.number} ${pr.url}`).join(", ");
    warn(
      issue,
      linked.length === 1
        ? `open pull request is linked: ${list}; skipping.`
        : `open pull requests are linked: ${list}; skipping.`,
    );
    return false;
  });
}

/**
 * The first new blocker that would close a dependency loop, or a read error.
 * Every blocker is checked before the first write for the issue.
 */
async function firstLoopBlocker(
  host: TriageDeps["host"],
  issue: number,
  blockedBy: number[],
  repository: string,
): Promise<{ blocker: number } | { error: string } | undefined> {
  for (const blocker of blockedBy) {
    try {
      if (
        await closesDependencyLoop({
          issue,
          blocker,
          repository,
          listDependencies: (n) => host.listIssueDependencies(n),
        })
      )
        return { blocker };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
  return undefined;
}

export async function runTriage(
  config: PatchmillConfig,
  deps: TriageDeps,
  options: TriageOptions,
): Promise<Array<{ issue: number; status: WorkflowStatus; applied: boolean }>> {
  const { host, repoRoot, output } = deps;
  const workflow = deps.workflow;
  await workflow.sync(options.issue);
  const trusted = trustedAuthors(config, (await host.checkCli()).login);
  const warn = (issue: number, message: string) =>
    output.stderr(`Warning: Issue #${issue}: ${message}`);
  const usageWarn = (message: string) => output.stderr(`Warning: ${message}`);
  const guard = async () => {
    try {
      await options.beforeWrite?.();
    } catch (error) {
      throw new TriageStopped(error);
    }
  };
  const candidates: number[] = [];
  if (options.issue !== undefined) candidates.push(options.issue);
  else {
    for (const listed of await workflow.openIssues()) {
      if (options.signal?.aborted) break;
      try {
        // List responses may omit comments; needsInfo eligibility requires them.
        const issue =
          listed.status === "needsInfo"
            ? await workflow.issue(listed.number)
            : listed;
        if (selectTriageCandidates([issue], trusted).length)
          candidates.push(issue.number);
      } catch (error) {
        warn(
          listed.number,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }
  const kept = await withoutLinkedPullRequests(host, candidates, warn);
  options.onProgress?.({ type: "selected", total: kept.length });
  const outcomes: Array<{
    issue: number;
    status: WorkflowStatus;
    applied: boolean;
  }> = [];
  for (const number of kept.sort((a, b) => a - b)) {
    if (options.signal?.aborted) break;
    try {
      const issue = await workflow.issue(number);
      if (
        options.issue === undefined &&
        !selectTriageCandidates([issue], trusted).length
      )
        continue;
      const dependencies = await host.listIssueDependencies(number);
      const repository = await host.repository();
      const runDir = resolve(
        repoRoot,
        config.paths.runsDir,
        "triage",
        newRunId(deps.now()),
      );
      await fs.mkdir(runDir, { recursive: true });
      await writeSourceFile(runDir, { issue: number, warn: usageWarn });
      const promptPath = join(runDir, "prompt.md");
      const skill = {
        name: "triage",
        path: resolve(repoRoot, config.skills.triage),
      };
      await fs.writeFile(
        promptPath,
        renderTriageEnvelope({
          repository,
          dependencies,
          issue,
          skill,
          labels: config.labels,
          trusted,
        }),
      );
      const logPath = join(runDir, "session-1.log");
      const sessionDir = join(runDir, "sessions", "1");
      options.onProgress?.({ type: "started", issue, logPath });
      let session: Awaited<ReturnType<typeof supervisePi>>;
      try {
        session = await supervisePi({
          command: deps.piCommand,
          cwd: repoRoot,
          agentDir: resolve(repoRoot, config.pi.agentDir),
          sessionDir,
          skillPath: skill.path,
          promptPath,
          logPath,
          // Keep raw model output in the session log, not in the CLI display.
          onOutput: () => {},
          extensionPaths: [],
          timeoutMs: triageTimeoutMs(config.pi.timeoutMinutes),
          ...(options.signal ? { signal: options.signal } : {}),
        });
      } finally {
        await endUsageSource(runDir, {
          ...(deps.usage ? { usage: deps.usage } : {}),
          now: deps.now,
          warn: usageWarn,
        });
      }
      const interrupted =
        session.aborted || options.signal?.aborted || session.timedOut;
      if (interrupted || session.exitCode !== 0) {
        const failure = interrupted
          ? undefined
          : await lastProviderFailure(sessionDir);
        warn(
          number,
          failure
            ? `${providerFailureNotice(failure)} Skipping.`
            : "Pi session failed, timed out, or was cancelled; skipping.",
        );
        continue;
      }
      const parsed = parseJsonBlock(session.stdout, (value) =>
        validateResult(value, config.labels, number),
      );
      if (!parsed.ok) {
        warn(number, `${parsed.reason}; skipping.`);
        continue;
      }
      const { status, comment } = parsed.value;
      const slug = `${repository.owner}/${repository.repo}`.toLowerCase();
      const blockedBy = parsed.value.blockedBy.filter(
        (blocker) =>
          !dependencies.some(
            (dependency) =>
              dependency.number === blocker &&
              dependency.repository.toLowerCase() === slug,
          ),
      );
      const loop = await firstLoopBlocker(host, number, blockedBy, slug);
      if (loop !== undefined) {
        warn(
          number,
          "error" in loop
            ? `cannot check blockers for a dependency loop: ${loop.error}; skipping.`
            : `blocker #${loop.blocker} would close a dependency loop; skipping.`,
        );
        continue;
      }
      const asked = status === "needsInfo" && comment !== "";
      if (!options.dryRun) {
        for (const [index, blocker] of blockedBy.entries()) {
          await guard();
          try {
            await host.addIssueDependency(number, blocker);
          } catch (error) {
            throw new Error(
              `Cannot add blockers ${blockedBy
                .slice(index)
                .map((n) => `#${n}`)
                .join(
                  ", ",
                )}: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
        }
        await guard();
        const warnings = await workflow.setStatus(number, {
          status,
          ...(comment ? { summary: comment } : {}),
          ...(asked ? { question: comment } : {}),
        });
        for (const warning of warnings) warn(number, warning);
      }
      outcomes.push({ issue: number, status, applied: !options.dryRun });
      options.onProgress?.({
        type: "triaged",
        previousStatus: issue.status,
        finalStatus: status,
        comment,
        commentKind: options.dryRun
          ? "preview"
          : stateTrackingMode(config).triagePostsComments
            ? "posted"
            : asked
              ? "asked"
              : "recorded",
        blockedBy,
        applied: !options.dryRun,
        completed: outcomes.length,
        total: kept.length,
      });
    } catch (error) {
      if (error instanceof TriageStopped) throw error.cause;
      warn(number, error instanceof Error ? error.message : String(error));
    }
  }
  return outcomes;
}
