import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openCloneLocalLedger } from "./clone-local.ts";
import {
  EventLedgerError,
  type EventLedger,
  type NewLedgerEvent,
} from "./types.ts";

const now = () => new Date("2026-12-14T10:00:00.000Z");
const runner = { name: "host", instanceId: "i-1" };

async function ledger(t: TestContext): Promise<EventLedger> {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-usage-events-"));
  const opened = await openCloneLocalLedger({
    path: join(dir, "ledger.sqlite"),
    now,
  });
  t.after(async () => {
    await opened.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return opened;
}

const recorded = {
  source: "issue-7/20261201-100000-aaaa",
  file: "sessions/1/session.jsonl",
  phase: "planning",
  provider: "openai-codex",
  model: "gpt-5.6-sol",
  inputTokens: 4422,
  outputTokens: 140,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0.02631,
  unpriced: false,
};

function event(
  type: NewLedgerEvent["type"],
  payload: unknown,
  key = "k-1",
): NewLedgerEvent {
  return {
    type,
    payload,
    idempotencyKey: key,
    occurredAt: "2026-12-01T10:00:00.000Z",
    runner,
  } as NewLedgerEvent;
}

async function rejectsInvalid(
  ledger: EventLedger,
  value: NewLedgerEvent,
): Promise<void> {
  await assert.rejects(ledger.append([value]), (error: unknown) => {
    assert.ok(error instanceof EventLedgerError, String(error));
    assert.equal(error.code, "invalid-event", error.message);
    return true;
  });
}

test("usage.recorded appends and reads back, with and without a model", async (t) => {
  const opened = await ledger(t);
  const { provider: _provider, model: _model, ...bare } = recorded;
  await opened.append([
    event("usage.recorded", recorded, "a"),
    event("usage.recorded", bare, "b"),
  ]);
  const events = await opened.readAfter(0);
  assert.deepEqual(
    events.map((stored) => stored.payload),
    [recorded, bare],
  );
});

test("usage.recorded rejects bad payloads", async (t) => {
  const opened = await ledger(t);
  const { cacheReadTokens: _cacheRead, ...withoutCacheRead } = recorded;
  const cases: unknown[] = [
    withoutCacheRead,
    { ...recorded, extra: 1 },
    { ...recorded, costUsd: -1 },
    { ...recorded, inputTokens: Number.NaN },
    {
      ...recorded,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    { ...recorded, costUsd: 0, unpriced: false },
    { ...recorded, costUsd: 0.5, unpriced: true },
    { ...recorded, phase: "review" },
  ];
  for (const payload of cases)
    await rejectsInvalid(opened, event("usage.recorded", payload));
  assert.deepEqual(await opened.readAfter(0), []);
});

test("usage.recorded accepts Unpriced usage", async (t) => {
  const opened = await ledger(t);
  const unpriced = { ...recorded, costUsd: 0, unpriced: true };
  await opened.append([event("usage.recorded", unpriced)]);
  assert.deepEqual((await opened.readAfter(0))[0]?.payload, unpriced);
});

test("usage.faulted needs a known reason and a positive line", async (t) => {
  const opened = await ledger(t);
  const fault = {
    source: "triage/20261201-090000-cccc",
    reason: "unreadable",
    detail: "The folder cannot be read.",
  };
  await opened.append([event("usage.faulted", fault)]);
  assert.deepEqual((await opened.readAfter(0))[0]?.payload, fault);
  await rejectsInvalid(
    opened,
    event("usage.faulted", { ...fault, reason: "other" }, "k-2"),
  );
  await rejectsInvalid(
    opened,
    event("usage.faulted", { ...fault, file: "a.jsonl", line: 0 }, "k-3"),
  );
});

test("usage.fault-cleared needs a fault key", async (t) => {
  const opened = await ledger(t);
  await rejectsInvalid(
    opened,
    event("usage.fault-cleared", { source: "triage/x", faultKey: "" }),
  );
  await opened.append([
    event("usage.fault-cleared", { source: "triage/x", faultKey: "f" }),
  ]);
  assert.equal((await opened.readAfter(0)).length, 1);
});
