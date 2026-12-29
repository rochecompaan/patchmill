import type { PatchmillConfig } from "../config/config.ts";
import { passFactsReader } from "./facts.ts";
import { hasIssueRanking, rankingInputs } from "./issue-ranking.ts";
import { selectRunIssue } from "./issue-selection.ts";
import { sweepMergedIssues } from "./merged-cleanup-sweep.ts";
import type { RunOnceDeps } from "./run-once.ts";

export type InteractiveStart =
  | { kind: "ready"; issue: number }
  | { kind: "refused"; reason: string }
  | { kind: "none" }
  | { kind: "cancelled" };

/**
 * The checks that come before an interactive Issue run, in the terminal
 * console and in a Web session: sweep merged issues, sync, then select.
 */
export async function prepareInteractiveRun(input: {
  config: PatchmillConfig;
  deps: RunOnceDeps;
  issue?: number;
  report: (line: string) => void;
  signal?: AbortSignal;
  sweep?: typeof sweepMergedIssues;
}): Promise<InteractiveStart> {
  const { config, deps, report, signal } = input;
  await (input.sweep ?? sweepMergedIssues)({
    ...deps,
    config,
    report,
    ...(signal ? { signal } : {}),
  });
  if (signal?.aborted) return { kind: "cancelled" };
  await deps.workflow.sync(input.issue);
  const selection = await selectRunIssue({
    host: deps.host,
    workflow: deps.workflow,
    ...(input.issue !== undefined ? { issue: input.issue } : {}),
    readFacts: passFactsReader({ ...deps, config }),
    warn: (issue, message) => report(`Warning: Issue #${issue}: ${message}`),
    warnPass: (message) => report(`Warning: Selection: ${message}`),
    ...rankingInputs({ config, deps, ...(signal ? { signal } : {}), report }),
  });
  // A cancel during selection wins, even when selection found an issue.
  if (signal?.aborted) return { kind: "cancelled" };
  if (selection.kind === "refused")
    return { kind: "refused", reason: selection.reason };
  if (selection.kind === "none") return { kind: "none" };
  if (hasIssueRanking(config) && input.issue === undefined)
    report(`Selected issue #${selection.issue.number}: ${selection.reason}`);
  return { kind: "ready", issue: selection.issue.number };
}
