import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { boardIssue } from "../../test-support/board-fixture.ts";
import type { TrackedIssue } from "../kernel/workflow-state.ts";
import { runCommand, type CommandRunner } from "../process/command.ts";
import type { QueueRanking } from "./board-queue.ts";
import { createQueueRanker } from "./queue-ranker.ts";

const FAILED_NOTE =
  "The selection hook failed, so issues in progress come first, then the oldest issue. The server log has the cause.";
const GROUPS_NOTE =
  "The selection hook could not name the groups. The server log has the cause.";
const SKILL_NOTE =
  "The runner ranks issues with `skills.selection`. The board does not start an agent session, so it shows the oldest issue first";

const issue = (
  number: number,
  extra: Partial<TrackedIssue> = {},
): TrackedIssue => ({
  ...boardIssue(number),
  comments: [],
  status: "ready",
  milestone: null,
  ...extra,
});

/** Newest number first, group G, and one input file for each run. */
const REVERSE = `
import { appendFileSync, readFileSync, existsSync } from "node:fs";
const { issues } = JSON.parse(readFileSync(0));
if (existsSync("active")) appendFileSync("overlap", "x");
appendFileSync("active", "");
appendFileSync("runs", JSON.stringify(issues) + "\\n");
const { rmSync } = await import("node:fs");
if (existsSync("delay")) await new Promise((r) => setTimeout(r, Number(readFileSync("delay"))));
rmSync("active");
const waiting = issues.some((i) => i.labels.includes("waiting"));
if (existsSync("fail") || (waiting && existsSync("fail-groups"))) {
  console.error("secret");
  process.exit(1);
}
console.log(JSON.stringify({ order: issues.toReversed().map((i) => ({
  issue: i.number, reason: "r" + i.number, group: "G" + (i.number % 2),
})) }));`;

async function setup(
  t: TestContext,
  extra: {
    hook?: string | null;
    skill?: string;
    waitMs?: number;
  } = {},
) {
  const root = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), "patchmill-queue-ranker-")),
  );
  await fs.writeFile(join(root, "rank.mjs"), REVERSE);
  const warnings: string[] = [];
  const commands: string[] = [];
  const clock = { now: 0 };
  const runner: CommandRunner = (command, args, options) => {
    commands.push(command);
    return runCommand(command, args, options);
  };
  const ranker = createQueueRanker({
    repoRoot: root,
    config: {
      ...(extra.hook === null ? {} : { selectionHook: "rank.mjs" }),
      skills: { selection: extra.skill ?? null } as never,
    },
    runner,
    warn: (message) => warnings.push(message),
    now: () => clock.now,
    waitMs: extra.waitMs ?? 20_000,
  });
  t.after(async () => {
    ranker.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    root,
    ranker,
    warnings,
    commands,
    clock,
    flag: (name: string, text = "") => fs.writeFile(join(root, name), text),
    unflag: (name: string) => fs.rm(join(root, name)),
    /** The input of each run since the start: number and status. */
    async runs() {
      const text = await fs
        .readFile(join(root, "runs"), "utf8")
        .catch(() => "");
      return text
        .split("\n")
        .filter(Boolean)
        .map((line) =>
          (JSON.parse(line) as TrackedIssue[]).map(
            (i) => `${i.number} ${i.status}`,
          ),
        );
    },
    rank: (
      eligible: TrackedIssue[],
      notStarted = eligible,
      controlPlane = false,
    ) => ranker.rank({ eligible, notStarted, controlPlane }),
  };
}
const order = ({ ranked }: QueueRanking) =>
  ranked.map((entry) => [entry.issue.number, entry.reason]);
const waiting = (number: number, extra: Partial<TrackedIssue> = {}) =>
  issue(number, { status: "needsInfo", labels: ["waiting"], ...extra });

test("without a hook the oldest issue is first, and no command runs", async (t) => {
  const f = await setup(t, { hook: null });
  const result = await f.rank([issue(1), issue(2)]);
  assert.deepEqual(order(result), [
    [1, "oldest eligible issue"],
    [2, "oldest first"],
  ]);
  assert.equal(
    result.note,
    "No selection hook is set, so the oldest issue starts first.",
  );
  assert.equal(result.nextKnown, true);
  assert.deepEqual(f.commands, []);
});

test("a selection skill never starts, so two issues have no next one", async (t) => {
  const f = await setup(t, { hook: null, skill: "skills/rank" });
  const two = await f.rank([issue(1), issue(2)]);
  assert.equal(two.note, `${SKILL_NOTE} and cannot say which is next.`);
  assert.equal(two.nextKnown, false);
  const one = await f.rank([issue(1)]);
  assert.deepEqual(order(one), [[1, "only eligible issue"]]);
  assert.equal(one.note, `${SKILL_NOTE}.`);
  assert.equal(one.nextKnown, true);
  assert.deepEqual(f.commands, []);
});

