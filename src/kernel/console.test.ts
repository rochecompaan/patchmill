import assert from "node:assert/strict";
import { test } from "node:test";
import { skippedApprovals } from "../../test-support/approvals.ts";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Issue } from "../host/types.ts";
import {
  formatLiveness,
  formatRunResult,
  formatRunStart,
  type LivenessLine,
} from "./console.ts";

const issue: Issue = {
  number: 9,
  title: "Login \u001b[31mred\u001b[0m\nsecond line 界",
  body: "",
  labels: [],
  state: "open",
  url: "https://example.invalid/9",
  author: "fixture",
  createdAt: "2026-10-15",
  comments: [],
};

test("readable results wrap narrow terminals and do not render untrusted terminal controls", () => {
  for (const width of [1, 2, 17, 40, 80]) {
    for (const color of [false, true]) {
      const text = formatRunResult(
        {
          label: "Specification approval required",
          severity: "warning",
          issue,
          summary: "Review \u001b]0;untrusted title\u0007the specification",
          logPath: "/tmp/long-worktree-name/issue-9/20261015-120000/界/pi.log",
          warnings: ["Unpushed work"],
          cost: "Cost: unavailable",
        },
        { width, color },
      );
      for (const line of text.split("\n")) {
        assert.ok(
          visibleWidth(line) <= width,
          `width=${width}, color=${color}: ${JSON.stringify(line)}`,
        );
      }
      assert.doesNotMatch(text, /\u001b\]|\u0007|\u001b\[31mred/);
      const plain = stripTerminalSequences(text);
      assert.doesNotMatch(plain, /\u001b/);
      if (color) assert.match(text, /\u001b\[1m/);
      else assert.doesNotMatch(text, /\u001b/);
    }
  }
});

test("artifacts list the parent specification before the specification", () => {
  const text = formatRunResult(
    {
      label: "Done",
      severity: "success",
      issue,
      facts: {
        stage: "implementation",
        branch: "agent/issue-9-x",
        remoteBranchExists: true,
        worktree: "/tmp/tree",
        baseBranch: "main",
        approvals: skippedApprovals,
        expectedSpecPath: "s",
        expectedPlanPath: "p",
        specPath: "docs/specs/child.md",
        parentSpec: { issue: 356, path: "docs/specs/p-design.md" },
      },
    },
    { width: 120, color: false },
  );
  assert.ok(text.includes("Parent specification"));
  assert.ok(text.includes("docs/specs/p-design.md"));
  assert.ok(text.includes("from #356"));
  assert.ok(
    text.indexOf("Parent specification") < text.indexOf("• Specification"),
  );
});

test("selection progress keeps issue-supplied text on one plain line", () => {
  const text = formatRunStart(issue);
  assert.equal(text, "issue #9 · Login red second line 界");
  assert.doesNotMatch(text, /\n|\u001b/);
});

test("a liveness line shows the phase age, Activity and the open call", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 8 * 60_000,
      activityAgeMs: 3_000,
      quietMs: 3_000,
      quietLimitMs: 600_000,
      calls: [
        {
          session: "planning session",
          tool: "bash",
          command: "nix build",
          runningMs: 40_000,
        },
      ],
    }),
    "01 planning · 8 min · active 3 s ago · bash `nix build` (40 s)",
  );
});

test("Quiet time counts against the stall limit", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 2,
      elapsedMs: 60_000,
      activityAgeMs: 65_000,
      quietMs: 65_000,
      quietLimitMs: 600_000,
      calls: [],
    }),
    "02 planning · 1 min · quiet 1 min of 10 min",
  );
});

test("without a stall limit the of-clause is omitted", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 2,
      elapsedMs: 60_000,
      activityAgeMs: 65_000,
      quietMs: 65_000,
      quietLimitMs: 0,
      calls: [],
    }),
    "02 planning · 1 min · quiet 1 min",
  );
});

test("a subagent call says where it runs", () => {
  assert.equal(
    formatLiveness({
      phase: "implementation",
      session: 3,
      elapsedMs: 120_000,
      activityAgeMs: 65_000,
      quietMs: 65_000,
      quietLimitMs: 0,
      calls: [
        {
          session: "p/3f2a/run-0/session.jsonl",
          run: "3f2a",
          tool: "read",
          runningMs: 10_000,
        },
      ],
    }),
    "03 implementation · 2 min · quiet 1 min · read (10 s) in subagent run 3f2a",
  );
});

test("at most two calls are shown", () => {
  const calls = [1, 2, 3, 4].map((n) => ({
    session: "planning session",
    tool: `t${n}`,
    runningMs: 1_000,
  }));
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 0,
      activityAgeMs: 0,
      quietMs: 0,
      quietLimitMs: 600_000,
      calls,
    }),
    "01 planning · 0 s · active now · t1 (1 s); t2 (1 s); +2 more",
  );
});

test("a command inside its timeout holds the watchdog", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 21 * 60_000,
      activityAgeMs: 15 * 60_000,
      quietLimitMs: 600_000,
      calls: [
        {
          session: "planning session",
          tool: "bash",
          command: "nix build",
          runningMs: 15 * 60_000,
        },
      ],
    }),
    "01 planning · 21 min · active 15 min ago · stall watch held by command timeout · bash `nix build` (15 min)",
  );
});

test("recent Activity shows its age", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 8 * 60_000,
      activityAgeMs: 3_000,
      quietMs: 3_000,
      quietLimitMs: 600_000,
      calls: [],
    }),
    "01 planning · 8 min · active 3 s ago",
  );
});

