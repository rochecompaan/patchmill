import type { PatchmillConfig } from "../config/config.ts";
import type { Host } from "../host/types.ts";
import { errorMessage } from "../kernel/errors.ts";
import type { CommandRunner } from "../process/command.ts";
import type {
  Assignment,
  AssignmentMode,
  AssignmentResponse,
  AssignmentRow,
  AssignmentsResponse,
  ErrorCode,
  IssueRecord,
  NextAssignmentResponse,
  IssuesResponse,
  StatusHistoryResponse,
  StatusWriteRequest,
  StatusWriteResponse,
  StoredStatusChange,
  TriageLockForceReleaseResponse,
  TriageLockReleaseResponse,
  TriageLockRenewResponse,
  TriageLockTakeResponse,
} from "./protocol.ts";
import { readRepositoryKey } from "./repository-key.ts";
import { resolveControlPlaneToken } from "./token.ts";
import { controlPlaneUrl } from "./url.ts";

export type ControlPlaneErrorKind =
  | "transport"
  | "unavailable"
  | "conflict"
  | "not-found"
  | "invalid"
  | "unauthorized"
  | "download-failed"
  | "internal";

export class ControlPlaneError extends Error {
  readonly kind: ControlPlaneErrorKind;
  readonly code?: ErrorCode;
  constructor(
    kind: ControlPlaneErrorKind,
    message: string,
    code?: ErrorCode,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ControlPlaneError";
    this.kind = kind;
    if (code !== undefined) this.code = code;
  }
}

export type RequestOptions = { signal?: AbortSignal };

export interface ControlPlaneClient {
  readonly url: string;
  health(options?: RequestOptions): Promise<void>;
  issues(
    filter?: { state: "open" | "all" },
    options?: RequestOptions,
  ): Promise<IssuesResponse>;
  issue(n: number, options?: RequestOptions): Promise<IssueRecord>;
  syncIssue(n: number, options?: RequestOptions): Promise<IssueRecord>;
  statusHistory(
    n: number,
    options?: RequestOptions,
  ): Promise<StoredStatusChange[]>;
  setStatus(
    n: number,
    write: Omit<StatusWriteRequest, "repository">,
    options?: RequestOptions,
  ): Promise<StatusWriteResponse>;
  takeTriageLock(
    input: { lockId: string; holder: string; requireDue: boolean },
    options?: RequestOptions,
  ): Promise<TriageLockTakeResponse>;
  /** Rejects with a `conflict` error, code `lock-conflict`, when the lock is lost. */
  renewTriageLock(
    input: { lockId: string },
    options?: RequestOptions,
  ): Promise<TriageLockRenewResponse>;
  releaseTriageLock(
    input: { lockId: string; finished: boolean },
    options?: RequestOptions,
  ): Promise<TriageLockReleaseResponse>;
  forceReleaseTriageLock(
    input: { requester: string; reason: string },
    options?: RequestOptions,
  ): Promise<TriageLockForceReleaseResponse>;
  /** Issue selection for one runner. */
  nextAssignment(
    input: { runner: string; mode: AssignmentMode },
    options?: RequestOptions,
  ): Promise<NextAssignmentResponse>;
  /** Active assignments, of one runner when `runner` is set. */
  assignments(
    filter: { runner?: string },
    options?: RequestOptions,
  ): Promise<AssignmentRow[]>;
  completeAssignment(
    id: string,
    input: { runner: string },
    options?: RequestOptions,
  ): Promise<Assignment>;
  /** With `runner`, a hand-back; without it, an operator abandonment. */
  abandonAssignment(
    id: string,
    input: { requester: string; reason: string; runner?: string },
    options?: RequestOptions,
  ): Promise<Assignment>;
  pauseAssignment(
    id: string,
    input: { requester: string },
    options?: RequestOptions,
  ): Promise<Assignment>;
  resumeAssignment(
    id: string,
    input: { requester: string },
    options?: RequestOptions,
  ): Promise<Assignment>;
}

/** The part of the client that one holder of the triage lock uses. */
export type TriageLockClient = Pick<
  ControlPlaneClient,
  "takeTriageLock" | "renewTriageLock" | "releaseTriageLock"
>;

