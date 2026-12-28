import type { HostProviderId, Issue } from "../host/types.ts";
import type { IssuePost, IssueTextResponse } from "./api-types.ts";
import { blockTextEnd, markdownBlocks } from "./markdown-blocks.ts";

/** An issue as the host or the store has it, and when it was read. */
export type IssueText = {
  issue: Issue;
  readAt: string | null;
  stale: boolean;
};

const CODE_OR_COMMENT = /^[ \t]*(`{3,}|~{3,})[^\n]*|\\[\\`<]|(`+)|<!--/gm;

/** Hosts hide HTML comments. Code keeps them. */
export function withoutHtmlComments(markdown: string): string {
  const source = markdown.replace(/\r\n?/g, "\n");
  const next = new RegExp(CODE_OR_COMMENT);
  let out = "";
  let from = 0;
  for (let m; (m = next.exec(source)); ) {
    const after = next.lastIndex;
    const [, fence, ticks] = m;
    if (fence) {
      const close = new RegExp(
        `^[ \\t]*${fence[0]}{${fence.length},}[ \\t\\r]*$`,
        "gm",
      );
      close.lastIndex = after;
      if (!close.exec(source)) break;
      next.lastIndex = close.lastIndex;
    } else if (ticks) {
      const close = new RegExp(`(?<!\`)${ticks}(?!\`)`, "g");
      close.lastIndex = after;
      const end = close.exec(source);
      if (end && end.index < blockTextEnd(source, m.index))
        next.lastIndex = close.lastIndex;
    } else if (m[0] === "<!--") {
      const end = source.indexOf("-->", after);
      if (end < 0) break;
      out += source.slice(from, m.index);
      from = end + 3;
      next.lastIndex = from;
    }
  }
  return out + source.slice(from);
}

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
    blocks: markdownBlocks(withoutHtmlComments(from.body)),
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
