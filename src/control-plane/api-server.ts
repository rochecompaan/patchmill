import { createHash, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  WORKFLOW_STATUSES,
  type WorkflowStatus,
} from "../kernel/workflow-state.ts";
import type { StatusChange } from "../state/store.ts";
import { json } from "../web/json-request.ts";
import { isLoopback } from "../web/request-policy.ts";
import { DownloadError, type IssueDownload } from "./issue-download.ts";
import type { ControlPlaneLog } from "./log.ts";
import {
  ERROR_STATUS,
  MAX_BODY_BYTES,
  MAX_ID_LENGTH,
  type ErrorCode,
  type IssueRecord,
  type StatusWriteRequest,
} from "./protocol.ts";
import type { ControlPlaneStore, StoredIssue } from "./store.ts";

export type ApiStore = Pick<
  ControlPlaneStore,
  | "repository"
  | "healthy"
  | "issue"
  | "issues"
  | "syncedAt"
  | "statusHistory"
  | "appendStatus"
>;

class ApiError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const invalid = (message: string) => new ApiError("invalid-input", message);
const digest = (text: string) => createHash("sha256").update(text).digest();
const DATABASE_ERRORS = new Set(["ERR_SQLITE_ERROR", "ERR_INVALID_STATE"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(issue: StoredIssue): IssueRecord {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { dependencies, ...rest } = issue;
  return rest;
}

function issueNumber(text: string): number {
  const n = /^[1-9]\d{0,9}$/u.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(n) || n > 2 ** 31 - 1)
    throw invalid("The issue number must be a positive whole number.");
  return n;
}

function id(value: unknown, name: string): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > MAX_ID_LENGTH
  )
    throw invalid(
      `${name} must be a non-blank string of at most ${MAX_ID_LENGTH} characters.`,
    );
  return value;
}

/** Validates a status write body. */
function statusWrite(body: Record<string, unknown>): StatusWriteRequest {
  const ifRevision = id(body.ifRevision, "ifRevision");
  const writeId = id(body.writeId, "writeId");
  const runner =
    body.runner === undefined ? undefined : id(body.runner, "runner");
  const change = body.change;
  if (!isObject(change)) throw invalid("change must be an object.");
  if (!WORKFLOW_STATUSES.includes(change.status as WorkflowStatus))
    throw invalid(
      `change.status must be one of ${WORKFLOW_STATUSES.join(", ")}.`,
    );
  const result: Omit<StatusChange, "at"> = {
    status: change.status as WorkflowStatus,
  };
  for (const key of ["runId", "summary", "cost", "questionUrl"] as const) {
    const value = change[key];
    if (value === undefined) continue;
    if (typeof value !== "string")
      throw invalid(`change.${key} must be a string.`);
    result[key] = value;
  }
  if (change.warnings !== undefined) {
    if (
      !Array.isArray(change.warnings) ||
      !change.warnings.every((warning) => typeof warning === "string")
    )
      throw invalid("change.warnings must be an array of strings.");
    result.warnings = change.warnings as string[];
  }
  return {
    repository: String(body.repository),
    ifRevision,
    writeId,
    ...(runner !== undefined ? { runner } : {}),
    change: result,
  };
}

async function readJson(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES)
    throw new ApiError("too-large", "The request body is too large.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES)
      throw new ApiError("too-large", "The request body is too large.");
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid("The body is not JSON.");
  }
  if (!isObject(body)) throw invalid("The body must be a JSON object.");
  return body;
}

/**
 * Starts the control-plane API listener. It checks the token and the
 * repository key, validates input, and calls the store or the download.
 */
