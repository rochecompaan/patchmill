import assert from "node:assert/strict";
import { test } from "node:test";
import { assignmentSchedule } from "./assignment-schedule.ts";

function setup(random = () => 0) {
  let at = 0;
  const schedule = assignmentSchedule({
    delay: { initialSeconds: 60, maxSeconds: 200 },
    now: () => new Date(at),
    random,
  });
  return {
    schedule,
    advance: (ms: number) => {
      at += ms;
    },
  };
}

test("later doubles to the cap with jitter from the injected random", () => {
  const { schedule } = setup(() => 0);
  // random 0 gives half the base.
  assert.equal(schedule.later("a"), 30_000);
  assert.equal(schedule.later("a"), 60_000);
  assert.equal(schedule.later("a"), 100_000);
  assert.equal(schedule.later("a"), 100_000);
  const full = setup(() => 0.999_999).schedule;
  assert.equal(Math.round(full.later("a") / 1000), 60);
});

test("due follows the injected clock, per assignment", () => {
  const { schedule, advance } = setup();
  assert.equal(schedule.due("a"), true);
  schedule.later("a");
  assert.equal(schedule.due("a"), false);
  assert.equal(schedule.due("b"), true);
  advance(29_999);
  assert.equal(schedule.due("a"), false);
  advance(1);
  assert.equal(schedule.due("a"), true);
});

test("reset clears the streak", () => {
  const { schedule } = setup();
  schedule.later("a");
  schedule.later("a");
  schedule.reset("a");
  assert.equal(schedule.due("a"), true);
  assert.equal(schedule.later("a"), 30_000);
});

test("observe resets a wait when the status changes, and forgets gone assignments", () => {
  const { schedule } = setup();
  schedule.observe([
    { id: "a", status: "done" },
    { id: "b", status: "done" },
  ]);
  schedule.later("a");
  schedule.later("b");
  schedule.observe([
    { id: "a", status: "done" },
    { id: "b", status: "done" },
  ]);
  assert.equal(schedule.due("a"), false);
  // a changed status; b is no longer active.
  schedule.observe([{ id: "a", status: "ready" }]);
  assert.equal(schedule.due("a"), true);
  assert.equal(schedule.due("b"), true);
  assert.equal(schedule.later("b"), 30_000);
});
