import type { Host, Issue, PullRequest } from "../host/types.ts";
import { HostReadError } from "./host-read-error.ts";

type HostBoardData = {
  issues: readonly Issue[];
  pullRequests: readonly PullRequest[];
  syncedAt: string;
};

/** One rate limit shared by every reader, including failed refresh attempts. */
export function createHostBoardCache(input: {
  host: Pick<Host, "listOpenIssues" | "listOpenPullRequests">;
  now: () => Date;
  warn: (message: string) => void;
}) {
  let cached: HostBoardData | undefined;
  let inFlight: Promise<HostBoardData> | undefined;
  let nextAttemptAt = -Infinity;
  let failure: Error | undefined;
  return {
    read(): Promise<HostBoardData> {
      if (inFlight) return inFlight;
      if (input.now().getTime() < nextAttemptAt)
        return cached ? Promise.resolve(cached) : Promise.reject(failure);
      nextAttemptAt = input.now().getTime() + 60000;
      const refresh = async (): Promise<HostBoardData> => {
        try {
          const [issues, pullRequests] = await Promise.allSettled([
            input.host.listOpenIssues(),
            input.host.listOpenPullRequests(),
          ]);
          if (
            issues.status === "rejected" ||
            pullRequests.status === "rejected"
          )
            throw new Error("Host refresh failed.");
          cached = {
            issues: structuredClone(issues.value),
            pullRequests: structuredClone(pullRequests.value),
            syncedAt: input.now().toISOString(),
          };
          failure = undefined;
          return cached;
        } catch {
          failure = new HostReadError("Could not refresh host board data.");
          input.warn(failure.message);
          if (cached) return cached;
          throw failure;
        }
      };
      inFlight = refresh().finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
  };
}
