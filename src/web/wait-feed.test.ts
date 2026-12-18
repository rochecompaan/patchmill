import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../config/config.ts";
import { acquireLock } from "../kernel/lock.ts";
import { writeRunProgress } from "../kernel/run-progress.ts";
import { boardProgress } from "../../test-support/board-fixture.ts";
import { feedClock } from "../../test-support/feed-clock.ts";
import type { BoardEvent, RunWait, WaitingIssue } from "./api-types.ts";
import { ATTENDANCE_GRACE_MS, createPresence } from "./presence.ts";
import {
  createWaitFeed,
  readActiveWaits,
  WAIT_NOTIFY_DELAY_MS,
} from "./wait-feed.ts";

const makeWait = (
  id: string,
  startedAt: string,
  overrides: Partial<RunWait> = {},
): RunWait => ({
  id,
  kind: "question",
  reason: "Question",
  startedAt,
  terminalOnly: false,
  ...overrides,
});

const makeItem = (
  issue: number,
  waits: readonly RunWait[],
  title = `Issue ${issue}`,
): WaitingIssue => ({
  issue,
  title,
  since: waits[0]!.startedAt,
  wait: waits[waits.length - 1]!,
  waits,
});

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

test("waits are emitted oldest-first and notify once after 30s when unattended", async () => {
  const clock = feedClock();
  const w9 = makeWait("r9:question:1", "2026-11-14T12:00:05.000Z");
  const w4 = makeWait("r4:gate:1", "2026-11-14T12:00:01.000Z", {
    kind: "gate",
    reason: "Merge the spec PR",
  });
  let active: WaitingIssue[] = [makeItem(9, [w9]), makeItem(4, [w4])];
  const feed = createWaitFeed({
    readActiveWaits: async () => active,
    clock,
    warn: () => {},
  });

  const events: BoardEvent[] = [];
  const unsub = feed.subscribe((e) => events.push(e));
  await flushMicrotasks();

  // Initial empty snapshot + first poll oldest-first (#4 before #9).
  const waitsEvents = events.filter((e) => e.kind === "waits");
  assert.deepEqual(
    waitsEvents.at(-1)?.issues.map((i) => i.issue),
    [4, 9],
  );

  // Before 30s: no notify.
  await clock.advance(WAIT_NOTIFY_DELAY_MS - 1);
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);

  // At 30s: both notify once.
  await clock.advance(1);
  await flushMicrotasks();
  const notifies = events.filter((e) => e.kind === "notify");
  assert.equal(notifies.length, 2);
  assert.deepEqual(
    notifies.map((n) => n.issue).sort((a, b) => a - b),
    [4, 9],
  );

  // Disappearing and reappearing after notification does NOT notify again (server lifetime).
  active = [];
  await clock.advance(1000);
  await flushMicrotasks();
  active = [makeItem(9, [w9])];
  await clock.advance(WAIT_NOTIFY_DELAY_MS + 1000);
  await flushMicrotasks();
  assert.equal(events.filter((e) => e.kind === "notify").length, 2);

  unsub();
  feed.close();
});

test("wait ending before 30s (or right before deadline) suppresses notify; replacement schedules its own timer", async () => {
  const clock = feedClock();
  const w1 = makeWait("r1:question:1", "2026-11-14T12:00:00.000Z");
  const w2 = makeWait("r1:dialog:2", "2026-11-14T12:00:10.000Z", {
    kind: "dialog",
    reason: "Approve planning",
  });
  let active: WaitingIssue[] = [makeItem(1, [w1])];
  const feed = createWaitFeed({
    readActiveWaits: async () => active,
    clock,
    warn: () => {},
  });
  const events: BoardEvent[] = [];
  feed.subscribe((e) => events.push(e));
  await flushMicrotasks();

  // After 10s, replace w1 with w2.
  await clock.advance(10_000);
  active = [makeItem(1, [w2])];
  await clock.advance(1000);
  await flushMicrotasks();

  // At 30s (w1's old deadline): w1 does NOT notify, w2 still has ~19s left.
  await clock.advance(20_000);
  await flushMicrotasks();
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);

  // At w2's deadline (another 10s): w2 notifies.
  await clock.advance(10_000);
  await flushMicrotasks();
  const notifies = events.filter((e) => e.kind === "notify");
  assert.equal(notifies.length, 1);
  assert.equal(notifies[0]!.wait.id, w2.id);

  feed.close();
});

test("attending client suppresses notify permanently even after blur or temporary disappearance", async () => {
  const clock = feedClock();
  const presence = createPresence({ clock });
  const leave = presence.join(5, null, () => {}, {
    clientId: "client-5555",
    connectionId: "conn-5555",
  });
  presence.setAttending(5, "client-5555", "conn-5555", true, 1);

  const w5 = makeWait("r5:question:1", "2026-11-14T12:00:00.000Z");
  let active: WaitingIssue[] = [makeItem(5, [w5])];
  const feed = createWaitFeed({
    readActiveWaits: async () => active,
    presence,
    clock,
    warn: () => {},
  });
  const events: BoardEvent[] = [];
  feed.subscribe((e) => events.push(e));
  await flushMicrotasks();

  // Opening issue does NOT remove it from waits.
  assert.equal(feed.snapshot().length, 1);

  await clock.advance(WAIT_NOTIFY_DELAY_MS);
  await flushMicrotasks();
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);

  // Blur + disappear + reappear: still permanently suppressed.
  presence.setAttending(5, "client-5555", "conn-5555", false, 2);
  leave();
  active = [];
  await clock.advance(1000);
  await flushMicrotasks();
  active = [makeItem(5, [w5])];
  await clock.advance(WAIT_NOTIFY_DELAY_MS + 1000);
  await flushMicrotasks();
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);

  feed.close();
});

