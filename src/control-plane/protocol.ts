import type { Issue } from "../host/types.ts";
import type { WorkflowStatus } from "../kernel/workflow-state.ts";
import type { StatusChange } from "../state/store.ts";
import type { StoredStatusChange } from "./store.ts";

export type { StoredStatusChange };

/** An issue as the control-plane API returns it. */
export type IssueRecord = Issue & {
  status: WorkflowStatus | "untriaged";
  statusSince?: string;
  revision: string;
  questionUrls: string[];
};
export type IssuesResponse = { issues: IssueRecord[]; syncedAt: string | null };
export type StatusHistoryResponse = { changes: StoredStatusChange[] };
export type StatusWriteRequest = {
  repository: string;
  ifRevision: string;
  writeId: string;
  runner?: string;
  change: Omit<StatusChange, "at">;
};
export type StatusWriteResponse = { revision: string };

export type ErrorCode =
  | "invalid-input"
  | "unauthorized"
  | "not-found"
  | "repository-conflict"
  | "revision-conflict"
  | "too-large"
  | "internal"
  | "download-failed"
  | "unavailable";
export const ERROR_STATUS: Record<ErrorCode, number> = {
  "invalid-input": 400,
  unauthorized: 401,
  "not-found": 404,
  "repository-conflict": 409,
  "revision-conflict": 409,
  "too-large": 413,
  internal: 500,
  "download-failed": 502,
  unavailable: 503,
};
export type ErrorBody = { error: { code: ErrorCode; message: string } };

export const MAX_BODY_BYTES = 1_048_576;
/** The longest `ifRevision`, `writeId`, or `runner` value. */
export const MAX_ID_LENGTH = 200;
