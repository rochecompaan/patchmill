import { ApiError, id, invalid } from "./api-errors.ts";
import type { IssueDownload } from "./issue-download.ts";
import type { ControlPlaneLog } from "./log.ts";
import {
  MAX_REASON_LENGTH,
  type Assignment,
  type AssignmentMode,
  type AssignmentResponse,
  type AssignmentsResponse,
  type IssueRecord,
  type NextAssignmentResponse,
} from "./protocol.ts";
import type {
  AssignmentResult,
  ControlPlaneStore,
  StoredIssue,
} from "./store.ts";

export type AssignmentStore = Pick<
  ControlPlaneStore,
  | "nextAssignment"
  | "assignments"
  | "assignment"
  | "completeAssignment"
  | "abandonAssignment"
  | "handBack"
  | "pauseAssignment"
  | "resumeAssignment"
>;

export type AssignmentRouteContext = {
  store: AssignmentStore;
  download: Pick<IssueDownload, "fetchIssue">;
  log: ControlPlaneLog;
  record(issue: StoredIssue): IssueRecord;
  /** Reads the JSON body and checks its repository key. */
  body(): Promise<Record<string, unknown>>;
  /** Checks the repository key of the query. */
  query(): void;
};

type Answer = { status: number; body: unknown };
type Op = "assign" | "complete" | "abandon" | "hand-back" | "pause" | "resume";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function assignmentId(text: string): string {
  if (!UUID.test(text)) throw invalid("The assignment ID must be a UUID.");
  return text;
}

function mode(value: unknown): AssignmentMode {
  if (value !== "unattended" && value !== "interactive")
    throw invalid("mode must be unattended or interactive.");
  return value;
}

function logChange(
  log: ControlPlaneLog,
  op: Op,
  assignment: Assignment,
  requester?: string,
): void {
  log({
    level: "info",
    op,
    assignment: assignment.id,
    issue: assignment.issue,
    runner: assignment.runner,
    mode: assignment.mode,
    ...(requester !== undefined ? { requester } : {}),
    result: "ok",
  });
}

/** Turns a store result into an answer, or throws its API error. */
function answer(
  id: string,
  result: AssignmentResult,
  log: ControlPlaneLog,
  op: Op,
  requester?: string,
): Answer {
  switch (result.kind) {
    case "not-found":
      throw new ApiError("not-found", `Unknown assignment ${id}.`);
    case "ownership-conflict":
      throw new ApiError(
        "ownership-conflict",
        `Assignment ${id} belongs to runner ${result.runner}.`,
      );
    case "lifecycle-conflict":
      throw new ApiError(
        "lifecycle-conflict",
        `Assignment ${id} is ${result.state}.`,
      );
    case "ok": {
      if (result.changed) logChange(log, op, result.assignment, requester);
      const body: AssignmentResponse = { assignment: result.assignment };
      return { status: 200, body };
    }
  }
}

async function next(ctx: AssignmentRouteContext): Promise<Answer> {
  const body = await ctx.body();
  const runner = id(body.runner, "runner");
  const result = ctx.store.nextAssignment({ runner, mode: mode(body.mode) });
  let response: NextAssignmentResponse;
  if (result.kind === "assigned") {
    logChange(ctx.log, "assign", result.assignment);
    response = {
      result: "assigned",
      assignment: result.assignment,
      issue: ctx.record(result.issue),
    };
  } else {
    ctx.log({ level: "info", op: "assign", runner, result: result.kind });
    response = { result: result.kind };
  }
  return { status: 200, body: response };
}

function list(url: URL, ctx: AssignmentRouteContext): Answer {
  ctx.query();
  const state = url.searchParams.get("state") ?? "active";
  if (state !== "active") throw invalid("state must be active.");
  const runnerText = url.searchParams.get("runner");
  const runner = runnerText === null ? undefined : id(runnerText, "runner");
  const body: AssignmentsResponse = {
    assignments: ctx.store.assignments(runner !== undefined ? { runner } : {}),
  };
  return { status: 200, body };
}

async function abandon(
  assignment: string,
  ctx: AssignmentRouteContext,
): Promise<Answer> {
  const body = await ctx.body();
  const requester = id(body.requester, "requester");
  const reason = id(body.reason, "reason", MAX_REASON_LENGTH);
  const runner =
    body.runner === undefined ? undefined : id(body.runner, "runner");
  if (runner === undefined)
    return answer(
      assignment,
      ctx.store.abandonAssignment({ id: assignment, requester, reason }),
      ctx.log,
      "abandon",
      requester,
    );
  // A hand-back downloads the issue again first, outside any transaction.
  const found = ctx.store.assignment(assignment);
  if (found?.state === "active" && found.runner === runner) {
    const fetched = await ctx.download.fetchIssue(found.issue);
    return answer(
      assignment,
      ctx.store.handBack({ id: assignment, runner, reason, ...fetched }),
      ctx.log,
      "hand-back",
      requester,
    );
  }
  if (!found || found.state === "abandoned")
    return answer(
      assignment,
      found
        ? { kind: "ok", assignment: found, changed: false }
        : { kind: "not-found" },
      ctx.log,
      "hand-back",
    );
  return answer(
    assignment,
    found.runner !== runner
      ? { kind: "ownership-conflict", runner: found.runner }
      : { kind: "lifecycle-conflict", state: found.state },
    ctx.log,
    "hand-back",
  );
}

/** Answers an assignment route, or undefined for another path. */
export async function assignmentRoute(
  method: string,
  url: URL,
  ctx: AssignmentRouteContext,
): Promise<Answer | undefined> {
  const path = url.pathname;
  if (path === "/v1/assignments/next" && method === "POST") return next(ctx);
  if (path === "/v1/assignments" && method === "GET") return list(url, ctx);
  const match =
    /^\/v1\/assignments\/([^/]+)\/(complete|abandon|pause|resume)$/u.exec(path);
  if (!match || method !== "POST") return undefined;
  const assignment = assignmentId(match[1]!);
  const action = match[2]!;
  if (action === "abandon") return abandon(assignment, ctx);
  const body = await ctx.body();
  if (action === "complete") {
    const runner = id(body.runner, "runner");
    return answer(
      assignment,
      ctx.store.completeAssignment({ id: assignment, runner }),
      ctx.log,
      "complete",
    );
  }
  const requester = id(body.requester, "requester");
  const input = { id: assignment, requester };
  return action === "pause"
    ? answer(
        assignment,
        ctx.store.pauseAssignment(input),
        ctx.log,
        "pause",
        requester,
      )
    : answer(
        assignment,
        ctx.store.resumeAssignment(input),
        ctx.log,
        "resume",
        requester,
      );
}
