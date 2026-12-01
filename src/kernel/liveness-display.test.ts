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

test("a TTY rewrites one indented row in place and clear erases it", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  await display.show(beat());
  await display.show(beat({ elapsedMs: 60_000 }));
  display.clear();
  display.clear();
  // The phase line is printed above; the row carries no phase prefix.
  assert.deepEqual(raw, [
    "\r   0 s · active now\x1b[K",
    "\r   1 min · active now\x1b[K",
    "\r\x1b[K",
  ]);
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
  display.clear();
  assert.equal(raw[1], "\r\x1b[K");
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
  assert.doesNotThrow(() => tty.clear());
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
  assert.deepEqual(raw, ["\r   0 s · active now\x1b[K", "\r\x1b[K"]);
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
