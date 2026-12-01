import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { LivenessLine } from "./console.ts";
import {
  createLivenessDisplay,
  clearLivenessLine,
} from "./liveness-display.ts";

const beat = (over: Partial<LivenessLine> = {}): LivenessLine => ({
  phase: "planning",
  session: 1,
  elapsedMs: 0,
  activityAgeMs: 0,
  quietMs: 0,
  quietLimitMs: 600_000,
  calls: [],
  ...over,
});

test("a TTY rewrites one line in place and finish settles it", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  assert.equal(display.ownsPhasePrefix(), true);
  await display.show(beat());
  await display.show(beat({ elapsedMs: 60_000 }));
  display.finish();
  display.finish();
  // The last text stays as the phase marker; the next line starts clean.
  assert.deepEqual(raw, [
    "\r01 planning · 0 s · active now\x1b[K",
    "\r01 planning · 1 min · active now\x1b[K",
    "\n",
  ]);
});

test("without a rewrite the display does not own the phase prefix", () => {
  const display = createLivenessDisplay({
    write: () => undefined,
    now: () => 0,
  });
  assert.equal(display.ownsPhasePrefix(), false);
});

test("without a TTY a liveness line prints at a bounded cadence", async () => {
  const lines: string[] = [];
  let now = 0;
  const display = createLivenessDisplay({
    write: (line) => lines.push(line),
    cadenceMs: 60_000,
    now: () => now,
  });
  await display.show(beat());
  now = 30_000;
  await display.show(beat({ elapsedMs: 30_000 }));
  now = 61_000;
  await display.show(beat({ elapsedMs: 59_000 }));
  assert.deepEqual(lines, [
    "01 planning · 0 s · active now",
    "01 planning · 59 s · active now",
  ]);
});

test("a long line is cut to the terminal width", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 20,
  });
  await display.show(
    beat({
      elapsedMs: 60_000,
      activityAgeMs: 45_000,
      quietMs: 45_000,
      calls: [
        {
          session: "planning session",
          tool: "bash",
          command: "nix build",
          runningMs: 40_000,
        },
      ],
    }),
  );
  const line = raw[0]!;
  assert.ok(line.endsWith("\x1b[K"), line);
  assert.ok(line.includes("…"), line);
  assert.ok(visibleWidth(stripTerminalSequences(line)) <= 19, line);
  display.finish();
  assert.equal(raw[1], "\n");
});

test("an 80-column TTY keeps the first call's age and place", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  await display.show(
    beat({
      phase: "implementation",
      session: 3,
      elapsedMs: 12 * 60_000,
      calls: [
        {
          session: "p/3f2a/run-0/session.jsonl",
          run: "3f2a",
          tool: "bash",
          command: "npm test -- --test-name-pattern='a long pattern'",
          runningMs: 40_000,
        },
      ],
    }),
  );
  const line = stripTerminalSequences(raw[0]!);
  assert.ok(visibleWidth(line) <= 79, line);
  assert.match(line, /\(40 s\) in subagent run 3f2a$/u);
});

test("a failing write never propagates", async () => {
  const plain = createLivenessDisplay({
    write: () => {
      throw new Error("stream closed");
    },
    now: () => 0,
  });
  await assert.doesNotReject(plain.show(beat()));
  const tty = createLivenessDisplay({
    write: () => undefined,
    rewrite: () => {
      throw new Error("stream closed");
    },
    columns: () => 80,
  });
  await assert.doesNotReject(tty.show(beat()));
  assert.doesNotThrow(() => tty.finish());
});

test("clearLivenessLine erases a drawn line for any line writer", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  await display.show(beat());
  clearLivenessLine();
  clearLivenessLine();
  assert.deepEqual(raw, ["\r01 planning · 0 s · active now\x1b[K", "\r\x1b[K"]);
});

test("an erased beat comes back once, as the phase marker", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  await display.show(beat());
  display.clear();
  display.finish();
  display.finish();
  assert.deepEqual(raw, [
    "\r01 planning · 0 s · active now\x1b[K",
    "\r\x1b[K",
    "\r01 planning · 0 s · active now\x1b[K\n",
  ]);
});

test("a phase without a beat leaves no marker", () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  display.clear();
  display.finish();
  assert.deepEqual(raw, []);
});

test("a TTY that reports no width draws at the default width", async () => {
  // A pseudo-terminal opened without a window size reports 0 columns.
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 0,
  });
  await display.show(beat());
  assert.ok(raw[0]!.includes("0 s · active now"), raw[0]);
});
