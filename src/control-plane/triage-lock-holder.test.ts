import assert from "node:assert/strict";
import { test } from "node:test";
import { ControlPlaneError, type TriageLockClient } from "./client.ts";
import type {
  TriageLockReleaseResponse,
  TriageLockRenewResponse,
  TriageLockTakeResponse,
} from "./protocol.ts";
import {
  holdTriageLock,
  TRIAGE_RENEW_INTERVAL_MS,
  TriageLockLostError,
  type TriageLockClock,
} from "./triage-lock-holder.ts";

const conflict = () =>
  new ControlPlaneError("conflict", "Control plane: lost", "lock-conflict");
const transport = () => new ControlPlaneError("transport", "down");

type Answer<T> = T | Error | Promise<T>;

/** A lock client that answers from queues and records each call. */
class FakeLockClient implements TriageLockClient {
  calls: string[] = [];
  lockIds: string[] = [];
  takes: Answer<TriageLockTakeResponse>[] = [];
  renewals: Answer<TriageLockRenewResponse>[] = [];
  releases: Answer<TriageLockReleaseResponse>[] = [];

  private async answer<T>(queue: Answer<T>[], fallback: T): Promise<T> {
    const next = queue.length ? queue.shift()! : fallback;
    if (next instanceof Error) throw next;
    return next;
  }
  takeTriageLock(input: { lockId: string; holder: string }) {
    this.calls.push(`take:${input.holder}`);
    this.lockIds.push(input.lockId);
    return this.answer(this.takes, {
      result: "held" as const,
      since: "s",
      leaseEndsAt: "e",
    });
  }
  renewTriageLock(input: { lockId: string }) {
    this.calls.push("renew");
    this.lockIds.push(input.lockId);
    return this.answer(this.renewals, { leaseEndsAt: "e" });
  }
  releaseTriageLock(input: { lockId: string; finished: boolean }) {
    this.calls.push(`release:${input.finished}`);
    this.lockIds.push(input.lockId);
    return this.answer(this.releases, { result: "released" as const });
  }
}

