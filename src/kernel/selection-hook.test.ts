import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Issue } from "../host/types.ts";
import { runCommand } from "../process/command.ts";
import type { RankedIssue } from "./issue-order.ts";
import { rankWithHook, SELECTION_HOOK_OUTPUT_LIMIT } from "./selection-hook.ts";
import type { TrackedIssue } from "./workflow-state.ts";

const FALLBACK = "oldest first (selection hook failed)";
const V1 = {
  title: "v1",
  state: "open",
  dueOn: "2026-12-15T00:00:00Z",
} as const;

function tracked(
  number: number,
  extra: Partial<TrackedIssue> = {},
): TrackedIssue {
  return {
    number,
    title: `Issue ${number}`,
    body: `Body of ${number}`,
    labels: ["agent-ready", "priority:high"],
    state: "open",
    url: `https://example.invalid/issues/${number}`,
    author: "owner",
    createdAt: "2026-01-10T00:00:00Z",
    comments: [],
    status: "ready",
    milestone: null,
    ...extra,
  };
}

function untracked(number: number): TrackedIssue {
  const { milestone: _, ...issue } = tracked(number);
  return issue;
}

async function setup(t: TestContext, hook: string, script?: string) {
  // Resolve macOS /var -> /private/var so paths match the child cwd.
  const root = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), "patchmill-selection-hook-")),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  if (script !== undefined) {
    await fs.mkdir(dirname(join(root, hook)), { recursive: true });
    await fs.writeFile(join(root, hook), script, { mode: 0o644 });
  }
  const warnings: string[] = [];
  const host = {
    calls: 0,
    listed: [] as Issue[],
    async listOpenIssues() {
      host.calls++;
      return host.listed;
    },
  };
  return {
    root,
    host,
    warnings,
    rank: (
      eligible: TrackedIssue[],
      extra: { signal?: AbortSignal; timeoutMs?: number } = {},
    ) =>
      rankWithHook({
        eligible,
        hook,
        repoRoot: root,
        runner: runCommand,
        host,
        warn: (message) => warnings.push(message),
        ...extra,
      }),
  };
}

/** A Bash script that prints `order` as the result. */
const prints = (...order: unknown[]) =>
  `printf '%s' '${JSON.stringify({ order })}'\n`;

const summary = (result: RankedIssue[] | "aborted") =>
  result === "aborted"
    ? result
    : result.map(({ issue, reason, group }) => [
        issue.number,
        reason,
        ...(group === undefined ? [] : [group]),
      ]);

test("sends the eligible issues and uses the order", async (t) => {
  const f = await setup(
    t,
    "rank.mjs",
    `import { readFileSync, writeFileSync } from "node:fs";
writeFileSync("input.json", readFileSync(0));
console.log(JSON.stringify({ order: [
  { issue: 11, reason: "first", group: "v1" },
  { issue: 10, reason: "second", group: null },
] }));`,
  );
  const result = await f.rank([
    tracked(10, { status: "inProgress", labels: [] }),
    // The hook contract has no count of closed issues.
    tracked(11, {
      milestone: { ...V1, closedIssues: 5 },
      status: "inProgress",
    }),
  ]);
  assert.deepEqual(summary(result), [
    [11, "first", "v1"],
    [10, "second"],
  ]);
  assert.deepEqual(
    JSON.parse(await fs.readFile(join(f.root, "input.json"), "utf8")),
    {
      issues: [
        {
          number: 10,
          title: "Issue 10",
          status: "inProgress",
          labels: [],
          createdAt: "2026-01-10T00:00:00Z",
          milestone: null,
        },
        {
          number: 11,
          title: "Issue 11",
          status: "inProgress",
          labels: ["agent-ready", "priority:high"],
          createdAt: "2026-01-10T00:00:00Z",
          milestone: V1,
        },
      ],
    },
  );
  assert.deepEqual(f.warnings, []);
  assert.equal(f.host.calls, 0);
});

for (const hook of ["my hooks/-rank", "-rank"])
  test(`runs other files with Bash from the repository root: ${hook}`, async (t) => {
    const f = await setup(
      t,
      hook,
      `printf '%s' "$PWD" > cwd\n${prints({ issue: 11, reason: "first" })}`,
    );
    assert.deepEqual(summary(await f.rank([tracked(10), tracked(11)])), [
      [11, "first"],
      [10, "not ranked; oldest first"],
    ]);
    assert.equal(await fs.readFile(join(f.root, "cwd"), "utf8"), f.root);
    assert.deepEqual(f.warnings, []);
  });

test("reads missing milestones from the open issue list once", async (t) => {
  const f = await setup(
    t,
    "rank",
    `cat > input.json\n${prints({ issue: 10, reason: "first" })}`,
  );
  f.host.listed = [tracked(10, { milestone: V1 })];
  await f.rank([untracked(10), untracked(11)]);
  const input = JSON.parse(
    await fs.readFile(join(f.root, "input.json"), "utf8"),
  ) as { issues: { milestone: unknown }[] };
  assert.deepEqual(
    input.issues.map((issue) => issue.milestone),
    [V1, null],
  );
  assert.equal(f.host.calls, 1);
  assert.deepEqual(f.warnings, []);
});

test("keeps In Progress first and ignores issues that are not eligible", async (t) => {
  const f = await setup(
    t,
    "rank",
    prints(
      { issue: 10, reason: "top" },
      { issue: 99, reason: "unknown" },
      { issue: 11, reason: "resume" },
    ),
  );
  assert.deepEqual(
    summary(await f.rank([tracked(10), tracked(11, { status: "inProgress" })])),
    [
      [11, "In Progress before Ready work; resume"],
      [10, "top"],
    ],
  );
  assert.deepEqual(f.warnings, [
    "Selection hook ranked unknown or repeated issues: #99; ignoring them.",
  ]);
});

