import type {
  BoardResponse,
  QueueResponse,
  IssueResponse,
  IssueTextResponse,
  ApiError,
} from "./api-types.ts";
import { HostReadError } from "./host-read-error.ts";
import type { RunDataSource, RunDataSnapshot } from "./run-data.ts";

function error(
  status: number,
  code: ApiError["error"]["code"],
  message: string,
) {
  return { status, body: { error: { code, message } } };
}
function metadata(snapshot: RunDataSnapshot) {
  return {
    schemaVersion: 1 as const,
    repository: snapshot.repository,
    source: snapshot.source,
    revision: snapshot.revision,
    syncedAt: snapshot.syncedAt,
  };
}
export async function apiResponse(
  path: string,
  source: RunDataSource,
): Promise<{
  status: number;
  body:
    | BoardResponse
    | QueueResponse
    | IssueResponse
    | IssueTextResponse
    | ApiError;
} | null> {
  if (!path.startsWith("/api/")) return null;
  if (path === "/api/board") {
    const snapshot = await source.snapshot();
    return {
      status: 200,
      body: { ...metadata(snapshot), issues: snapshot.issues },
    };
  }
  if (path === "/api/queue") {
    const read = await source.queue?.();
    if (!read) return error(404, "not_found", "Not found.");
    return {
      status: 200,
      body: {
        ...metadata(read.snapshot),
        issues: read.snapshot.issues,
        queue: read.queue,
      },
    };
  }
  const match = /^\/api\/issues\/([^/]*?)(\/text)?$/.exec(path);
  if (!match) return error(404, "not_found", "Not found.");
  const rawNumber = match[1] ?? "";
  const number = Number(rawNumber);
  if (!/^[1-9]\d*$/.test(rawNumber) || !Number.isSafeInteger(number))
    return error(400, "invalid_issue", "Use a positive issue number.");
  if (match[2]) {
    try {
      const text = await source.issueText?.(number);
      return text
        ? { status: 200, body: text }
        : error(404, "not_found", "Issue not found.");
    } catch (failure) {
      if (!(failure instanceof HostReadError)) throw failure;
      return error(
        502,
        "host_unavailable",
        "Could not read the issue from the host.",
      );
    }
  }
  const snapshot = await source.snapshot({ issue: number });
  const issue = snapshot.details[String(number)];
  return issue
    ? {
        status: 200,
        body: { ...metadata(snapshot), sessions: snapshot.sessions, issue },
      }
    : error(404, "not_found", "Issue not found.");
}
