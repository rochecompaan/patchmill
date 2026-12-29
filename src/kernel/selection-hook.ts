import fs from "node:fs/promises";
import { extname, resolve } from "node:path";
import type { Host, Milestone } from "../host/types.ts";
import type { CommandRunner } from "../process/command.ts";
import { errorMessage } from "./errors.ts";
import {
  ORDER_TEXT_LIMIT,
  parseOrder,
  settleRanking,
  type OrderEntry,
  type RankedIssue,
  type RankingOutcome,
} from "./issue-order.ts";
import type { TrackedIssue } from "./workflow-state.ts";

export const SELECTION_HOOK_TIMEOUT_MS = 60_000;
/** The most characters that Patchmill keeps of each output stream. */
export const SELECTION_HOOK_OUTPUT_LIMIT = 10_000_000;
const NODE_EXTENSIONS = [".js", ".mjs", ".cjs"];
/** The most characters of an error text in a warning. */
const CAUSE_LIMIT = 300;

type HookInput = {
  /** Oldest first. */
  eligible: TrackedIssue[];
  /** The script path from the configuration. */
  hook: string;
  /** The main checkout. The script path resolves from it and runs in it. */
  repoRoot: string;
  runner: CommandRunner;
  host: Pick<Host, "listOpenIssues">;
  signal?: AbortSignal;
  timeoutMs?: number;
  warn: (message: string) => void;
};

/**
 * The Issue ranking of the Selection hook. A hook failure falls back to oldest
 * first with one warning. It writes no files and needs no run, so any caller
 * can use it.
 */
export async function rankWithHook(
  input: HookInput,
): Promise<RankedIssue[] | "aborted"> {
  if (input.signal?.aborted) return "aborted";
  if (!input.eligible.length) return [];
  const outcome = await runHook(input);
  // A stop request ends the script, so its result says nothing.
  if (input.signal?.aborted) return "aborted";
  return settleRanking({
    eligible: input.eligible,
    outcome,
    source: "hook",
    warn: input.warn,
  });
}

async function runHook(input: HookInput): Promise<RankingOutcome> {
  const { eligible, hook, repoRoot, runner, signal } = input;
  const failed = (reason: string): RankingOutcome => ({
    kind: "failed",
    reason,
  });
  const script = resolve(repoRoot, hook);
  const file = await fs.stat(script).catch(() => undefined);
  if (!file?.isFile()) return failed(`script not found: ${hook}`);

  let milestones: Map<number, Milestone | null>;
  try {
    milestones = await readMilestones(input);
  } catch (error) {
    return failed(`could not read milestones: ${causeText(error)}`);
  }
  if (signal?.aborted) return failed("stopped");

  const timeoutMs = input.timeoutMs ?? SELECTION_HOOK_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const [command, args] = NODE_EXTENSIONS.includes(extname(script))
    ? [process.execPath, [script]]
    : ["bash", ["--", script]];
  const result = await runner(command, args, {
    cwd: repoRoot,
    stdin: JSON.stringify({
      issues: eligible.map(({ number, title, status, labels, createdAt }) => ({
        number,
        title,
        status,
        labels,
        createdAt,
        milestone: milestones.get(number) ?? null,
      })),
    }),
    processGroup: true,
    outputLimit: SELECTION_HOOK_OUTPUT_LIMIT,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  // The runner reports a kill as -1; a script that exited keeps its result.
  if (result.code === -1 && timeout.aborted)
    return failed(`timed out after ${timeoutMs / 1000} seconds`);
  if (result.code !== 0) {
    const stderr = causeText(result.stderr);
    return failed(`exit code ${result.code}${stderr && `: ${stderr}`}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    return failed("the output is not valid JSON");
  }
  const entries = parseHookOrder(value);
  return typeof entries === "string"
    ? failed(entries)
    : { kind: "ranked", entries };
}

/**
 * The milestone of each eligible issue. A stored issue copy does not report
 * one, so the open issue list supplies it.
 */
async function readMilestones(
  input: HookInput,
): Promise<Map<number, Milestone | null>> {
  const { eligible, host } = input;
  const source = eligible.some((issue) => issue.milestone === undefined)
    ? [...(await host.listOpenIssues()), ...eligible]
    : eligible;
  return new Map(
    source.flatMap(({ number, milestone }) =>
      milestone === undefined ? [] : [[number, milestone] as const],
    ),
  );
}

/** `parseOrder` for the output of a hook: with groups, and with clean text. */
function parseHookOrder(value: unknown): OrderEntry[] | string {
  const order = (value as { order?: unknown } | null)?.order;
  // A reason that has only control characters must count as empty.
  const entries = parseOrder(
    Array.isArray(order) ? { order: order.map(cleanReason) } : value,
  );
  if (typeof entries === "string") return entries;
  const result: OrderEntry[] = [];
  for (const [index, entry] of entries.entries()) {
    const group: unknown = (order as { group?: unknown }[])[index]!.group;
    if (group !== undefined && group !== null && typeof group !== "string")
      return `order[${index}].group is not a string or null`;
    const text = oneLine(group ?? "").slice(0, ORDER_TEXT_LIMIT);
    result.push(text ? { ...entry, group: text } : entry);
  }
  return result;
}

function cleanReason(item: unknown): unknown {
  const reason = (item as { reason?: unknown } | null)?.reason;
  return typeof reason === "string"
    ? { ...(item as object), reason: oneLine(reason) }
    : item;
}

const causeText = (error: unknown) =>
  oneLine(errorMessage(error)).slice(0, CAUSE_LIMIT);

/** Text for one terminal line: no line breaks and no control characters. */
const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
