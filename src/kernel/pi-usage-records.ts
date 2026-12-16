import type { PiUsage, PiUsageRecord } from "./pi-cost.ts";

/** Files that a parent tool result names for one subagent child. */
export type ChildFiles = { sessionFile?: string; transcriptPath?: string };
export type ParsedRecord = {
  /** Own container usage, or the aggregate fallback of a tool result. */
  own: PiUsageRecord[];
  /** One entry per Child usage record with valid usage, in index order. */
  children: { record: PiUsageRecord; files: ChildFiles }[];
  /** Files of every child entry, also of entries without valid usage. */
  childFiles: ChildFiles[];
};

const UNKNOWN_MODEL = "Unknown model";
const SUBAGENT_TOOLS = new Set(["subagent", "bg_wait"]);
const THINKING_LEVELS = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function amount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Token and cost rules shared by session records and Child usage records. */
function parseUsage(raw: unknown): PiUsage | undefined {
  const usage = object(raw);
  if (!usage || !amount(usage.input) || !amount(usage.output)) return undefined;
  // Only an omitted cache count reads as 0; an explicit null is invalid.
  const cacheRead = usage.cacheRead === undefined ? 0 : usage.cacheRead;
  const cacheWrite = usage.cacheWrite === undefined ? 0 : usage.cacheWrite;
  if (!amount(cacheRead) || !amount(cacheWrite)) return undefined;
  const inputTokens = usage.input + cacheRead + cacheWrite;
  if (!amount(inputTokens)) return undefined;
  // Session records keep cost in `cost.total`; pi-subagents children use a number.
  const cost =
    typeof usage.cost === "number" ? usage.cost : object(usage.cost)?.total;
  return {
    inputTokens,
    outputTokens: usage.output,
    ...(amount(cost) ? { costUsd: cost } : {}),
    ...(cost === 0 && inputTokens + usage.output > 0
      ? { unpriced: true as const }
      : {}),
  };
}

function recordedModel(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** pi-subagents records `provider/id[:thinking]`; parent rows use the bare id. */
export function childModel(raw: unknown): string {
  const model = recordedModel(raw);
  if (!model) return UNKNOWN_MODEL;
  const slash = model.indexOf("/");
  let id = slash === -1 ? model : model.slice(slash + 1);
  const colon = id.lastIndexOf(":");
  if (colon !== -1 && THINKING_LEVELS.has(id.slice(colon + 1)))
    id = id.slice(0, colon);
  return id.trim() ? id : UNKNOWN_MODEL;
}

function keyed(
  id: unknown,
  model: string,
  usage: PiUsage,
  parts: unknown[] = [],
): PiUsageRecord {
  return {
    model,
    usage,
    // Forked sessions can copy earlier entries. No ID means no deduplication.
    ...(typeof id === "string" && id
      ? { key: JSON.stringify([id, ...parts, model, usage]) }
      : {}),
  };
}

function childEntries(message: Record<string, unknown>): unknown[] {
  const details = object(message.details);
  const entries: unknown[] = [];
  if (Array.isArray(details?.results)) entries.push(...details.results);
  if (Array.isArray(details?.completions))
    for (const completion of details.completions) {
      const results = object(completion)?.results;
      if (Array.isArray(results)) entries.push(...results);
    }
  return entries;
}

function filesOf(child: Record<string, unknown> | undefined): ChildFiles {
  const sessionFile = recordedModel(child?.sessionFile);
  const transcriptPath =
    recordedModel(child?.transcriptPath) ??
    recordedModel(object(child?.artifactPaths)?.transcriptPath);
  return {
    ...(sessionFile ? { sessionFile } : {}),
    ...(transcriptPath ? { transcriptPath } : {}),
  };
}

/** Turns one JSON session record into the usage records it holds. */
export function parseUsageRecord(record: unknown): ParsedRecord {
  const result: ParsedRecord = { own: [], children: [], childFiles: [] };
  const top = object(record);
  if (!top) return result;
  const message = object(top.message);
  // A transcript record repeats its usage at the top level and in `message`.
  const container = message && "usage" in message ? message : top;
  const own = parseUsage(container.usage);
  // The tool name alone marks a tool result; its aggregate can be absent.
  if (message && SUBAGENT_TOOLS.has(message.toolName as string)) {
    const aggregate = parseUsage(message.usage);
    for (const [index, entry] of childEntries(message).entries()) {
      const child = object(entry);
      const files = filesOf(child);
      result.childFiles.push(files);
      const usage = parseUsage(child?.usage);
      if (!usage) continue;
      result.children.push({
        record: keyed(top.id, childModel(child?.model), usage, [
          "child",
          index,
        ]),
        files,
      });
    }
    // The aggregate counts only when pi-subagents recorded no child usage.
    if (result.children.length === 0 && aggregate)
      result.own.push(keyed(top.id, UNKNOWN_MODEL, aggregate));
    return result;
  }
  if (own)
    result.own.push(
      keyed(top.id, recordedModel(container.model) ?? UNKNOWN_MODEL, own),
    );
  return result;
}

/** One usage object of a session row, with its identity in that row. */
export type UsageCandidate = {
  kind: "own" | "child" | "aggregate";
  /** For `child`: the index in `results[]`, or in its completion's `results[]`. */
  childIndex?: number;
  /** For a child of `completions[]`: the async run ID. */
  runId?: string;
  /** The usage object, not checked. */
  raw: unknown;
  /** The raw recorded model ID. */
  model?: string;
  provider?: string;
};

type ChildEntry = { entry: unknown; index: number; runId?: string };

function indexedChildEntries(message: Record<string, unknown>): ChildEntry[] {
  const details = object(message.details);
  const entries: ChildEntry[] = [];
  if (Array.isArray(details?.results))
    for (const [index, entry] of details.results.entries())
      entries.push({ entry, index });
  if (Array.isArray(details?.completions))
    for (const completion of details.completions) {
      const results = object(completion)?.results;
      const runId = recordedModel(object(completion)?.runId);
      if (Array.isArray(results))
        for (const [index, entry] of results.entries())
          entries.push({ entry, index, ...(runId ? { runId } : {}) });
    }
  return entries;
}

function hasUsage(entry: unknown): boolean {
  const child = object(entry);
  return child !== undefined && "usage" in child;
}

/**
 * Lists every usage object of one session row, valid or not. An assistant
 * message without `usage` gives one `own` candidate with `raw: undefined`. The
 * aggregate of a subagent tool result is a candidate only when no child entry
 * has a `usage` key.
 */
export function usageCandidates(record: unknown): UsageCandidate[] {
  const top = object(record);
  if (!top) return [];
  const message = object(top.message);
  if (message && SUBAGENT_TOOLS.has(message.toolName as string)) {
    const candidates: UsageCandidate[] = [];
    for (const { entry, index, runId } of indexedChildEntries(message)) {
      if (!hasUsage(entry)) continue;
      const child = object(entry)!;
      const model = recordedModel(child.model);
      const slash = model?.indexOf("/") ?? -1;
      const provider = slash > 0 ? model!.slice(0, slash) : undefined;
      candidates.push({
        kind: "child",
        childIndex: index,
        ...(runId ? { runId } : {}),
        raw: child.usage,
        ...(model ? { model } : {}),
        ...(provider ? { provider } : {}),
      });
    }
    if (candidates.length === 0 && "usage" in message)
      candidates.push({ kind: "aggregate", raw: message.usage });
    return candidates;
  }
  const container =
    message && ("usage" in message || message.role === "assistant")
      ? message
      : "usage" in top
        ? top
        : undefined;
  if (!container) return [];
  const model = recordedModel(container.model);
  const provider = recordedModel(container.provider);
  return [
    {
      kind: "own",
      raw: container.usage,
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
    },
  ];
}

export type UsageAmounts = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** The recorded total. */
  cost: number;
};

