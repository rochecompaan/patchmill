import type { RunDataSnapshot, RunDataSource } from "./run-data.ts";
import { sampleBoard } from "./samples/board.ts";
import { sampleArtifacts } from "./samples/artifacts.ts";
import { sampleIssueTexts } from "./samples/issue-texts.ts";
import { issueTextResponse } from "./issue-text.ts";
import { sampleQueue } from "./samples/queue.ts";
import { sampleThreads } from "./samples/threads.ts";

function freeze(value: unknown): void {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
}

/** A deterministic read-only projection; no host, filesystem, or run access. */
export function createSampleRunDataSource(): RunDataSource {
  const issues = sampleBoard.map((summary) => {
    const waits =
      summary.status === "waiting"
        ? [
            {
              id: `sample:question:${summary.number}`,
              kind: "question" as const,
              reason: "Question",
              startedAt: "2026-11-14T11:44:20.000Z",
              terminalOnly: false,
            },
          ]
        : [];
    return {
      ...summary,
      live: summary.status === "working",
      waitingReason: waits[0]?.reason ?? null,
      waits,
      documentLinks: [],
      commentCount:
        sampleIssueTexts[String(summary.number)]?.comments?.length ?? 0,
      artifacts: (sampleArtifacts[String(summary.number)] ?? []).map(
        ({ id, kind, title }) => ({ id, kind, title }),
      ),
    };
  });
  const snapshot: RunDataSnapshot = {
    repository: {
      name: "rochecompaan/patchmill",
      url: "https://github.com/rochecompaan/patchmill",
    },
    source: "sample",
    revision: "sample-v1",
    syncedAt: null,
    // View only: no Session hub.
    sessions: false,
    issues,
    details: Object.fromEntries(
      issues.map((summary) => {
        const thread = sampleThreads[String(summary.number)];
        if (!thread)
          throw new Error(
            `Missing sample thread for issue #${summary.number}.`,
          );
        return [
          String(summary.number),
          {
            summary,
            run: null,
            ...thread,
            session: null,
            artifacts: sampleArtifacts[String(summary.number)] ?? [],
          },
        ];
      }),
    ),
  };
  freeze(snapshot);
  const queue = sampleQueue(issues);
  freeze(queue);
  return {
    snapshot: async () => snapshot,
    queue: async () => ({ snapshot, queue }),
    async issueText(number) {
      const issue = issues.find((summary) => summary.number === number);
      const text = sampleIssueTexts[String(number)];
      if (!issue || !text) return null;
      return issueTextResponse(
        {
          issue: {
            number,
            title: issue.title,
            url: issue.url,
            body: text.body,
            labels: [],
            state: "open",
            author: "sample-reporter",
            createdAt: "2026-09-21T17:05:00Z",
            comments: [...(text.comments ?? [])],
          },
          readAt: null,
          stale: false,
        },
        "github-gh",
      );
    },
    subscribe: ({ issue }, listener) => {
      const detail = snapshot.details[String(issue)];
      listener(
        detail
          ? {
              kind: "reset",
              id: "00000000-1",
              issue: { schemaVersion: 1, ...snapshot, issue: detail },
            }
          : { kind: "unavailable", id: "00000000-1" },
      );
      return () => {};
    },
  };
}
