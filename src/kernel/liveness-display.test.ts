import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { LivenessLine } from "./console.ts";
import {
  createLivenessDisplay,
  eraseLivenessLine,
} from "./liveness-display.ts";

const beat = (over: Partial<LivenessLine> = {}): LivenessLine => ({
  phase: "planning",
  session: 1,
  elapsedMs: 0,
  quietMs: 0,
  quietLimitMs: 600_000,
  calls: [],
  ...over,
});

test("a TTY rewrites one line in place and finish erases it", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  await display.show(beat());
  await display.show(beat({ elapsedMs: 60_000 }));
  display.finish();
  display.finish();
  assert.deepEqual(raw, [
    "\r01 planning · 0 s · active\x1b[K",
    "\r01 planning · 1 min · active\x1b[K",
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
    "01 planning · 0 s · active",
    "01 planning · 59 s · active",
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

test("eraseLivenessLine erases a drawn line for any stderr writer", async () => {
  const raw: string[] = [];
  const display = createLivenessDisplay({
    write: (line) => raw.push(line),
    rewrite: (text) => raw.push(text),
    columns: () => 80,
  });
  await display.show(beat());
  eraseLivenessLine();
  eraseLivenessLine();
  display.finish();
  assert.deepEqual(raw, ["\r01 planning · 0 s · active\x1b[K", "\r\x1b[K"]);
});