/** The part of the client that a control-plane runner uses for its assignments. */
export type AssignmentClient = Pick<
  ControlPlaneClient,
  "nextAssignment" | "assignments" | "completeAssignment" | "abandonAssignment"
>;

/** Longer than one poll, because a sync waits behind a running poll. */
export const REQUEST_TIMEOUT_MS = 60_000;

function kindOf(status: number): ControlPlaneErrorKind {
  if (status === 400 || status === 413) return "invalid";
  if (status === 401) return "unauthorized";
  if (status === 404) return "not-found";
  if (status === 409) return "conflict";
  if (status === 502) return "download-failed";
  if (status === 503) return "unavailable";
  return "internal";
}

/** A client for the control-plane API. It hides HTTP and returns typed results. */
export function createControlPlaneClient(input: {
  url: string;
  token: string;
  repository: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): ControlPlaneClient {
  const fetchImpl = input.fetch ?? fetch;
  const timeoutMs = input.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const base = input.url.replace(/\/+$/u, "");

  async function request<T>(
    method: "GET" | "POST",
    path: string,
    options: {
      query?: Record<string, string>;
      body?: Record<string, unknown>;
      signal?: AbortSignal | undefined;
    } = {},
  ): Promise<T> {
    const target = new URL(`${base}${path}`);
    if (method === "GET") {
      target.searchParams.set("repository", input.repository);
      for (const [key, value] of Object.entries(options.query ?? {}))
        target.searchParams.set(key, value);
    }
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (options.signal) signals.push(options.signal);
    let status: number;
    let text: string;
    try {
      const response = await fetchImpl(target, {
        method,
        headers: {
          authorization: `Bearer ${input.token}`,
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST"
          ? {
              body: JSON.stringify({
                repository: input.repository,
                ...options.body,
              }),
            }
          : {}),
        signal: AbortSignal.any(signals),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      throw new ControlPlaneError(
        "transport",
        `Cannot reach the control plane at ${base}: ${errorMessage(error)}`,
        undefined,
        { cause: error },
      );
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (status >= 200 && status < 300) {
      if (body === undefined)
        throw new ControlPlaneError(
          "internal",
          `The control plane at ${base} sent an answer that is not JSON.`,
        );
      return body as T;
    }
    const error = (body as { error?: { code?: unknown; message?: unknown } })
      ?.error;
    const message =
      typeof error?.message === "string"
        ? error.message
        : `The control plane answered ${status}.`;
    throw new ControlPlaneError(
      kindOf(status),
      `Control plane: ${message}`,
      typeof error?.code === "string" ? (error.code as ErrorCode) : undefined,
    );
  }

  return {
    url: input.url,
    async health(options) {
      await request("GET", "/health", { signal: options?.signal });
    },
    issues: (filter, options) =>
      request<IssuesResponse>("GET", "/v1/issues", {
        query: { state: filter?.state ?? "open" },
        signal: options?.signal,
      }),
    issue: (n, options) =>
      request<IssueRecord>("GET", `/v1/issues/${n}`, {
        signal: options?.signal,
      }),
    syncIssue: (n, options) =>
      request<IssueRecord>("POST", `/v1/issues/${n}/sync`, {
        body: {},
        signal: options?.signal,
      }),
    async statusHistory(n, options) {
      const body = await request<StatusHistoryResponse>(
        "GET",
        `/v1/status/${n}`,
        { signal: options?.signal },
      );
      return body.changes;
    },
    setStatus: (n, write, options) =>
      request<StatusWriteResponse>("POST", `/v1/status/${n}`, {
        body: write,
        signal: options?.signal,
      }),
    takeTriageLock: (body, options) =>
      request<TriageLockTakeResponse>("POST", "/v1/triage/lock", {
        body,
        signal: options?.signal,
      }),
    renewTriageLock: (body, options) =>
      request<TriageLockRenewResponse>("POST", "/v1/triage/lock/renew", {
        body,
        signal: options?.signal,
      }),
    releaseTriageLock: (body, options) =>
      request<TriageLockReleaseResponse>("POST", "/v1/triage/lock/release", {
        body,
        signal: options?.signal,
      }),
    forceReleaseTriageLock: (body, options) =>
      request<TriageLockForceReleaseResponse>(
        "POST",
        "/v1/triage/lock/release",
        {
          body: { force: true, ...body },
          signal: options?.signal,
        },
      ),
    nextAssignment: (body, options) =>
      request<NextAssignmentResponse>("POST", "/v1/assignments/next", {
        body,
        signal: options?.signal,
      }),
    async assignments(filter, options) {
      const body = await request<AssignmentsResponse>(
        "GET",
        "/v1/assignments",
        {
          query: {
            state: "active",
            ...(filter.runner !== undefined ? { runner: filter.runner } : {}),
          },
          signal: options?.signal,
        },
      );
      return body.assignments;
    },
    completeAssignment: (id, body, options) =>
      assignmentAction(id, "complete", body, options),
    abandonAssignment: (id, body, options) =>
      assignmentAction(id, "abandon", body, options),
    pauseAssignment: (id, body, options) =>
      assignmentAction(id, "pause", body, options),
    resumeAssignment: (id, body, options) =>
      assignmentAction(id, "resume", body, options),
  };

  async function assignmentAction(
    id: string,
    action: "complete" | "abandon" | "pause" | "resume",
    body: Record<string, unknown>,
    options: RequestOptions | undefined,
  ): Promise<Assignment> {
    const answer = await request<AssignmentResponse>(
      "POST",
      `/v1/assignments/${encodeURIComponent(id)}/${action}`,
      { body, signal: options?.signal },
    );
    return answer.assignment;
  }
}

/**
 * A client that resolves the URL, the token, and the repository key on its
 * first call and keeps them. A failed resolution is tried again next call.
 */
export function connectControlPlane(input: {
  config: PatchmillConfig;
  env: NodeJS.ProcessEnv;
  host: Pick<Host, "repository">;
  runner: CommandRunner;
  repoRoot: string;
  fetch?: typeof fetch;
}): ControlPlaneClient {
  let pending: Promise<ControlPlaneClient> | undefined;
  const resolve = (): Promise<ControlPlaneClient> => {
    if (pending) return pending;
    const created = (async () => {
      const url = controlPlaneUrl(input.config, input.env);
      const [token, repository] = await Promise.all([
        resolveControlPlaneToken({ env: input.env, create: false }),
        readRepositoryKey(input),
      ]);
      return createControlPlaneClient({
        url,
        token,
        repository,
        ...(input.fetch ? { fetch: input.fetch } : {}),
      });
    })();
    pending = created;
    created.catch(() => {
      if (pending === created) pending = undefined;
    });
    return created;
  };
  return {
    get url() {
      try {
        return controlPlaneUrl(input.config, input.env);
      } catch {
        return input.env.PATCHMILL_CONTROL_PLANE_URL ?? "";
      }
    },
    health: async (options) => (await resolve()).health(options),
    issues: async (filter, options) =>
      (await resolve()).issues(filter, options),
    issue: async (n, options) => (await resolve()).issue(n, options),
    syncIssue: async (n, options) => (await resolve()).syncIssue(n, options),
    statusHistory: async (n, options) =>
      (await resolve()).statusHistory(n, options),
    setStatus: async (n, write, options) =>
      (await resolve()).setStatus(n, write, options),
    takeTriageLock: async (body, options) =>
      (await resolve()).takeTriageLock(body, options),
    renewTriageLock: async (body, options) =>
      (await resolve()).renewTriageLock(body, options),
    releaseTriageLock: async (body, options) =>
      (await resolve()).releaseTriageLock(body, options),
    forceReleaseTriageLock: async (body, options) =>
      (await resolve()).forceReleaseTriageLock(body, options),
    nextAssignment: async (body, options) =>
      (await resolve()).nextAssignment(body, options),
    assignments: async (filter, options) =>
      (await resolve()).assignments(filter, options),
    completeAssignment: async (id, body, options) =>
      (await resolve()).completeAssignment(id, body, options),
    abandonAssignment: async (id, body, options) =>
      (await resolve()).abandonAssignment(id, body, options),
    pauseAssignment: async (id, body, options) =>
      (await resolve()).pauseAssignment(id, body, options),
    resumeAssignment: async (id, body, options) =>
      (await resolve()).resumeAssignment(id, body, options),
  };
}