export async function startControlPlaneApi(input: {
  host: string;
  port: number;
  token: string;
  store: ApiStore;
  download: Pick<IssueDownload, "syncIssue">;
  log: ControlPlaneLog;
}): Promise<{ url: string; networkExposed: boolean; close(): Promise<void> }> {
  const { store, download, log } = input;
  const expected = digest(input.token);

  const authorized = (req: IncomingMessage) => {
    const header = req.headers.authorization ?? "";
    const match = /^Bearer (.+)$/u.exec(header);
    return match !== null && timingSafeEqual(digest(match[1]!), expected);
  };

  const checkRepository = (value: unknown) => {
    if (typeof value !== "string" || !value.trim())
      throw invalid("The repository key is required.");
    if (value !== store.repository)
      throw new ApiError(
        "repository-conflict",
        `This control plane serves ${store.repository}, not ${value}.`,
      );
  };

  async function route(
    req: IncomingMessage,
    url: URL,
  ): Promise<{ status: number; body: unknown }> {
    const method = req.method ?? "GET";
    const path = url.pathname;
    if (path === "/health" && method === "GET") {
      if (!store.healthy())
        throw new ApiError(
          "unavailable",
          "The database cannot serve requests.",
        );
      return { status: 200, body: { ok: true } };
    }
    if (!authorized(req)) throw new ApiError("unauthorized", "Unauthorized.");
    const query = () => checkRepository(url.searchParams.get("repository"));
    const body = async () => {
      const parsed = await readJson(req);
      checkRepository(parsed.repository);
      return parsed;
    };

    if (path === "/v1/issues" && method === "GET") {
      query();
      const state = url.searchParams.get("state") ?? "open";
      if (state !== "open" && state !== "all")
        throw invalid("state must be open or all.");
      return {
        status: 200,
        body: {
          issues: store.issues({ state }).map(record),
          syncedAt: store.syncedAt(),
        },
      };
    }
    let match = /^\/v1\/issues\/([^/]+)$/u.exec(path);
    if (match && method === "GET") {
      const n = issueNumber(match[1]!);
      query();
      const issue = store.issue(n);
      if (!issue) throw new ApiError("not-found", `Unknown issue #${n}.`);
      return { status: 200, body: record(issue) };
    }
    match = /^\/v1\/issues\/([^/]+)\/sync$/u.exec(path);
    if (match && method === "POST") {
      const n = issueNumber(match[1]!);
      await body();
      return { status: 200, body: record(await download.syncIssue(n)) };
    }
    match = /^\/v1\/status\/([^/]+)$/u.exec(path);
    if (match && method === "GET") {
      const n = issueNumber(match[1]!);
      query();
      const changes = store.statusHistory(n);
      if (!changes) throw new ApiError("not-found", `Unknown issue #${n}.`);
      return { status: 200, body: { changes } };
    }
    if (match && method === "POST") {
      const n = issueNumber(match[1]!);
      const write = statusWrite(await body());
      const result = store.appendStatus(n, write);
      if (result.kind === "not-found")
        throw new ApiError("not-found", `Unknown issue #${n}.`);
      if (result.kind === "stale")
        throw new ApiError(
          "revision-conflict",
          `Issue #${n} changed since revision ${write.ifRevision}.`,
        );
      log({
        level: "info",
        op: "status",
        issue: n,
        runner: write.runner,
        status: write.change.status,
        revision: result.revision,
        result: result.kind,
      });
      return { status: 200, body: { revision: result.revision } };
    }
    throw new ApiError("not-found", "Unknown route.");
  }

  function answerError(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    error: unknown,
  ) {
    let code: ErrorCode;
    let message: string;
    if (error instanceof ApiError) {
      code = error.code;
      message = error.message;
    } else if (error instanceof DownloadError) {
      code = "download-failed";
      message = error.message;
    } else if (
      DATABASE_ERRORS.has(String((error as { code?: unknown })?.code))
    ) {
      code = "unavailable";
      message = "The database cannot serve requests.";
    } else {
      code = "internal";
      message = "Unexpected error.";
    }
    const internalDetail =
      !(error instanceof ApiError) && error instanceof Error
        ? error.message
        : undefined;
    log({
      level: code === "internal" || code === "unavailable" ? "error" : "warn",
      op: "request",
      method: req.method,
      path,
      code,
      error: internalDetail ?? message,
    });
    // Unread body bytes would otherwise keep the connection busy.
    if (code === "too-large") res.setHeader("Connection", "close");
    json(res, ERROR_STATUS[code], { error: { code, message } });
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://control-plane");
    route(req, url).then(
      ({ status, body }) => json(res, status, body),
      (error: unknown) => answerError(req, res, url.pathname, error),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port, input.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  const hostPart = input.host.includes(":") ? `[${input.host}]` : input.host;
  return {
    url: `http://${hostPart}:${port}`,
    networkExposed: !isLoopback(input.host),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  };
}