const output = (value: unknown) => `printf '%s' '${JSON.stringify(value)}'\n`;
for (const [name, script, cause, timeoutMs] of [
  ["a missing script", undefined, "script not found: hooks/rank"],
  [
    "an exit status",
    `printf 'one\\n\\033[31mtwo%0400d' 0 >&2\nexit 3\n`,
    `exit code 3: one [31mtwo${"0".repeat(289)}`,
  ],
  ["an exit status without a message", "exit 4\n", "exit code 4"],
  ["a timeout", "sleep 30\n", "timed out after 0.3 seconds", 300],
  ["no JSON", "echo ranked\n", "the output is not valid JSON"],
  [
    "too much output",
    `printf '%${SELECTION_HOOK_OUTPUT_LIMIT}s'\n${prints({ issue: 11, reason: "x" })}`,
    "the output is not valid JSON",
  ],
  ["an array", output([]), "result is not a JSON object"],
  ["no order", output({}), "order is not an array"],
  [
    "a string issue number",
    prints({ issue: "10", reason: "x" }),
    "order[0].issue is not an integer",
  ],
  [
    "an empty reason",
    prints({ issue: 10, reason: "" }),
    "order[0].reason is not a non-empty string",
  ],
  [
    "a reason of control characters",
    prints({ issue: 10, reason: "\u0000\n" }),
    "order[0].reason is not a non-empty string",
  ],
  [
    "a number for the group",
    prints({ issue: 10, reason: "x" }, { issue: 11, reason: "x", group: 1 }),
    "order[1].group is not a string or null",
  ],
  [
    "no eligible issue",
    prints({ issue: 99, reason: "x" }),
    "the result ranks no eligible issue",
  ],
] as [string, string | undefined, string, number?][])
  test(`falls back to oldest first with one warning: ${name}`, async (t) => {
    const f = await setup(t, "hooks/rank", script);
    const result = await f.rank(
      [tracked(10), tracked(11)],
      timeoutMs === undefined ? {} : { timeoutMs },
    );
    assert.deepEqual(summary(result), [
      [10, FALLBACK],
      [11, FALLBACK],
    ]);
    assert.deepEqual(f.warnings, [
      `Selection hook failed: ${cause}; using oldest first.`,
    ]);
  });

test("falls back to oldest first when the milestones cannot be read", async (t) => {
  const f = await setup(t, "rank", "touch started\n");
  f.host.listOpenIssues = async () => {
    throw new Error("host\ndown");
  };
  assert.deepEqual(summary(await f.rank([untracked(10), tracked(11)])), [
    [10, FALLBACK],
    [11, FALLBACK],
  ]);
  assert.deepEqual(f.warnings, [
    "Selection hook failed: could not read milestones: host down; using oldest first.",
  ]);
  await assert.rejects(fs.stat(join(f.root, "started")), { code: "ENOENT" });
});

test("ends a script whose child keeps the output open", async (t) => {
  const f = await setup(
    t,
    "rank",
    `sleep 30 &\n${prints({ issue: 11, reason: "first" })}exit 0\n`,
  );
  const started = Date.now();
  const result = await f.rank([tracked(10), tracked(11)], { timeoutMs: 300 });
  assert.ok(Date.now() - started < 10_000);
  assert.deepEqual(summary(result)[0], [11, "first"]);
  assert.deepEqual(f.warnings, []);
});

test("accepts a script that does not read stdin", async (t) => {
  const f = await setup(t, "rank", prints({ issue: 2000, reason: "first" }));
  const eligible = Array.from({ length: 2000 }, (_, i) => tracked(i + 1));
  assert.deepEqual(summary(await f.rank(eligible))[0], [2000, "first"]);
  assert.deepEqual(f.warnings, []);
});

test("prints a reason on one line", async (t) => {
  const f = await setup(
    t,
    "rank",
    prints(
      { issue: 10, reason: "a\n\u001b[31mb", group: " v1\r\n" },
      { issue: 11, reason: "x".repeat(300), group: "g".repeat(300) },
      { issue: 12, reason: "blank group", group: " \n" },
    ),
  );
  assert.deepEqual(
    summary(await f.rank([tracked(10), tracked(11), tracked(12)])),
    [
      [10, "a [31mb", "v1"],
      [11, "x".repeat(200), "g".repeat(200)],
      [12, "blank group"],
    ],
  );
});

test("returns aborted for a stop request", async (t) => {
  const f = await setup(t, "rank", "touch started\nsleep 30\n");
  assert.equal(
    await f.rank([tracked(10), tracked(11)], { signal: AbortSignal.abort() }),
    "aborted",
  );
  await assert.rejects(fs.stat(join(f.root, "started")), { code: "ENOENT" });
  const controller = new AbortController();
  const result = f.rank([tracked(10), tracked(11)], {
    signal: controller.signal,
  });
  while (!(await fs.stat(join(f.root, "started")).catch(() => undefined)))
    await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  assert.equal(await result, "aborted");
  assert.deepEqual(f.warnings, []);
});

test("starts no script for an empty list", async (t) => {
  const f = await setup(t, "rank", "touch started\n");
  assert.deepEqual(await f.rank([]), []);
  await assert.rejects(fs.stat(join(f.root, "started")), { code: "ENOENT" });
  assert.deepEqual(f.warnings, []);
});
