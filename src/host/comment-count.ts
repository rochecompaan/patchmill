import type { Issue } from "./types.ts";

/** The comment count of a raw listed issue, when the host sent a valid one. */
export function listedCommentCount(
  comments: unknown,
): Pick<Issue, "commentCount"> {
  return Number.isSafeInteger(comments) && (comments as number) >= 0
    ? { commentCount: comments as number }
    : {};
}
