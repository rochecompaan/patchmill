import assert from "node:assert/strict";
import { test } from "node:test";
import { feedClock } from "../../test-support/feed-clock.ts";
import { ATTENDANCE_GRACE_MS, createPresence } from "./presence.ts";
import type { PresencePerson } from "./api-types.ts";

function setup() {
  const clock = feedClock();
  let live = 0;
  const counted = {
    after(ms: number, fn: () => void) {
      live++;
      let done = false;
      const end = () => {
        if (!done) live--;
        done = true;
      };
      const cancel = clock.after(ms, () => {
        end();
        fn();
      });
      return () => {
        end();
        cancel();
      };
    },
  };
  const presence = createPresence({ clock: counted });
  const join = (issue: number, name: string | null) => {
    const lists: string[][] = [];
    const leave = presence.join(issue, name, (people) =>
      lists.push(people.map(show)),
    );
    return { lists, leave, last: () => lists.at(-1) };
  };
  return { clock, presence, join, timers: () => live };
}
const show = (p: PresencePerson) => (p.typing ? p.name + "*" : p.name);

test("join sends the current list at once and every change to every stream", () => {
  const s = setup();
  const ana = s.join(1, "Ana");
  assert.deepEqual(ana.lists, [["Ana"]]);
  const ben = s.join(1, "Ben");
  assert.deepEqual(ana.last(), ["Ana", "Ben"]);
  assert.deepEqual(ben.lists, [["Ana", "Ben"]]);
});

test("the same name in two streams counts once and stays until the last leave", () => {
  const s = setup();
  const a1 = s.join(1, "Ana");
  const a2 = s.join(1, "Ana");
  const ben = s.join(1, "Ben");
  assert.deepEqual(ben.lists, [["Ana", "Ben"]]);
  assert.equal(a1.lists.length, 2, "the second Ana tab changes nothing");
  a1.leave();
  assert.deepEqual(ben.lists, [["Ana", "Ben"]]);
  a2.leave();
  assert.deepEqual(ben.lists, [["Ana", "Ben"], ["Ben"]]);
});

test("an unnamed stream receives lists but is not listed", () => {
  const s = setup();
  const watcher = s.join(1, null);
  assert.deepEqual(watcher.lists, [[]]);
  const ana = s.join(1, "Ana");
  assert.deepEqual(watcher.last(), ["Ana"]);
  watcher.leave();
  assert.deepEqual(ana.lists, [["Ana"]]);
});

test("leave is idempotent and issues are independent", () => {
  const s = setup();
  const ana = s.join(1, "Ana");
  const ben = s.join(1, "Ben");
  ben.leave();
  ben.leave();
  assert.deepEqual(ana.lists, [["Ana"], ["Ana", "Ben"], ["Ana"]]);
  s.join(2, "Cleo");
  assert.equal(ana.lists.length, 3);
});

test("typing sets a flag once, refreshes the timer, and expires after typingMs", async () => {
  const s = setup();
  const ana = s.join(1, "Ana");
  s.join(1, "Ben");
  assert.equal(s.presence.typing(1, "Ben", true), true);
  assert.deepEqual(ana.last(), ["Ana", "Ben*"]);
  const count = ana.lists.length;
  await s.clock.advance(5000);
  assert.equal(s.presence.typing(1, "Ben", true), true);
  assert.equal(ana.lists.length, count, "a repeated signal sends nothing");
  await s.clock.advance(5999);
  assert.deepEqual(ana.last(), ["Ana", "Ben*"]);
  await s.clock.advance(1);
  assert.deepEqual(ana.last(), ["Ana", "Ben"]);
  assert.equal(s.timers(), 0);
});

test("typing false clears at once; typing for an absent name returns false", () => {
  const s = setup();
  const ana = s.join(1, "Ana");
  s.presence.typing(1, "Ana", true);
  assert.equal(s.presence.typing(1, "Ana", false), true);
  assert.deepEqual(ana.last(), ["Ana"]);
  assert.equal(s.timers(), 0);
  const count = ana.lists.length;
  assert.equal(s.presence.typing(1, "Ana", false), true);
  assert.equal(ana.lists.length, count);
  assert.equal(s.presence.typing(1, "Bob", true), false);
  assert.equal(s.presence.typing(9, "Ana", true), false);
  assert.equal(ana.lists.length, count);
});

