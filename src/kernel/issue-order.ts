import type { TrackedIssue } from "./workflow-state.ts";

/** One eligible issue in its final Issue ranking position. */
export type RankedIssue = {
  issue: TrackedIssue;
  reason: string;
  /** A heading for the issue, for example its milestone. */
  group?: string;
};

/** One entry of the order that a Selection hook or a Selection skill returns. */
export type OrderEntry = { issue: number; reason: string; group?: string };

export type RankingOutcome =
  | { kind: "failed"; reason: string }
  | { kind: "ranked"; entries: OrderEntry[] };

const NOT_RANKED_REASON = "not ranked; oldest first";
const IN_PROGRESS_PREFIX = "In Progress before Ready work; ";
/** The most characters of a reason or a group. */
const ORDER_TEXT_LIMIT = 200;

/** Text for one terminal line: no line breaks and no control characters. */
export const oneLine = (text: string) =>
  text.replace(/[\s\p{Cc}]+/gu, " ").trim();

/**
 * The entries, or the cause of an invalid order. Only a hook has groups, and
 * only its text is cleaned: a deprecated skill keeps its old rules.
 */
export function parseOrder(
  value: unknown,
  source: "hook" | "skill",
): OrderEntry[] | string {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return "result is not a JSON object";
  const order = (value as Record<string, unknown>).order;
  if (!Array.isArray(order)) return "order is not an array";
  const tidy = source === "hook" ? oneLine : (text: string) => text.trim();
  const clean = (text: string) => tidy(text).slice(0, ORDER_TEXT_LIMIT);
  const entries: OrderEntry[] = [];
  for (const [index, item] of order.entries()) {
    if (item === null || typeof item !== "object" || Array.isArray(item))
      return `order[${index}] is not an object`;
    const { issue, reason, group } = item as Record<string, unknown>;
    if (typeof issue !== "number" || !Number.isInteger(issue))
      return `order[${index}].issue is not an integer`;
    const text = typeof reason === "string" ? clean(reason) : "";
    if (!text) return `order[${index}].reason is not a non-empty string`;
    const entry: OrderEntry = { issue, reason: text };
    if (source === "hook" && group !== undefined && group !== null) {
      if (typeof group !== "string")
        return `order[${index}].group is not a string or null`;
      const heading = clean(group);
      if (heading) entry.group = heading;
    }
    entries.push(entry);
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

/**
 * The Issue ranking: every eligible issue once, in final order, with its
 * reason. A failure falls back to oldest first. Warns at most once.
 */
export function settleRanking(
  input: Parameters<typeof settleOutcome>[0],
): RankedIssue[] {
  return settleOutcome(input).ranked;
}

/** As settleRanking, with the cause when the order is only the fallback. */
export function settleOutcome(input: {
  /** Oldest first. */
  eligible: TrackedIssue[];
  outcome: RankingOutcome;
  source: "hook" | "skill";
  warn: (message: string) => void;
}): { ranked: RankedIssue[]; failure: string | null } {
  const { eligible, outcome, source, warn } = input;
  const fallback = (cause: string) => {
    warn(`Selection ${source} failed: ${cause}; using oldest first.`);
    const reason = `oldest first (selection ${source} failed)`;
    const ranked = inProgressFirst(
      eligible.map((issue) => ({ issue, reason })),
    );
    return { ranked, failure: cause };
  };
  if (outcome.kind === "failed") return fallback(outcome.reason);

  const waiting = new Map(eligible.map((issue) => [issue.number, issue]));
  const ranked: RankedIssue[] = [];
  const dropped: number[] = [];
  for (const { issue: number, ...text } of outcome.entries) {
    const issue = waiting.get(number);
    if (!issue) {
      dropped.push(number);
      continue;
    }
    waiting.delete(number);
    ranked.push({ issue, ...text });
  }
  if (!ranked.length) return fallback("the result ranks no eligible issue");
  if (dropped.length)
    warn(
      `Selection ${source} ranked unknown or repeated issues: ${dropped.map((n) => `#${n}`).join(", ")}; ignoring them.`,
    );
  for (const issue of waiting.values())
    ranked.push({ issue, reason: NOT_RANKED_REASON });
  return { ranked: inProgressFirst(ranked), failure: null };
}