test("async failure isolation, deadline retry, omission recovery, zero-subscriber handoff, and grace window", async () => {
  const clock = feedClock();
  const presence = createPresence({ clock });
  const w7 = makeWait("r7:guidance:1", "2026-11-14T12:00:00.000Z", {
    kind: "guidance",
    reason: "Needs your guidance",
  });
  let mode: "ok" | "fail" | "omit" = "ok";
  const warnings: string[] = [];
  const feed = createWaitFeed({
    readActiveWaits: async () => {
      if (mode === "fail") throw new Error("transient host failure");
      if (mode === "omit") return [];
      return [makeItem(7, [w7])];
    },
    presence,
    clock,
    warn: (m) => warnings.push(m),
  });
  const events: BoardEvent[] = [];
  const unsub1 = feed.subscribe((e) => events.push(e));
  await flushMicrotasks();

  // Failure at deadline keeps wait unhandled and retries on next poll.
  mode = "fail";
  await clock.advance(WAIT_NOTIFY_DELAY_MS);
  await flushMicrotasks();
  assert.ok(warnings.length > 0);
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);

  // Transient omission on retry also keeps wait unhandled with firstObservedAt preserved.
  mode = "omit";
  await clock.advance(1000);
  await flushMicrotasks();
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);

  // Disconnect all subscribers (simulating close-before-open stream switch).
  unsub1();
  mode = "ok";
  await clock.advance(1000);
  await flushMicrotasks();
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);

  // Reconnect with an issue stream in pending-attendance grace window;
  // an old stream's delayed attending: false MUST NOT clear replacement's grace window.
  const oldLeave = presence.join(7, null, () => {}, {
    clientId: "client-7777",
    connectionId: "conn-old777",
  });
  const newLeave = presence.join(7, null, () => {}, {
    clientId: "client-7777",
    connectionId: "conn-new777",
  });
  presence.setAttending(7, "client-7777", "conn-old777", false, 1);
  oldLeave();
  assert.equal(presence.hasPendingAttendance(7), true);

  const events2: BoardEvent[] = [];
  const unsub2 = feed.subscribe((e) => events2.push(e));
  await flushMicrotasks();
  // Deferred during grace window.
  assert.equal(events2.filter((e) => e.kind === "notify").length, 0);

  // Grace expires without attending: true -> delivers notify immediately!
  await clock.advance(ATTENDANCE_GRACE_MS);
  await flushMicrotasks();
  assert.equal(events2.filter((e) => e.kind === "notify").length, 1);

  newLeave();
  unsub2();
  feed.close();
});

test("close() invalidates an in-flight deadline fresh read", async () => {
  const clock = feedClock();
  const w8 = makeWait("r8:question:1", "2026-11-14T12:00:00.000Z");
  let call = 0;
  let releaseDeadline!: (items: WaitingIssue[]) => void;
  const feed = createWaitFeed({
    readActiveWaits: () => {
      call++;
      if (call === 1) return Promise.resolve([makeItem(8, [w8])]);
      return new Promise((resolve) => {
        releaseDeadline = resolve;
      });
    },
    clock,
    warn: () => {},
  });
  const events: BoardEvent[] = [];
  feed.subscribe((e) => events.push(e));
  await flushMicrotasks();

  await clock.advance(WAIT_NOTIFY_DELAY_MS);
  feed.close();
  releaseDeadline([makeItem(8, [w8])]);
  await flushMicrotasks();
  assert.equal(events.filter((e) => e.kind === "notify").length, 0);
});

test("readActiveWaits prefilters by lock and filters to eligible issues", async (t) => {
  const repoRoot = await fs.mkdtemp(join(tmpdir(), "wait-feed-files-"));
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  const config = structuredClone(DEFAULT_CONFIG);
  const runsRoot = join(repoRoot, config.paths.runsDir);
  const dir9 = join(runsRoot, "issue-9");
  const dir10 = join(runsRoot, "issue-10");
  await fs.mkdir(dir9, { recursive: true });
  await fs.mkdir(dir10, { recursive: true });

  const wait9 = makeWait(
    "20261114-120000-abcd:review:1",
    "2026-11-14T12:00:05.000Z",
    {
      kind: "review",
      reason: "Merge the PR",
    },
  );
  await writeRunProgress(
    dir9,
    boardProgress({
      issue: 9,
      title: "Fix login",
      state: "review-wait",
      waits: [wait9],
    }),
  );
  // Unlocked issue 10 with stale waits should be ignored.
  await writeRunProgress(
    dir10,
    boardProgress({
      issue: 10,
      title: "Stale",
      state: "planning",
      waits: [
        makeWait("20261114-120000-abcd:question:1", "2026-11-14T12:00:01.000Z"),
      ],
    }),
  );

  const lock9 = await acquireLock(join(dir9, "lock"), {
    now: () => new Date("2026-11-14T11:59:59.000Z"),
  });
  t.after(() => lock9.release());

  const active = await readActiveWaits({
    repoRoot,
    config,
    readEligibleIssues: async () => [{ number: 9, title: "Fix login" }],
    warn: () => {},
  });
  assert.equal(active.length, 1);
  assert.equal(active[0]!.issue, 9);
  assert.equal(active[0]!.title, "Fix login");
  assert.equal(active[0]!.wait.reason, "Merge the PR");
});