test("agent text on a liveness line cannot carry terminal controls", () => {
  const line = formatLiveness({
    phase: "implementation",
    session: 1,
    elapsedMs: 0,
    activityAgeMs: 0,
    quietMs: 0,
    quietLimitMs: 600_000,
    calls: [
      {
        session: "p/3f\x1b[2Ja/run-0/session.jsonl",
        run: "3f\x1b[2Ja",
        tool: "ba\x1b]0;owned\x07sh",
        command: "npm test\r\x1b[1Aecho hi",
        runningMs: 1_000,
      },
    ],
  });
  assert.doesNotMatch(line, /[\x00-\x1f\x7f]/u);
  assert.equal(
    line,
    "01 implementation · 0 s · active now · bash `npm test [1Aecho hi` (1 s) in subagent run 3fa",
  );
});

test("a stall limit under a minute is shown as soon as Quiet time counts", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 60_000,
      activityAgeMs: 50_000,
      quietMs: 50_000,
      quietLimitMs: 54_000,
      calls: [],
    }),
    "01 planning · 1 min · quiet 50 s of 54 s",
  );
});

test("after a command exemption ends, Activity age and the countdown differ", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 5 * 60_000,
      activityAgeMs: 4 * 60_000,
      quietMs: 90_000,
      quietLimitMs: 600_000,
      calls: [],
    }),
    "01 planning · 5 min · active 4 min ago · quiet 1 min of 10 min",
  );
});

test("just after a command exemption ends, the line does not claim Activity", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 5 * 60_000,
      activityAgeMs: 4 * 60_000,
      quietMs: 0,
      quietLimitMs: 600_000,
      calls: [],
    }),
    "01 planning · 5 min · active 4 min ago",
  );
});

function narrowBeat(): LivenessLine {
  return {
    phase: "implementation",
    session: 3,
    elapsedMs: 12 * 60_000,
    activityAgeMs: 3_000,
    quietMs: 3_000,
    quietLimitMs: 600_000,
    calls: [
      {
        session: "p/3f2a/run-0/session.jsonl",
        run: "3f2a",
        tool: "bash",
        command:
          "npm test -- --test-name-pattern='a very long pattern that goes on and on'",
        runningMs: 40_000,
      },
      { session: "implementation session", tool: "read", runningMs: 1_000 },
    ],
  };
}

test("on a narrow line the command shortens before the call's age and place", () => {
  const line = formatLiveness(narrowBeat(), { width: 110 });
  assert.ok(visibleWidth(line) <= 110, line);
  assert.match(
    line,
    /^03 implementation · 12 min · active 3 s ago · bash `npm test .*…` \(40 s\) in subagent run 3f2a; \+1 more$/u,
  );
});

test("on an 80-column terminal the first call keeps its age and place", () => {
  const line = formatLiveness(narrowBeat(), { width: 79 });
  assert.ok(visibleWidth(line) <= 79, line);
  assert.match(line, /bash.* \(40 s\) in subagent run 3f2a$/u);
});

test("a line that fits keeps every call", () => {
  const beat = {
    phase: "planning" as const,
    session: 1,
    elapsedMs: 0,
    activityAgeMs: 0,
    quietMs: 0,
    quietLimitMs: 600_000,
    calls: [
      { session: "planning session", tool: "read", runningMs: 1_000 },
      { session: "planning session", tool: "grep", runningMs: 1_000 },
    ],
  };
  assert.equal(formatLiveness(beat, { width: 200 }), formatLiveness(beat));
});

test("under a printed phase line the liveness line is indented, not prefixed", () => {
  assert.equal(
    formatLiveness(
      {
        phase: "planning",
        session: 1,
        elapsedMs: 8 * 60_000,
        activityAgeMs: 3_000,
        quietMs: 3_000,
        quietLimitMs: 600_000,
        calls: [],
      },
      { phase: false },
    ),
    "   8 min · active 3 s ago",
  );
});

test("the countdown never reaches the limit before the watchdog acts", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 10 * 60_000,
      activityAgeMs: 575_000,
      quietMs: 575_000,
      quietLimitMs: 600_000,
      calls: [],
    }),
    "01 planning · 10 min · quiet 9 min of 10 min",
  );
});

test("without a stall limit a running command holds nothing", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 60_000,
      activityAgeMs: 3_000,
      quietLimitMs: 0,
      calls: [],
    }),
    "01 planning · 1 min · active 3 s ago",
  );
});

test("a fractional stall limit never reads as reached early", () => {
  assert.equal(
    formatLiveness({
      phase: "planning",
      session: 1,
      elapsedMs: 2 * 60_000,
      activityAgeMs: 60_000,
      quietMs: 60_000,
      quietLimitMs: 72_000,
      calls: [],
    }),
    "01 planning · 2 min · quiet 60 s of 72 s",
  );
});

test("on an 80-column terminal a held call keeps its age and place", () => {
  const line = formatLiveness(
    {
      phase: "implementation",
      session: 3,
      elapsedMs: 12 * 60_000,
      activityAgeMs: 8 * 60_000,
      quietLimitMs: 600_000,
      calls: [
        {
          session: "p/3f2a/run-0/session.jsonl",
          run: "3f2a",
          tool: "bash",
          command: "nix build .#checks.x86_64-linux.everything",
          runningMs: 8 * 60_000,
        },
      ],
    },
    { width: 79, phase: false },
  );
  assert.ok(visibleWidth(line) <= 79, line);
  assert.match(line, /held/u);
  assert.match(line, /bash.* \(8 min\) in subagent run 3f2a$/u);
});