test("the control plane ranks without the hook", async (t) => {
  const f = await setup(t);
  const result = await f.rank([issue(2), issue(1)], [], true);
  assert.deepEqual(order(result), [
    [2, "oldest eligible issue"],
    [1, "oldest first"],
  ]);
  assert.equal(
    result.note,
    "The control plane starts the oldest ready issue first.",
  );
  assert.deepEqual(f.commands, []);
});

test("the ranking run gets the eligible issues, the groups run the others too", async (t) => {
  const f = await setup(t);
  // Issue 3 is Ready and started, but not eligible: it is in neither input.
  const result = await f.rank(
    [issue(1, { status: "inProgress" }), issue(2)],
    [issue(2), waiting(4)],
  );
  assert.deepEqual(await f.runs(), [
    ["1 inProgress", "2 ready"],
    ["2 ready", "4 ready"],
  ]);
  assert.deepEqual(order(result), [
    [1, "In Progress before Ready work; r1"],
    [2, "r2"],
  ]);
  assert.deepEqual([...result.groups], [[4, "G0"]]);
  assert.equal(result.note, null);
});

test("each run starts only when the queue needs it", async (t) => {
  const single = await setup(t);
  const one = await single.rank([issue(1)]);
  assert.deepEqual(order(one), [[1, "only eligible issue"]]);
  assert.deepEqual([...one.groups], [[1, "G1"]]);
  assert.equal((await single.runs()).length, 1);

  const none = await setup(t);
  assert.deepEqual([...(await none.rank([], [waiting(4)])).groups.keys()], [4]);
  assert.equal((await none.runs()).length, 1);

  const two = await setup(t);
  assert.equal((await two.rank([issue(1), issue(2)])).ranked[0]!.group, "G0");
  assert.equal((await two.runs()).length, 1);

  const started = await setup(t);
  await started.rank([issue(1, { status: "inProgress" })], []);
  assert.equal((await started.runs()).length, 0);
});

test("a run repeats only when its own input or the script changes", async (t) => {
  const f = await setup(t);
  const milestone = { title: "M", state: "open", dueOn: null } as const;
  const input = (
    first: Partial<TrackedIssue> = {},
    last: Partial<TrackedIssue> = {},
  ) => {
    const eligible = [issue(1, { milestone, ...first }), issue(2)];
    return f.rank(eligible, [...eligible, waiting(4, last)]);
  };
  const added = async (work: Promise<unknown>) => {
    const before = (await f.runs()).length;
    await work;
    return (await f.runs()).length - before;
  };
  assert.equal(await added(input()), 2);
  assert.equal(await added(input()), 0);
  assert.equal(
    await added(input({ milestone: { ...milestone, closedIssues: 7 } })),
    0,
  );
  assert.equal(await added(input({}, { status: "untriaged" })), 0);
  assert.equal(await added(input({}, { labels: ["waiting", "x"] })), 1);
  assert.equal(await added(input({ labels: ["x"] })), 2);
  await fs.utimes(join(f.root, "rank.mjs"), 1, 1);
  assert.equal(await added(input({ labels: ["x"] })), 2);
});

test("callers share one process, and two never run together", async (t) => {
  const f = await setup(t);
  await f.flag("delay", "100");
  const eligible = [issue(1), issue(2)];
  const results = await Promise.all(
    [1, 2].map(() => f.rank(eligible, [...eligible, waiting(4)])),
  );
  assert.deepEqual(results[0], results[1]);
  assert.equal((await f.runs()).length, 2);
  await assert.rejects(fs.stat(join(f.root, "overlap")));
});

test("a failed hook shows oldest first and retries after five minutes", async (t) => {
  const f = await setup(t);
  await f.flag("fail");
  const eligible = [issue(1), issue(2)];
  const rank = () => f.rank(eligible, [...eligible, waiting(4)]);
  const result = await rank();
  assert.deepEqual(
    result.ranked.map((entry) => entry.issue.number),
    [1, 2],
  );
  assert.equal(result.note, FAILED_NOTE);
  assert.equal(result.nextKnown, true);
  assert.equal(result.groups.size, 0);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0]!, /secret/);
  assert.equal((await f.runs()).length, 1, "no groups run");
  f.clock.now = 4 * 60_000;
  await rank();
  assert.equal((await f.runs()).length, 1);
  f.clock.now = 5 * 60_000;
  await rank();
  assert.equal((await f.runs()).length, 2);
  assert.equal(f.warnings.length, 1);
});

