import type { HostProviderId, Issue } from "../host/types.ts";
import type { IssuePost, IssueTextResponse } from "./api-types.ts";
import { markdownBlocks } from "./markdown-blocks.ts";

/** An issue as the host or the store has it, and when it was read. */
export type IssueText = {
  issue: Issue;
  readAt: string | null;
  stale: boolean;
};

function post(from: {
  author: string;
  createdAt: string;
  url?: string;
  body: string;
}): IssuePost {
  return {
    author: from.author || null,
    at: from.createdAt,
    url: from.url ?? null,
    blocks: markdownBlocks(from.body, { hideComments: true }),
  };
}

const HOST_NAMES = { "github-gh": "GitHub", "forgejo-tea": "Forgejo" } as const;

/** The description and comments as data that cannot carry HTML. */
export function issueTextResponse(
  { issue, readAt, stale }: IssueText,
  provider: HostProviderId,
): IssueTextResponse {
  const comments = [...issue.comments].sort(
    // An unreadable date keeps its place.
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || 0,
  );
  return {
    schemaVersion: 1,
    number: issue.number,
    title: issue.title,
    url: issue.url,
    hostName: HOST_NAMES[provider],
    description: post(issue),
    comments: comments.map(post),
    readAt,
    stale,
  };
}
