import type { Issue } from "./types.ts";

/**
 * The milestone of a raw listed issue: null when it has none, and absent when
 * the host sent no valid one.
 */
export function listedMilestone(raw: unknown): Pick<Issue, "milestone"> {
  if (raw === null) return { milestone: null };
  if (typeof raw !== "object") return {};
  const { title, state, due_on, closed_issues } = raw as Record<
    string,
    unknown
  >;
  if (typeof title !== "string" || (state !== "open" && state !== "closed"))
    return {};
  const dueOn =
    typeof due_on === "string" && !Number.isNaN(Date.parse(due_on))
      ? due_on
      : null;
  const closed =
    Number.isSafeInteger(closed_issues) && Number(closed_issues) >= 0
      ? { closedIssues: Number(closed_issues) }
      : {};
  return { milestone: { title, state, dueOn, ...closed } };
}
