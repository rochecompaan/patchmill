import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  eventCatalog,
  nonEmptyString,
  payloadRecord,
  type EventCatalog,
  type EventDefinition,
} from "../src/ledger/catalog.ts";
import { EVENT_CATALOG } from "../src/ledger/events.ts";
import {
  EventLedgerError,
  type EventLedger,
  type EventLedgerErrorCode,
  type LedgerEvent,
  type NewLedgerEvent,
  type RunnerIdentity,
} from "../src/ledger/types.ts";

/** What a backend gives the contract suite. */
export type EventLedgerHarness = {
  /** Opens the one shared store of this test, again on each call. */
  open(catalog?: EventCatalog): Promise<EventLedger>;
  /** Damages the shared store. The suite closes every handle first. */
  corrupt(): Promise<void>;
};

function testNoted(definition: Partial<EventDefinition>): EventDefinition {
  return {
    type: "test.noted",
    version: 1,
    oldestVersion: 1,
    envelope: { issue: false, runAttemptId: false },
    parse(value) {
      const payload = payloadRecord(value, ["note"]);
      return { note: nonEmptyString(payload.note, "note") };
    },
    upcast: {},
    ...definition,
  };
}

const NOTED_V2: Partial<EventDefinition> = {
  version: 2,
  parse(value) {
    const payload = payloadRecord(value, ["text"]);
    return { text: nonEmptyString(payload.text, "text") };
  },
  upcast: {
    1: (value) => ({ text: payloadRecord(value, ["note"]).note }),
  },
};

/** `EVENT_CATALOG` plus `test.noted` version 1, `{ note }`. */
export const TEST_CATALOG_V1: EventCatalog = eventCatalog([
  ...EVENT_CATALOG.values(),
  testNoted({}),
]);

/** `EVENT_CATALOG` plus `test.noted` version 2, `{ text }`, with an upcaster. */
export const TEST_CATALOG_V2: EventCatalog = eventCatalog([
  ...EVENT_CATALOG.values(),
  testNoted(NOTED_V2),
]);

const RUNNER_A: RunnerIdentity = { name: "runner-a", instanceId: "a-1" };
const RUNNER_B: RunnerIdentity = { name: "runner-b", instanceId: "b-1" };
const AT = "2026-12-12T10:00:00.000Z";

/** The only cast for test-only event types. */
export function testEvent(fields: Record<string, unknown>): NewLedgerEvent {
  return {
    occurredAt: AT,
    runner: RUNNER_A,
    ...fields,
  } as unknown as NewLedgerEvent;
}

export function testPayload(event: LedgerEvent): unknown {
  return event.payload;
}

function started(key: string, runner = RUNNER_A, at = AT): NewLedgerEvent {
  return {
    type: "runner.started",
    payload: { pid: 42, host: "host-1" },
    idempotencyKey: key,
    occurredAt: at,
    runner,
  };
}

async function rejectsWith(
  promise: Promise<unknown>,
  code: EventLedgerErrorCode,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof EventLedgerError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });
}

async function head(ledger: EventLedger): Promise<number> {
  return (await ledger.summary()).position;
}

/**
 * The behavior that every Event ledger backend must have. `harness` gives one
 * fresh shared store per test.
 */
