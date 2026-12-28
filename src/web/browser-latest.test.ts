import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntryCounter, entryCount } from "../../web/latest.js";
import type { IssueDetail } from "./api-types.ts";
import { createSampleRunDataSource } from "./sample-data.ts";

test("the counter counts entries that arrive while the reader is away", () => {
  const counter = createEntryCounter();
  assert.equal(counter.update(10, true), 0);
  assert.equal(counter.update(12, false), 2);
  assert.equal(counter.update(12, false), 2); // longer text, same entry
  assert.equal(counter.update(14, false), 4);
  assert.equal(counter.update(11, false), 0); // the session ended
  assert.equal(counter.update(12, false), 1);
  assert.equal(counter.update(12, true), 0);
});

test("session entries count until the session ends", async () => {
  const sample = await createSampleRunDataSource().snapshot();
  const base = sample.details["247"];
  assert.ok(base);
  const thread = base.thread.slice(0, 3);
  assert.equal(thread.length, 3);
  const detail = (state: "idle" | "ended" | null): IssueDetail => ({
    ...base,
    thread,
    session: state && {
      id: "s1",
      startedAt: "2026-11-19T10:05:00.000Z",
      state,
      status: null,
      question: null,
      ended: state === "ended" ? { reason: "finished", message: null } : null,
      entries: thread.slice(0, 2),
    },
  });
  assert.equal(entryCount(detail(null)), 3);
  assert.equal(entryCount(detail("idle")), 5);
  // The run record holds the entries of an ended session.
  assert.equal(entryCount(detail("ended")), 3);
});
