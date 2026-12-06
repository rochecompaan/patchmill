import { ApiError, id, invalid } from "./api-errors.ts";
import type { ControlPlaneLog } from "./log.ts";
import {
  MAX_REASON_LENGTH,
  type TriageLockForceReleaseResponse,
  type TriageLockReleaseResponse,
  type TriageLockRenewResponse,
  type TriageLockTakeResponse,
} from "./protocol.ts";
import type { ControlPlaneStore } from "./store.ts";

export type TriageLockStore = Pick<
  ControlPlaneStore,
  | "takeTriageLock"
  | "renewTriageLock"
  | "releaseTriageLock"
  | "forceReleaseTriageLock"
  | "triageLock"
>;

type Answer = { status: number; body: unknown };
/** What every store lock result reports besides its kind. */
type Effects = { expired?: { holder: string }; dueSet: boolean };

const lost = () =>
  new ApiError("lock-conflict", "The triage lock is not held by this lock ID.");

function flag(value: unknown, name: string, fallback?: boolean): boolean {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "boolean") throw invalid(`${name} must be a boolean.`);
  return value;
}

/**
 * Logs what a lock operation changed. Lines carry the holder, never the lock
 * ID, because the lock ID lets a caller act as the holder.
 */
function logEffects(
  log: ControlPlaneLog,
  effects: Effects,
  cause: "expired" | "unfinished" | "forced",
): void {
  if (effects.expired)
    log({
      level: "warn",
      op: "triage-lock",
      result: "expired",
      holder: effects.expired.holder,
    });
  if (effects.dueSet)
    log({
      level: "info",
      op: "due",
      result: "set",
      cause: effects.expired ? "expired" : cause,
    });
}

function take(
  body: Record<string, unknown>,
  store: TriageLockStore,
  log: ControlPlaneLog,
): TriageLockTakeResponse {
  const lockId = id(body.lockId, "lockId");
  const holder = id(body.holder, "holder");
  const requireDue = flag(body.requireDue, "requireDue", true);
  const result = store.takeTriageLock({ lockId, holder, requireDue });
  logEffects(log, result, "expired");
  if (result.kind === "busy")
    return { result: "busy", holder: result.holder, since: result.since };
  if (result.kind === "none") return { result: "none" };
  if (!result.retried)
    log({
      level: "info",
      op: "triage-lock",
      result: "taken",
      holder: result.holder,
      leaseEndsAt: result.leaseEndsAt,
    });
  return {
    result: "held",
    since: result.since,
    leaseEndsAt: result.leaseEndsAt,
  };
}

function renew(
  body: Record<string, unknown>,
  store: TriageLockStore,
  log: ControlPlaneLog,
): TriageLockRenewResponse {
  const lockId = id(body.lockId, "lockId");
  const result = store.renewTriageLock({ lockId });
  logEffects(log, result, "expired");
  if (result.kind === "lost") throw lost();
  return { leaseEndsAt: result.leaseEndsAt };
}

function release(
  body: Record<string, unknown>,
  store: TriageLockStore,
  log: ControlPlaneLog,
): TriageLockReleaseResponse | TriageLockForceReleaseResponse {
  const forced = body.force !== undefined;
  const plain = body.lockId !== undefined || body.finished !== undefined;
  const forcedFields =
    body.requester !== undefined || body.reason !== undefined;
  if (forced ? plain : forcedFields || !plain)
    throw invalid(
      "A release needs either lockId and finished, or force, requester, and reason.",
    );
  if (forced) {
    if (body.force !== true) throw invalid("force must be true.");
    const requester = id(body.requester, "requester");
    const reason = id(body.reason, "reason", MAX_REASON_LENGTH);
    const result = store.forceReleaseTriageLock();
    logEffects(log, result, "forced");
    if (result.kind === "free") return { result: "free" };
    log({
      level: "warn",
      op: "triage-lock",
      result: "forced",
      holder: result.holder,
      requester,
      reason,
    });
    return { result: "released", holder: result.holder };
  }
  const lockId = id(body.lockId, "lockId");
  const finished = flag(body.finished, "finished");
  const result = store.releaseTriageLock({ lockId, finished });
  logEffects(log, result, "unfinished");
  if (result.kind === "lost") throw lost();
  log({
    level: "info",
    op: "triage-lock",
    result: "released",
    holder: result.holder,
    finished,
  });
  return { result: "released" };
}

/**
 * Answers a POST under `/v1/triage/lock`, after the token and repository
 * checks. Returns undefined when the path is not a lock route.
 */
export function triageLockRoute(
  path: string,
  body: Record<string, unknown>,
  store: TriageLockStore,
  log: ControlPlaneLog,
): Answer | undefined {
  if (path === "/v1/triage/lock")
    return { status: 200, body: take(body, store, log) };
  if (path === "/v1/triage/lock/renew")
    return { status: 200, body: renew(body, store, log) };
  if (path === "/v1/triage/lock/release")
    return { status: 200, body: release(body, store, log) };
  return undefined;
}
