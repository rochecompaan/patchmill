import { EventLedgerError, type NewLedgerEvent } from "./types.ts";

/** One event type: its current version, validation, and upcasters. */
export type EventDefinition = {
  type: string;
  /** The current version, starting at 1. */
  version: number;
  /** The oldest stored version that readers accept. */
  oldestVersion: number;
  /** The envelope fields that the type requires. */
  envelope: { issue: boolean; runAttemptId: boolean };
  /** Parses a payload at the current version; throws on bad input. */
  parse(payload: unknown): unknown;
  /** `upcast[n]` maps a version `n` payload to version `n + 1`. */
  upcast: Record<number, (payload: unknown) => unknown>;
};

export type EventCatalog = ReadonlyMap<string, EventDefinition>;

export function eventCatalog(definitions: EventDefinition[]): EventCatalog {
  const catalog = new Map<string, EventDefinition>();
  for (const definition of definitions) {
    if (catalog.has(definition.type))
      throw new Error(`Duplicate event type ${definition.type}.`);
    catalog.set(definition.type, definition);
  }
  return catalog;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks that `value` is an object with exactly these keys, apart from the
 * optional ones, and returns it. Payload parsers use it to reject accidental
 * fields.
 */
export function payloadRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("the payload is not an object");
  for (const key of required)
    if (!(key in value)) throw new Error(`the payload has no ${key}`);
  for (const key of Object.keys(value))
    if (!required.includes(key) && !optional.includes(key))
      throw new Error(`the payload has an unknown key ${key}`);
  return value;
}

export function nonEmptyString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${name} must be a non-empty string`);
  // SQLite stores text as UTF-8, which cannot hold a lone surrogate.
  if (!value.isWellFormed())
    throw new Error(`${name} must be well-formed Unicode`);
  return value;
}

function invalid(message: string): EventLedgerError {
  return new EventLedgerError(
    "invalid-event",
    `Invalid ledger event: ${message}.`,
  );
}

function optionalString(
  value: Record<string, unknown>,
  key: string,
): string | undefined {
  if (value[key] === undefined) return undefined;
  return nonEmptyString(value[key], key);
}

/**
 * Validates an event for an append. Returns the event with its parsed payload
 * and the current version of its type.
 */
export function validateNewEvent(
  catalog: EventCatalog,
  event: unknown,
): { event: NewLedgerEvent; version: number } {
  if (!isRecord(event)) throw invalid("the event is not an object");
  const type = event.type;
  if (typeof type !== "string") throw invalid("the type is not a string");
  const definition = catalog.get(type);
  if (!definition) throw invalid(`unknown type ${type}`);
  try {
    const idempotencyKey = nonEmptyString(
      event.idempotencyKey,
      "idempotencyKey",
    );
    const occurredAt = event.occurredAt;
    if (
      typeof occurredAt !== "string" ||
      Number.isNaN(Date.parse(occurredAt)) ||
      new Date(occurredAt).toISOString() !== occurredAt
    )
      throw new Error("occurredAt must be an ISO 8601 timestamp");
    if (!isRecord(event.runner)) throw new Error("runner must be an object");
    const runner = {
      name: nonEmptyString(event.runner.name, "runner.name"),
      instanceId: nonEmptyString(event.runner.instanceId, "runner.instanceId"),
    };
    const issue = event.issue;
    if (
      issue !== undefined &&
      (typeof issue !== "number" || !Number.isSafeInteger(issue) || issue < 1)
    )
      throw new Error("issue must be a positive integer");
    const runAttemptId = optionalString(event, "runAttemptId");
    const correlationId = optionalString(event, "correlationId");
    const causationId = optionalString(event, "causationId");
    if (definition.envelope.issue && issue === undefined)
      throw new Error(`${type} requires issue`);
    if (definition.envelope.runAttemptId && runAttemptId === undefined)
      throw new Error(`${type} requires runAttemptId`);
    let payload: unknown;
    try {
      payload = definition.parse(event.payload);
    } catch (error) {
      throw new Error(`${type}: ${(error as Error).message}`, {
        cause: error,
      });
    }
    const parsed = {
      type,
      payload,
      idempotencyKey,
      occurredAt,
      runner,
      ...(issue !== undefined ? { issue } : {}),
      ...(runAttemptId !== undefined ? { runAttemptId } : {}),
      ...(correlationId !== undefined ? { correlationId } : {}),
      ...(causationId !== undefined ? { causationId } : {}),
    };
    // The catalog decides the type set; test catalogs add types of their own.
    return { event: parsed as NewLedgerEvent, version: definition.version };
  } catch (error) {
    if (error instanceof EventLedgerError) throw error;
    throw new EventLedgerError(
      "invalid-event",
      `Invalid ledger event: ${(error as Error).message}.`,
      { cause: error },
    );
  }
}

/**
 * Brings a stored payload to the current version of its type. Throws
 * `unsupported-event` for an unknown type or a version it cannot upcast.
 */
export function upcastStored(
  catalog: EventCatalog,
  type: string,
  version: number,
  payload: unknown,
): { version: number; payload: unknown } {
  const unsupported = (reason: string, cause?: unknown) =>
    new EventLedgerError(
      "unsupported-event",
      `Unsupported ledger event ${type} version ${version}: ${reason}.`,
      cause === undefined ? {} : { cause },
    );
  const definition = catalog.get(type);
  if (!definition) throw unsupported("this Patchmill does not know the type");
  if (version > definition.version)
    throw unsupported(`the newest known version is ${definition.version}`);
  if (version < definition.oldestVersion)
    throw unsupported(
      `the oldest readable version is ${definition.oldestVersion}`,
    );
  let current = payload;
  for (let step = version; step < definition.version; step += 1) {
    const upcast = definition.upcast[step];
    if (!upcast) throw unsupported(`no upcaster from version ${step}`);
    try {
      current = upcast(current);
    } catch (error) {
      throw unsupported(
        `the upcast failed: ${(error as Error).message}`,
        error,
      );
    }
  }
  try {
    return { version: definition.version, payload: definition.parse(current) };
  } catch (error) {
    throw unsupported(
      `the payload is invalid: ${(error as Error).message}`,
      error,
    );
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}

/**
 * The content that two appends with one idempotency key must share. Runner
 * identity and `recordedAt` are not part of it.
 */
export function replayFingerprint(
  event: Pick<
    NewLedgerEvent,
    | "type"
    | "payload"
    | "occurredAt"
    | "issue"
    | "runAttemptId"
    | "correlationId"
    | "causationId"
  >,
): string {
  return JSON.stringify(
    canonical({
      type: event.type,
      payload: event.payload,
      occurredAt: event.occurredAt,
      issue: event.issue,
      runAttemptId: event.runAttemptId,
      correlationId: event.correlationId,
      causationId: event.causationId,
    }),
  );
}
