import { createHash } from "node:crypto";
import type { ControlPlaneStore } from "../control-plane/store.ts";
import type { BoardState } from "./file-run-data.ts";

/** Board state from the control-plane store: the Issue copy and the status log. */
export function createControlPlaneBoardState(input: {
  store: Pick<
    ControlPlaneStore,
    "issues" | "issue" | "pullRequests" | "syncedAt"
  >;
}): BoardState {
  const { store } = input;
  return {
    async read() {
      return {
        issues: store.issues({ state: "open" }).map((issue) => ({
          ...issue,
          commentCount: issue.comments.length,
        })),
        pullRequests: store.pullRequests(),
        syncedAt: store.syncedAt(),
      };
    },
    async roles(issue) {
      const stored = store.issue(issue.number);
      return stored && stored.status !== "untriaged" ? [stored.status] : [];
    },
    async fingerprint(issue) {
      return createHash("sha256")
        .update(
          JSON.stringify([store.issue(issue) ?? null, store.pullRequests()]),
        )
        .digest("hex");
    },
    issue: async (number) => store.issue(number) ?? null,
    async issueText(number) {
      const issue = store.issue(number);
      return issue ? { issue, readAt: store.syncedAt(), stale: false } : null;
    },
    readsRunFiles: false,
    // The store refused another repository's database when it opened.
    async checkRepository() {},
  };
}
