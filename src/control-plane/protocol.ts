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

export type TriageLockTakeRequest = {
  repository: string;
  lockId: string;
  holder: string;
  /** Default true: take the lock only when triage is due. */
  requireDue?: boolean;
};
export type TriageLockRenewRequest = { repository: string; lockId: string };
export type TriageLockReleaseRequest = {
  repository: string;
  lockId: string;
  finished: boolean;
};
export type TriageLockForceReleaseRequest = {
  repository: string;
  force: true;
  requester: string;
  reason: string;
};
export type TriageLockTakeResponse =
  | { result: "held"; since: string; leaseEndsAt: string }
  | { result: "busy"; holder: string; since: string }
  | { result: "none" };
export type TriageLockRenewResponse = { leaseEndsAt: string };
export type TriageLockReleaseResponse = { result: "released" };
export type TriageLockForceReleaseResponse =
  | { result: "released"; holder: string }
  | { result: "free" };

export type AssignmentState = "active" | "completed" | "abandoned";
export type AssignmentMode = "unattended" | "interactive";
export type Assignment = {
  id: string;
  issue: number;
  runner: string;
  state: AssignmentState;
  mode: AssignmentMode;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  abandonedAt?: string;
  abandonedBy?: string;
  abandonReason?: string;
};
/** An active assignment with the issue's title, status, and state. */
export type AssignmentRow = Assignment & {
  title: string;
  status: IssueRecord["status"];
  issueState: "open" | "closed";
};
export type NextAssignmentRequest = {
  repository: string;
  runner: string;
  mode: AssignmentMode;
};
export type NextAssignmentResponse =
  | { result: "assigned"; assignment: Assignment; issue: IssueRecord }
  | { result: "none" }
  | { result: "at-capacity" };
export type AssignmentsResponse = { assignments: AssignmentRow[] };
export type CompleteAssignmentRequest = { repository: string; runner: string };
export type AbandonAssignmentRequest = {
  repository: string;
  requester: string;
  reason: string;
  /** Set for a hand-back: the runner must own the assignment. */
  runner?: string;
};
export type PauseAssignmentRequest = { repository: string; requester: string };
export type AssignmentResponse = { assignment: Assignment };
/** The default Runner capacity. */
export const DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER = 3;

export type ErrorCode =
  | "invalid-input"
  | "unauthorized"
  | "not-found"
  | "repository-conflict"
  | "revision-conflict"
  | "lock-conflict"
  | "ownership-conflict"
  | "lifecycle-conflict"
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
  "lock-conflict": 409,
  "ownership-conflict": 409,
  "lifecycle-conflict": 409,
  "too-large": 413,
  internal: 500,
  "download-failed": 502,
  unavailable: 503,
};
export type ErrorBody = { error: { code: ErrorCode; message: string } };

export const MAX_BODY_BYTES = 1_048_576;
/** The longest `ifRevision`, `writeId`, `runner`, `lockId`, or `holder` value. */
export const MAX_ID_LENGTH = 200;
/** The longest reason of a forced triage lock release or an abandonment. */
export const MAX_REASON_LENGTH = 1000;