test("the last leave clears the typing flag and its timer", async () => {
  const s = setup();
  const ana = s.join(1, "Ana");
  const ben = s.join(1, "Ben");
  s.presence.typing(1, "Ben", true);
  ben.leave();
  assert.deepEqual(ana.last(), ["Ana"]);
  assert.equal(s.timers(), 0);
  const count = ana.lists.length;
  await s.clock.advance(6000);
  assert.equal(ana.lists.length, count);
  const again = s.join(1, "Ben");
  assert.deepEqual(again.last(), ["Ana", "Ben"], "the flag did not survive");
});

test("a send that throws does not stop the others", () => {
  const s = setup();
  s.presence.join(1, "Ana", () => {
    throw new Error("closed");
  });
  const ben = s.join(1, "Ben");
  s.join(1, "Cleo");
  assert.deepEqual(ben.last(), ["Ana", "Ben", "Cleo"]);
});

test("a leave during a send is safe", () => {
  const s = setup();
  let leaveBen = () => {};
  const annLists: string[][] = [];
  s.presence.join(1, "Ann", (people) => {
    annLists.push(people.map(show));
    if (people.some((p) => p.name === "Cleo")) leaveBen();
  });
  const ben = s.join(1, "Ben");
  leaveBen = ben.leave;
  assert.doesNotThrow(() => s.join(1, "Cleo"));
  assert.deepEqual(annLists.at(-1), ["Ann", "Cleo"]);
});

test("attendance grace window, exact connectionId isolation, seq ordering, and reconnect survival", async () => {
  const s = setup();
  // Unnamed stream with clientId + connectionId starts in pending grace.
  const leave1 = s.presence.join(1, null, () => {}, {
    clientId: "client-1111",
    connectionId: "conn-1111",
  });
  assert.equal(s.presence.hasPendingAttendance(1), true);
  assert.equal(s.presence.isAttending(1), false);

  // Matching setAttending clears grace and sets isAttending even without display name.
  assert.equal(
    s.presence.setAttending(1, "client-1111", "conn-1111", true, 2),
    true,
  );
  assert.equal(s.presence.hasPendingAttendance(1), false);
  assert.equal(s.presence.isAttending(1), true);

  // Out-of-order seq (< 2) is ignored so newer attendance wins.
  assert.equal(
    s.presence.setAttending(1, "client-1111", "conn-1111", false, 1),
    true,
  );
  assert.equal(s.presence.isAttending(1), true);

  // Reconnect joins a second stream with the same clientId and a fresh connectionId.
  const leave2 = s.presence.join(1, null, () => {}, {
    clientId: "client-1111",
    connectionId: "conn-2222",
  });
  assert.equal(s.presence.hasPendingAttendance(1), true);

  // A delayed attending: false carrying the old stream's connectionId while both overlap
  // isolates to conn-1111 and NEVER clears conn-2222's grace window.
  assert.equal(
    s.presence.setAttending(1, "client-1111", "conn-1111", false, 3),
    true,
  );
  assert.equal(s.presence.hasPendingAttendance(1), true);
  assert.equal(s.presence.isAttending(1), false);

  // Replacement stream reports attending: true; old stream leaving does NOT clear it.
  assert.equal(
    s.presence.setAttending(1, "client-1111", "conn-2222", true, 4),
    true,
  );
  assert.equal(s.presence.hasPendingAttendance(1), false);
  assert.equal(s.presence.isAttending(1), true);
  leave1();
  assert.equal(s.presence.isAttending(1), true);

  // Delayed report for already-left old connectionId returns false.
  assert.equal(
    s.presence.setAttending(1, "client-1111", "conn-1111", false, 5),
    false,
  );

  // Multiple clients: isAttending stays true while any one is attending.
  const leaveOther = s.presence.join(1, "Ben", () => {}, {
    clientId: "client-9999",
    connectionId: "conn-9999",
  });
  assert.equal(
    s.presence.setAttending(1, "client-9999", "conn-9999", true, 1),
    true,
  );
  leave2();
  assert.equal(s.presence.isAttending(1), true);
  leaveOther();
  assert.equal(s.presence.isAttending(1), false);

  // Grace timer expires after ATTENDANCE_GRACE_MS if no report arrives.
  const leave3 = s.presence.join(2, null, () => {}, {
    clientId: "client-3333",
    connectionId: "conn-3333",
  });
  assert.equal(s.presence.hasPendingAttendance(2), true);
  await s.clock.advance(ATTENDANCE_GRACE_MS - 1);
  assert.equal(s.presence.hasPendingAttendance(2), true);
  await s.clock.advance(1);
  assert.equal(s.presence.hasPendingAttendance(2), false);
  leave3();
  assert.equal(s.timers(), 0);
});