/** Runs interval callbacks only when a test calls tick(). */
class FakeClock implements TriageLockClock {
  timers = new Map<number, { fn: () => void; ms: number }>();
  private next = 1;
  setInterval(fn: () => void, ms: number) {
    const id = this.next++;
    this.timers.set(id, { fn, ms });
    return id;
  }
  clearInterval(handle: unknown) {
    this.timers.delete(handle as number);
  }
  tick() {
    for (const { fn } of [...this.timers.values()]) fn();
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function held(client = new FakeLockClient(), clock = new FakeClock()) {
  let ids = 0;
  const result = await holdTriageLock({
    client,
    holder: "alice",
    requireDue: false,
    clock,
    newLockId: () => `lock-${++ids}`,
  });
  assert.equal(result.kind, "held");
  if (result.kind !== "held") throw new Error("not held");
  return { client, clock, lock: result.lock };
}

test("a held lock renews every 60 s", async () => {
  const { client, clock } = await held();
  assert.deepEqual(
    [...clock.timers.values()].map((timer) => timer.ms),
    [TRIAGE_RENEW_INTERVAL_MS],
  );
  assert.equal(TRIAGE_RENEW_INTERVAL_MS, 60_000);
  clock.tick();
  await settle();
  clock.tick();
  await settle();
  assert.deepEqual(client.calls, ["take:alice", "renew", "renew"]);
  assert.deepEqual(new Set(client.lockIds), new Set(["lock-1"]));
});

test("a tick while a renewal is pending starts no second renewal", async () => {
  const client = new FakeLockClient();
  const { clock } = await held(client);
  let answer!: (value: TriageLockRenewResponse) => void;
  client.renewals.push(new Promise((resolve) => (answer = resolve)));
  clock.tick();
  clock.tick();
  assert.deepEqual(client.calls, ["take:alice", "renew"]);
  answer({ leaseEndsAt: "e" });
  await settle();
  clock.tick();
  assert.deepEqual(client.calls, ["take:alice", "renew", "renew"]);
});

test("a lock-conflict renewal aborts the signal and stops the timer", async () => {
  const client = new FakeLockClient();
  client.renewals.push(conflict());
  const { clock, lock } = await held(client);
  clock.tick();
  await settle();
  assert.equal(lock.signal.aborted, true);
  assert.ok(lock.signal.reason instanceof TriageLockLostError);
  assert.match(String(lock.signal.reason.message), /triage lock was lost/);
  assert.equal(clock.timers.size, 0);
});

test("a transport error in a renewal keeps the lock", async () => {
  const client = new FakeLockClient();
  client.renewals.push(transport(), new ControlPlaneError("unavailable", "x"));
  const { clock, lock } = await held(client);
  for (let i = 0; i < 3; i++) {
    clock.tick();
    await settle();
  }
  assert.equal(lock.signal.aborted, false);
  assert.deepEqual(client.calls, ["take:alice", "renew", "renew", "renew"]);
});

test("beforeWrite renews and throws on any error", async () => {
  const client = new FakeLockClient();
  const { lock } = await held(client);
  await lock.beforeWrite();
  assert.deepEqual(client.calls, ["take:alice", "renew"]);
  client.renewals.push(transport());
  await assert.rejects(lock.beforeWrite(), /down/);
  assert.equal(lock.signal.aborted, false, "a transport error is not a loss");
});

test("a lock-conflict from beforeWrite throws and aborts the signal", async () => {
  const client = new FakeLockClient();
  client.renewals.push(conflict());
  const { lock, clock } = await held(client);
  await assert.rejects(
    lock.beforeWrite(),
    (error: unknown) =>
      error instanceof ControlPlaneError && error.code === "lock-conflict",
  );
  assert.equal(lock.signal.aborted, true);
  assert.equal(clock.timers.size, 0);
  await assert.rejects(lock.beforeWrite(), TriageLockLostError);
});

test("a renewal answer after release started is ignored", async () => {
  const client = new FakeLockClient();
  const { clock, lock } = await held(client);
  let fail!: (error: Error) => void;
  client.renewals.push(new Promise((_, reject) => (fail = reject)));
  clock.tick();
  const releasing = lock.release(true);
  fail(conflict());
  assert.equal(await releasing, undefined);
  await settle();
  assert.equal(lock.signal.aborted, false);
  assert.deepEqual(client.calls, ["take:alice", "renew", "release:true"]);
});

test("a take lost by transport is retried once with the same lock ID", async () => {
  const client = new FakeLockClient();
  client.takes.push(transport());
  await held(client);
  assert.deepEqual(client.calls, ["take:alice", "take:alice"]);
  assert.deepEqual(client.lockIds, ["lock-1", "lock-1"]);

  const failing = new FakeLockClient();
  failing.takes.push(transport(), transport());
  await assert.rejects(
    holdTriageLock({
      client: failing,
      holder: "alice",
      requireDue: false,
      clock: new FakeClock(),
    }),
    /down/,
  );
  assert.equal(failing.calls.length, 2);
});

test("a take that fails otherwise is not retried", async () => {
  const client = new FakeLockClient();
  client.takes.push(new ControlPlaneError("unauthorized", "no"));
  await assert.rejects(
    holdTriageLock({
      client,
      holder: "alice",
      requireDue: true,
      clock: new FakeClock(),
    }),
    /no/,
  );
  assert.equal(client.calls.length, 1);
});

test("busy and none pass through and start no timer", async () => {
  const client = new FakeLockClient();
  const clock = new FakeClock();
  client.takes.push(
    { result: "busy", holder: "bob", since: "2026-12-06T10:00:00Z" },
    { result: "none" },
  );
  const input = { client, holder: "alice", requireDue: true, clock };
  assert.deepEqual(await holdTriageLock(input), {
    kind: "busy",
    holder: "bob",
    since: "2026-12-06T10:00:00Z",
  });
  assert.deepEqual(await holdTriageLock(input), { kind: "none" });
  assert.equal(clock.timers.size, 0);
});

test("release stops the timer, sends finished, and runs once", async () => {
  const { client, clock, lock } = await held();
  const first = lock.release(false);
  const second = lock.release(true);
  assert.equal(await first, undefined);
  assert.equal(await second, undefined);
  assert.equal(clock.timers.size, 0);
  assert.deepEqual(client.calls, ["take:alice", "release:false"]);
  assert.deepEqual(client.lockIds, ["lock-1", "lock-1"]);
});

test("a failed release returns a warning instead of throwing", async () => {
  const client = new FakeLockClient();
  client.releases.push(transport());
  const { lock } = await held(client);
  assert.match(
    (await lock.release(true)) ?? "",
    /Cannot release the triage lock: down/,
  );
});

test("a release after a lost lock makes no request", async () => {
  const client = new FakeLockClient();
  client.renewals.push(conflict());
  const { clock, lock } = await held(client);
  clock.tick();
  await settle();
  assert.equal(await lock.release(false), undefined);
  assert.deepEqual(client.calls, ["take:alice", "renew"]);
});

test("each take makes a new lock ID", async () => {
  const client = new FakeLockClient();
  const clock = new FakeClock();
  for (let i = 0; i < 2; i++) {
    const result = await holdTriageLock({
      client,
      holder: "alice",
      requireDue: false,
      clock,
    });
    if (result.kind === "held") await result.lock.release(true);
  }
  const [first, , second] = client.lockIds;
  assert.ok(first && second);
  assert.notEqual(first, second);
});