export function eventLedgerContract(
  name: string,
  harness: (t: TestContext) => Promise<EventLedgerHarness>,
): void {
  async function setup(t: TestContext) {
    const store = await harness(t);
    const handles: EventLedger[] = [];
    t.after(() => Promise.all(handles.map((handle) => handle.close())));
    return {
      corrupt: () => store.corrupt(),
      async open(catalog?: EventCatalog) {
        const ledger = await store.open(catalog);
        handles.push(ledger);
        return ledger;
      },
      async closeAll() {
        await Promise.all(handles.map((handle) => handle.close()));
      },
    };
  }

  test(`${name}: atomic batch append`, async (t) => {
    const ledger = await (await setup(t)).open();
    const results = await ledger.append([
      started("k1"),
      started("k2"),
      started("k3"),
    ]);
    assert.deepEqual(
      results.map((result) => [result.event.position, result.replayed]),
      [
        [1, false],
        [2, false],
        [3, false],
      ],
    );
    assert.equal(new Set(results.map((r) => r.event.recordedAt)).size, 1);
    assert.equal(results[0]!.event.ledgerId, ledger.ledgerId);
    assert.equal(results[0]!.event.schemaVersion, 1);
    await rejectsWith(
      ledger.append([started("k4"), { ...started("k5"), issue: -1 }]),
      "invalid-event",
    );
    assert.deepEqual(await ledger.readAfter(3), []);
    assert.deepEqual(await ledger.append([]), []);
  });

  test(`${name}: contiguous positions across handles`, async (t) => {
    const store = await setup(t);
    const [first, second] = [await store.open(), await store.open()];
    await Promise.all(
      [first, second].flatMap((ledger, h) =>
        Array.from({ length: 10 }, (_, b) =>
          ledger.append([started(`h${h}-b${b}-1`), started(`h${h}-b${b}-2`)]),
        ),
      ),
    );
    const positions = (await first.readAfter(0)).map((e) => e.position);
    assert.deepEqual(
      positions,
      Array.from({ length: 40 }, (_, i) => i + 1),
    );
  });

  test(`${name}: idempotent replay`, async (t) => {
    const ledger = await (await setup(t)).open();
    const [original] = await ledger.append([started("k1")]);
    const [again] = await ledger.append([started("k1")]);
    assert.equal(again!.replayed, true);
    assert.equal(again!.event.eventId, original!.event.eventId);
    assert.equal(again!.event.position, original!.event.position);
    const [otherRunner] = await ledger.append([started("k1", RUNNER_B)]);
    assert.equal(otherRunner!.replayed, true);
    assert.deepEqual(otherRunner!.event.runner, RUNNER_A);

    const finished = (payload: Record<string, unknown>): NewLedgerEvent =>
      ({
        type: "run-attempt.finished",
        payload,
        idempotencyKey: "finish-1",
        occurredAt: AT,
        runner: RUNNER_A,
        issue: 7,
        runAttemptId: "r1",
      }) as NewLedgerEvent;
    await ledger.append([finished({ status: "stopped", label: "done" })]);
    const [reordered] = await ledger.append([
      finished({ label: "done", status: "stopped" }),
    ]);
    assert.equal(reordered!.replayed, true);

    const before = await head(ledger);
    const mixed = await ledger.append([started("k1"), started("k-new")]);
    assert.deepEqual(
      mixed.map((result) => result.replayed),
      [true, false],
    );
    assert.equal(await head(ledger), before + 1);
    assert.equal(mixed[1]!.event.position, before + 1);
  });

  test(`${name}: a key repeated inside one batch`, async (t) => {
    const ledger = await (await setup(t)).open();
    const results = await ledger.append([started("k1"), started("k1")]);
    assert.deepEqual(
      results.map((result) => result.replayed),
      [false, true],
    );
    assert.equal(results[1]!.event.eventId, results[0]!.event.eventId);
    assert.equal((await ledger.readAfter(0)).length, 1);

    await rejectsWith(
      ledger.append([
        started("k2"),
        started("k2", RUNNER_A, "2026-12-12T11:00:00.000Z"),
      ]),
      "idempotency-conflict",
    );
    assert.equal((await ledger.readAfter(0)).length, 1);
  });

  test(`${name}: conflicting replay`, async (t) => {
    const ledger = await (await setup(t)).open();
    await ledger.append([started("k1")]);
    await rejectsWith(
      ledger.append([
        started("k-new"),
        testEvent({
          ...started("k1"),
          payload: { pid: 43, host: "host-1" },
        }),
      ]),
      "idempotency-conflict",
    );
    assert.equal(await head(ledger), 1);
  });

  test(`${name}: cursor reads`, async (t) => {
    const store = await setup(t);
    const ledger = await store.open();
    await ledger.append(["a", "b", "c", "d", "e"].map((key) => started(key)));
    assert.deepEqual(
      (await ledger.readAfter(2)).map((event) => event.position),
      [3, 4, 5],
    );
    assert.deepEqual(
      (await ledger.readAfter(0, { limit: 2 })).map((e) => e.position),
      [1, 2],
    );
    const events = await ledger.readAfter(0);
    assert.deepEqual(events[0], {
      ...started("a"),
      eventId: events[0]!.eventId,
      position: 1,
      schemaVersion: 1,
      recordedAt: events[0]!.recordedAt,
      ledgerId: ledger.ledgerId,
    });
    await ledger.close();
    const reopened = await store.open();
    assert.equal(reopened.ledgerId, ledger.ledgerId);
    assert.deepEqual(await reopened.readAfter(0), events);
  });

  test(`${name}: upcasts older versions`, async (t) => {
    const store = await setup(t);
    const v1 = await store.open(TEST_CATALOG_V1);
    const noted = (payload: unknown) =>
      testEvent({ type: "test.noted", payload, idempotencyKey: "n1" });
    await v1.append([noted({ note: "a" })]);
    await v1.close();
    const v2 = await store.open(TEST_CATALOG_V2);
    const [event] = await v2.readAfter(0);
    assert.equal(event!.schemaVersion, 2);
    assert.deepEqual(testPayload(event!), { text: "a" });
    const [replay] = await v2.append([noted({ text: "a" })]);
    assert.equal(replay!.replayed, true);
    assert.equal(replay!.event.position, 1);
  });

  test(`${name}: rejects unsupported events`, async (t) => {
    const store = await setup(t);
    const v1 = await store.open(TEST_CATALOG_V1);
    await v1.append([
      testEvent({
        type: "test.noted",
        payload: { note: "a" },
        idempotencyKey: "n1",
      }),
    ]);
    await v1.close();
    await rejectsWith((await store.open()).readAfter(0), "unsupported-event");
    const strict = eventCatalog([
      ...EVENT_CATALOG.values(),
      testNoted({ ...NOTED_V2, oldestVersion: 2 }),
    ]);
    await rejectsWith(
      (await store.open(strict)).readAfter(0),
      "unsupported-event",
    );
  });

  test(`${name}: summary`, async (t) => {
    const ledger = await (await setup(t)).open();
    assert.deepEqual(await ledger.summary(), {
      ledgerId: ledger.ledgerId,
      position: 0,
      runners: [],
      openRunAttempts: [],
    });
    const attempt = (
      type: "run-attempt.started" | "run-attempt.finished",
      issue: number,
      runAttemptId: string,
      at: string,
    ): NewLedgerEvent =>
      type === "run-attempt.started"
        ? {
            type,
            payload: {},
            idempotencyKey: `${type}-${runAttemptId}`,
            occurredAt: at,
            runner: RUNNER_B,
            issue,
            runAttemptId,
          }
        : {
            type,
            payload: { status: "stopped", label: "needsInfo" },
            idempotencyKey: `${type}-${runAttemptId}`,
            occurredAt: at,
            runner: RUNNER_B,
            issue,
            runAttemptId,
          };
    await ledger.append([
      started("a-start", RUNNER_A, "2026-12-12T10:00:00.000Z"),
      {
        type: "runner.stopped",
        payload: { result: "fatal", reason: "boom" },
        idempotencyKey: "a-stop",
        occurredAt: "2026-12-12T10:05:00.000Z",
        runner: RUNNER_A,
      },
      started("b-start", RUNNER_B, "2026-12-12T10:10:00.000Z"),
      attempt("run-attempt.started", 7, "r1", "2026-12-12T10:11:00.000Z"),
      attempt("run-attempt.finished", 7, "r1", "2026-12-12T10:12:00.000Z"),
      attempt("run-attempt.started", 8, "r2", "2026-12-12T10:13:00.000Z"),
    ]);
    assert.deepEqual(await ledger.summary(), {
      ledgerId: ledger.ledgerId,
      position: 6,
      runners: [
        {
          ...RUNNER_A,
          startedAt: "2026-12-12T10:00:00.000Z",
          stopped: { at: "2026-12-12T10:05:00.000Z", result: "fatal" },
        },
        { ...RUNNER_B, startedAt: "2026-12-12T10:10:00.000Z" },
      ],
      openRunAttempts: [
        {
          issue: 8,
          runAttemptId: "r2",
          runner: RUNNER_B,
          startedAt: "2026-12-12T10:13:00.000Z",
          position: 6,
        },
      ],
    });
  });

  test(`${name}: summary keys Run attempts by issue`, async (t) => {
    const ledger = await (await setup(t)).open();
    const attempt = (
      type: "run-attempt.started" | "run-attempt.finished",
      issue: number,
    ): NewLedgerEvent =>
      type === "run-attempt.started"
        ? {
            type,
            payload: {},
            idempotencyKey: `${type}-${issue}`,
            occurredAt: AT,
            runner: RUNNER_A,
            issue,
            runAttemptId: "same",
          }
        : {
            type,
            payload: { status: "completed" },
            idempotencyKey: `${type}-${issue}`,
            occurredAt: AT,
            runner: RUNNER_A,
            issue,
            runAttemptId: "same",
          };
    await ledger.append([
      attempt("run-attempt.started", 7),
      attempt("run-attempt.started", 8),
      attempt("run-attempt.finished", 8),
    ]);
    assert.deepEqual(
      (await ledger.summary()).openRunAttempts.map((open) => open.issue),
      [7],
    );
  });

  test(`${name}: summary rejects unsupported lifecycle events`, async (t) => {
    const store = await setup(t);
    const ledger = await store.open();
    await ledger.append([started("k1")]);
    await ledger.close();
    const withoutStarted = eventCatalog(
      [...EVENT_CATALOG.values()].filter(
        (definition) => definition.type !== "runner.started",
      ),
    );
    await rejectsWith(
      (await store.open(withoutStarted)).summary(),
      "unsupported-event",
    );
  });

  test(`${name}: fails closed on a corrupt store`, async (t) => {
    const store = await setup(t);
    await (await store.open()).append([started("k1")]);
    await store.closeAll();
    await store.corrupt();
    await rejectsWith(store.open(), "corrupt");
  });

  test(`${name}: validates envelopes`, async (t) => {
    const ledger = await (await setup(t)).open();
    const attemptStarted: NewLedgerEvent = {
      type: "run-attempt.started",
      payload: {},
      idempotencyKey: "rs",
      occurredAt: AT,
      runner: RUNNER_A,
      issue: 7,
      runAttemptId: "r1",
    };
    const { issue: _issue, ...withoutIssue } = attemptStarted;
    const { runAttemptId: _id, ...withoutAttempt } = attemptStarted;
    const invalid: NewLedgerEvent[] = [
      started(""),
      { ...started("k"), occurredAt: "yesterday" },
      { ...started("k"), occurredAt: "2026-12-12T10:00:00Z" },
      { ...started("k"), issue: 0 },
      started("k", { name: "runner-a", instanceId: "" }),
      { ...started("k"), correlationId: "broken \ud800 text" },
      started("\udc00"),
      testEvent({ type: "test.unknown", payload: {}, idempotencyKey: "k" }),
      withoutIssue as NewLedgerEvent,
      withoutAttempt as NewLedgerEvent,
    ];
    for (const event of invalid)
      await rejectsWith(ledger.append([event]), "invalid-event");
    assert.equal(await head(ledger), 0);
    await ledger.append([attemptStarted]);
    assert.equal(await head(ledger), 1);
  });

  test(`${name}: validates payloads`, async (t) => {
    const ledger = await (await setup(t)).open();
    const base = { occurredAt: AT, runner: RUNNER_A };
    const attempt = { issue: 7, runAttemptId: "r1" };
    const invalid = [
      testEvent({
        ...base,
        type: "runner.started",
        payload: { pid: 1, host: "h", extra: true },
        idempotencyKey: "p1",
      }),
      testEvent({
        ...base,
        ...attempt,
        type: "run-attempt.finished",
        payload: { status: "stopped" },
        idempotencyKey: "p2",
      }),
      testEvent({
        ...base,
        type: "runner.stopped",
        payload: { result: "fatal" },
        idempotencyKey: "p3",
      }),
    ];
    for (const event of invalid)
      await rejectsWith(ledger.append([event]), "invalid-event");
    assert.equal(await head(ledger), 0);
    const valid: NewLedgerEvent[] = [
      started("v1"),
      {
        ...base,
        type: "runner.stopped",
        payload: { result: "stopped" },
        idempotencyKey: "v2",
      },
      {
        ...base,
        ...attempt,
        type: "run-attempt.started",
        payload: {},
        idempotencyKey: "v3",
      },
      {
        ...base,
        ...attempt,
        type: "run-attempt.finished",
        payload: { status: "completed" },
        idempotencyKey: "v4",
      },
    ];
    const results = await ledger.append(valid);
    assert.deepEqual(
      results.map((result) => result.event.type),
      [
        "runner.started",
        "runner.stopped",
        "run-attempt.started",
        "run-attempt.finished",
      ],
    );
  });

  test(`${name}: validates workflow events`, async (t) => {
    const ledger = await (await setup(t)).open();
    const workflowStarted = {
      runId: "w1",
      workflow: "flow",
      commit: "c0ffee",
      digest: "d1",
    };
    const changed = {
      runId: "w1",
      step: "one",
      visit: 1,
      exit: "done",
      goto: "two",
      by: "script",
      note: "n".repeat(2000),
      guard: "passed",
    };
    const { goto: _goto, ...withoutTarget } = changed;
    const event = (type: string, payload: unknown, idempotencyKey = "w") =>
      testEvent({ type, payload, idempotencyKey });
    const invalid = [
      event("workflow-run.started", { ...workflowStarted, extra: true }),
      event("workflow-run.started", { ...workflowStarted, digest: "" }),
      event("workflow-step.changed", { ...changed, extra: true }),
      event("workflow-step.changed", { ...changed, note: "n".repeat(2001) }),
      event("workflow-step.changed", { ...changed, visit: 0 }),
      event("workflow-step.changed", { ...changed, by: "nobody" }),
      event("workflow-step.changed", { ...changed, guard: "failed" }),
      event("workflow-step.changed", { ...changed, end: "done" }),
      event("workflow-step.changed", withoutTarget),
      event("workflow-step.changed", { ...withoutTarget, end: "ready" }),
    ];
    for (const bad of invalid)
      await rejectsWith(ledger.append([bad]), "invalid-event");
    assert.equal(await head(ledger), 0);
    const { exit: _exit, note: _note, ...moved } = changed;
    const valid = [
      event("workflow-run.started", workflowStarted, "w1"),
      event("workflow-step.changed", changed, "w2"),
      event("workflow-step.changed", { ...moved, guard: "skipped" }, "w3"),
      event("workflow-step.changed", { ...withoutTarget, end: "done" }, "w4"),
    ];
    await ledger.append(valid);
    assert.deepEqual(
      (await ledger.readAfter(0)).map(testPayload),
      valid.map((sent) => sent.payload),
    );
  });
}
