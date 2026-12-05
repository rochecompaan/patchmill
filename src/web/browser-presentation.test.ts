import assert from "node:assert/strict";
import { test } from "node:test";
import {
  presentationFor,
  boardMarkers,
  railSteps,
  reasonIsLong,
} from "../../web/state.js";
import type { IssueDetail, PhaseId } from "./api-types.ts";
import { personClass } from "../../web/dom.js";
import { createSampleRunDataSource } from "./sample-data.ts";

test("status presentation supplies consistent card, metadata, and composer feedback", async () => {
  const snapshot = await createSampleRunDataSource().snapshot();
  const expected = [
    [206, "Not started", "dot", "", null, "Click Start planning"],
    [
      250,
      "Agent working",
      "dot dot-live",
      "is-live",
      "Live",
      "The agent is working.",
    ],
    [
      227,
      "Waiting for reply",
      "dot dot-wait",
      "is-waiting",
      "Waiting for reply",
      "The agent is waiting",
    ],
    [901, "Paused", "dot", "", "Paused", "This run is paused."],
    [210, "Agent idle", "dot", "", null, "The agent is idle."],
    [
      247,
      "Blocked",
      "dot dot-blocked",
      "is-blocked",
      null,
      "This run is blocked.",
    ],
    [231, "Finished", "dot", "", null, "This run has finished."],
  ] as const;
  for (const [number, label, dotClass, cardClass, marker, hint] of expected) {
    const p = presentationFor(snapshot.details[number]!.summary);
    assert.equal(p.statusLabel, label);
    assert.equal(p.dotClass, dotClass);
    assert.equal(p.cardClass, cardClass);
    assert.equal(p.marker?.label ?? null, marker);
    assert.ok(p.composerHint.startsWith(hint), p.composerHint);
  }
  const terminal = presentationFor(snapshot.details[263]!.summary);
  assert.match(terminal.composerHint, /terminal.*263/);
});

test("Live follows explicit ownership, including idle review and blocked cards", async () => {
  const snapshot = await createSampleRunDataSource().snapshot();
  for (const status of ["idle", "blocked", "done"] as const) {
    const issue = { ...snapshot.issues[0]!, status, live: true };
    assert.deepEqual(
      boardMarkers(issue).map((marker) => marker.label),
      ["Live"],
    );
  }
  assert.deepEqual(
    boardMarkers({ ...snapshot.issues[0]!, status: "working", live: false }),
    [],
  );
  assert.deepEqual(
    boardMarkers({
      ...snapshot.issues[0]!,
      status: "waiting",
      live: false,
    }).map((marker) => marker.label),
    ["Waiting for reply"],
  );
});

test("avatar color selection hashes every name without a fixture exception", () => {
  assert.equal(personClass("a"), "who-3");
  assert.equal(personClass("f"), "who-3");
  assert.equal(personClass("roche"), "who-5");
});

test("railSteps marks done, current and stopped segments", async () => {
  const snapshot = await createSampleRunDataSource().snapshot();
  const base = snapshot.issues[0]!;
  const states = (
    phase: PhaseId | null,
    outcome: NonNullable<IssueDetail["run"]>["outcome"] | null,
    status: IssueDetail["summary"]["status"] = "none",
  ) =>
    railSteps({
      summary: { ...base, phase, status },
      run: outcome
        ? {
            outcome,
            reason: null,
            startedAt: "2026-11-14T12:00:00Z",
            activeSince: null,
            finishedAt: null,
          }
        : null,
    }).map((s) => s.state);
  const done = ["done", "done", "done", "done", "done"];
  assert.deepEqual(states("implement", "stopped"), [
    ...done,
    "stopped",
    "todo",
  ]);
  assert.equal(
    railSteps({ summary: { ...base, phase: "implement" }, run: null })[5]!
      .label,
    "Implementation",
  );
  assert.equal(states("implement", "incomplete")[5], "stopped");
  assert.equal(states("implement", "paused")[5], "current");
  assert.equal(states("implement", "active")[5], "current");
  assert.equal(states("plan-review", "stopped")[4], "current");
  assert.equal(states("plan-review", null, "blocked")[4], "stopped");
  assert.equal(states("spec-review", "stopped", "blocked")[2], "stopped");
  assert.deepEqual(states(null, "stopped"), Array(7).fill("todo"));
});

test("reasonIsLong is true above three lines or 240 characters", () => {
  assert.equal(reasonIsLong("a\nb\nc"), false);
  assert.equal(reasonIsLong("a\nb\nc\nd"), true);
  assert.equal(reasonIsLong("x".repeat(240)), false);
  assert.equal(reasonIsLong("x".repeat(241)), true);
});
