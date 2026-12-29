import { amount } from "../kernel/pi-usage-records.ts";
import { nonEmptyString, payloadRecord } from "./catalog.ts";
import type {
  UsageFaultClearedPayload,
  UsageFaultedPayload,
  UsageFaultReason,
  UsagePhase,
  UsageRecordedPayload,
} from "./types.ts";

const PHASES: readonly UsagePhase[] = [
  "planning",
  "implementation",
  "triage",
  "selection",
  "retro",
];
const REASONS: readonly UsageFaultReason[] = [
  "unreadable",
  "invalid-usage",
  "missing-cost",
  "conflict",
];

function count(value: unknown, name: string): number {
  if (!amount(value))
    throw new Error(`${name} must be a finite number that is not negative`);
  return value;
}

export function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T {
  if (!allowed.includes(value as T))
    throw new Error(`${name} must be one of ${allowed.join(", ")}`);
  return value as T;
}

export function optional(
  payload: Record<string, unknown>,
  key: string,
): Record<string, string> {
  return payload[key] === undefined
    ? {}
    : { [key]: nonEmptyString(payload[key], key) };
}

export function parseUsageRecorded(value: unknown): UsageRecordedPayload {
  const payload = payloadRecord(
    value,
    [
      "source",
      "file",
      "phase",
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
      "costUsd",
      "unpriced",
    ],
    ["provider", "model"],
  );
  const tokens = {
    inputTokens: count(payload.inputTokens, "inputTokens"),
    outputTokens: count(payload.outputTokens, "outputTokens"),
    cacheReadTokens: count(payload.cacheReadTokens, "cacheReadTokens"),
    cacheWriteTokens: count(payload.cacheWriteTokens, "cacheWriteTokens"),
  };
  if (Object.values(tokens).every((tokens) => tokens === 0))
    throw new Error("some token count must be above 0");
  const costUsd = count(payload.costUsd, "costUsd");
  if (typeof payload.unpriced !== "boolean")
    throw new Error("unpriced must be a boolean");
  if (payload.unpriced !== (costUsd === 0))
    throw new Error("unpriced must be true exactly when costUsd is 0");
  return {
    source: nonEmptyString(payload.source, "source"),
    file: nonEmptyString(payload.file, "file"),
    phase: oneOf(payload.phase, PHASES, "phase"),
    ...optional(payload, "provider"),
    ...optional(payload, "model"),
    ...tokens,
    costUsd,
    unpriced: payload.unpriced,
  };
}

export function parseUsageFaulted(value: unknown): UsageFaultedPayload {
  const payload = payloadRecord(
    value,
    ["source", "reason", "detail"],
    ["file", "line"],
  );
  const line = payload.line;
  if (
    line !== undefined &&
    (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1)
  )
    throw new Error("line must be a positive integer");
  return {
    source: nonEmptyString(payload.source, "source"),
    reason: oneOf(payload.reason, REASONS, "reason"),
    ...optional(payload, "file"),
    ...(line !== undefined ? { line } : {}),
    detail: nonEmptyString(payload.detail, "detail"),
  };
}

export function parseUsageFaultCleared(
  value: unknown,
): UsageFaultClearedPayload {
  const payload = payloadRecord(value, ["source", "faultKey"]);
  return {
    source: nonEmptyString(payload.source, "source"),
    faultKey: nonEmptyString(payload.faultKey, "faultKey"),
  };
}