test("a failed groups run keeps the order and retries alone", async (t) => {
  const f = await setup(t);
  await f.flag("fail-groups");
  const eligible = [issue(1), issue(2)];
  const rank = () => f.rank(eligible, [...eligible, waiting(4)]);
  const result = await rank();
  assert.deepEqual(
    result.ranked.map((entry) => [entry.issue.number, entry.group]),
    [
      [2, "G0"],
      [1, "G1"],
    ],
  );
  assert.equal(result.groups.size, 0);
  assert.equal(result.note, GROUPS_NOTE);
  assert.equal(f.warnings.length, 1);
  await f.unflag("fail-groups");
  f.clock.now = 5 * 60_000;
  assert.equal((await rank()).note, null);
  assert.deepEqual((await f.runs()).slice(2), [
    ["1 ready", "2 ready", "4 ready"],
  ]);
});

test("a groups run that names no issue of its input is a failure", async (t) => {
  const f = await setup(t);
  await fs.writeFile(
    join(f.root, "rank.mjs"),
    `import { text } from "node:stream/consumers";
const { issues } = JSON.parse(await text(process.stdin));
const all = issues.some((issue) => issue.number === 4);
const order = all ? [] : issues.map(({ number }) => ({ issue: number, reason: "r", group: "G" }));
console.log(JSON.stringify({ order }));`,
  );
  const eligible = [issue(1), issue(2)];
  const rank = () => f.rank(eligible, [...eligible, waiting(4)]);
  const result = await rank();
  assert.deepEqual(order(result), [
    [1, "r"],
    [2, "r"],
  ]);
  assert.equal(result.note, GROUPS_NOTE);
  assert.equal(f.warnings.length, 1);
  await rank();
  assert.equal(f.commands.length, 2);
  f.clock.now = 5 * 60_000;
  await rank();
  assert.equal(f.commands.length, 3, "only the groups run repeats");
});

test("an issue that left while the hook ran is not in the answer", async (t) => {
  const f = await setup(t);
  await f.flag("delay", "150");
  const first = f.rank([issue(1), issue(2), issue(3)]);
  await sleep(50);
  const second = await f.rank([issue(1), issue(3)]);
  await first;
  assert.deepEqual(order(second), [
    [3, "r3"],
    [1, "r1"],
  ]);
});

test("a slow hook answers with what is known, then with its order", async (t) => {
  const f = await setup(t, { waitMs: 50 });
  await f.flag("delay", "400");
  const settled = async (issues: TrackedIssue[]) => {
    for (;;) {
      const result = await f.rank(issues);
      if (!result.pending) return result;
      await sleep(50);
    }
  };
  const first = await f.rank([issue(1), issue(2)]);
  assert.deepEqual(order(first), [
    [1, "oldest first"],
    [2, "oldest first"],
  ]);
  assert.equal(first.pending, true);
  assert.equal(first.nextKnown, false);
  assert.equal(
    first.note,
    "Patchmill is ranking the issues. The order can change.",
  );
  assert.deepEqual(order(await settled([issue(1), issue(2)])), [
    [2, "r2"],
    [1, "r1"],
  ]);
  const grown = await f.rank([issue(1), issue(2), issue(3)]);
  assert.deepEqual(order(grown), [
    [2, "r2"],
    [1, "r1"],
    [3, "not ranked yet"],
  ]);
  assert.equal(grown.pending, true);
  assert.equal(grown.nextKnown, true);
  await settled([issue(1), issue(2), issue(3)]);
});

test("a slow retry of a failed hook says that the order can change", async (t) => {
  const f = await setup(t, { waitMs: 1000 });
  await f.flag("fail");
  const eligible = [issue(1), issue(2)];
  let result = await f.rank(eligible);
  while (result.pending) result = await f.rank(eligible);
  assert.equal(result.note, FAILED_NOTE);
  await f.unflag("fail");
  await f.flag("delay", "3000");
  f.clock.now = 5 * 60_000;
  const retry = await f.rank(eligible);
  assert.equal(retry.pending, true);
  assert.equal(
    retry.note,
    "Patchmill is ranking the issues. The order can change.",
  );
});

test("only the first entry of an issue names its group, as in a run", async (t) => {
  const f = await setup(t);
  await fs.writeFile(
    join(f.root, "rank.mjs"),
    `console.log(JSON.stringify({ order: [
  { issue: 4, reason: "r" },
  { issue: 4, reason: "r", group: "B" },
  { issue: 1, reason: "r", group: "A" },
] }));`,
  );
  const result = await f.rank([issue(1)], [issue(1), waiting(4)]);
  assert.deepEqual([...result.groups], [[1, "A"]]);
  assert.deepEqual(result.groupOrder, ["A"]);
  assert.equal(result.note, null);
});

test("close ends a running script, and later calls start none", async (t) => {
  const f = await setup(t);
  await f.flag("delay", "60000");
  const eligible = [issue(1), issue(2)];
  const open = f.rank(eligible);
  while (!(await f.runs()).length) await sleep(20);
  f.ranker.close();
  await open;
  await f.rank([issue(1), issue(3)]);
  assert.equal((await f.runs()).length, 1);
  assert.deepEqual(f.warnings, []);
});