/**
 * Reads one usage object strictly. Token counts are checked first. A row whose
 * four token counts are all 0 records no model work, so its cost is not
 * checked and reads as 0.
 */
export function readUsageAmounts(
  raw: unknown,
): UsageAmounts | { fault: "invalid-usage" | "missing-cost" } {
  const usage = object(raw);
  if (!usage) return { fault: "invalid-usage" };
  const { input, output } = usage;
  // Only an omitted cache count reads as 0; an explicit null is invalid.
  const cacheRead = usage.cacheRead === undefined ? 0 : usage.cacheRead;
  const cacheWrite = usage.cacheWrite === undefined ? 0 : usage.cacheWrite;
  if (
    !amount(input) ||
    !amount(output) ||
    !amount(cacheRead) ||
    !amount(cacheWrite)
  )
    return { fault: "invalid-usage" };
  const tokens = { input, output, cacheRead, cacheWrite };
  if (input + output + cacheRead + cacheWrite === 0)
    return { ...tokens, cost: 0 };
  if (usage.cost === undefined) return { fault: "missing-cost" };
  const cost =
    typeof usage.cost === "number" ? usage.cost : object(usage.cost)?.total;
  if (!amount(cost)) return { fault: "invalid-usage" };
  return { ...tokens, cost };
}

/** The `asyncId` of a `subagent` tool result that starts a background run. */
export function asyncLaunch(record: unknown): string | undefined {
  const message = object(object(record)?.message);
  if (message?.toolName !== "subagent") return undefined;
  const asyncId = recordedModel(object(message.details)?.asyncId);
  if (!asyncId) return undefined;
  return indexedChildEntries(message).some(({ entry }) => hasUsage(entry))
    ? undefined
    : asyncId;
}

/** The child session files that a `subagent-notify` entry names. */
export function notifiedChildFiles(
  record: unknown,
): { runId: string; sessionFile: string }[] {
  const top = object(record);
  if (top?.customType !== "subagent-notify") return [];
  const runs = object(top.details)?.runs;
  if (!Array.isArray(runs)) return [];
  const files: { runId: string; sessionFile: string }[] = [];
  for (const run of runs) {
    const runId = recordedModel(object(run)?.runId);
    const sessionFile = recordedModel(object(run)?.sessionValue);
    if (runId && sessionFile) files.push({ runId, sessionFile });
  }
  return files;
}
