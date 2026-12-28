import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { writeRows } from "../../test-support/pi-usage-fixture.ts";
import {
  BACKGROUND,
  backgroundRows,
  completionOf,
  FOREGROUND,
  foregroundRows,
  type ToolResultRow,
  type UsageRow,
} from "../../test-support/pi-usage-subagents-fixture.ts";
import { openCloneLocalLedger } from "../ledger/clone-local.ts";
import type { LedgerEvent } from "../ledger/types.ts";
import { createUsageRecorder } from "./recorder.ts";

const RUNNER = { name: "host", instanceId: "i-1" };
const A = "20261226-112634-1876";
const B = "20261227-112634-1877";
const FILE = "sessions/1/session.jsonl";
const CHILD = "gpt-6.3-astra";

type Recorded = Extract<LedgerEvent, { type: "usage.recorded" }>;

async function setup(t: TestContext) {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-usage-091-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const runs = join(root, "runs");
  const ledger = await openCloneLocalLedger({
    path: join(root, "ledger.sqlite"),
    now: () => new Date("2026-12-27T12:00:00.000Z"),
  });
  t.after(() => ledger.close());
  const logs: string[] = [];
  const events = () => ledger.readAfter(0, { limit: 500 });
  return {
    logs,
    events,
    /** Writes the child session file that the notice of `outer` names. */
    async writeChild(rows: unknown[]) {
      await writeRows(join(root, "outer.jsonl"), rows);
    },
    /** The facts, without the parent's own replies. */
    async children(): Promise<Recorded[]> {
      return (await events()).filter(
        (event): event is Recorded =>
          event.type === "usage.recorded" &&
          event.payload.model !== "claude-opus-5-6",
      );
    },
    async faults() {
      return (await events()).filter((event) => event.type === "usage.faulted");
    },
    /** Writes one Run attempt and records it with a new recorder. */
    async record(attempt: string, rows: unknown[], other?: unknown[]) {
      const dir = join(runs, "issue-336", attempt);
      await fs.mkdir(join(dir, "sessions", "1"), { recursive: true });
      await fs.writeFile(
        join(dir, "result.json"),
        JSON.stringify({ sessions: [{ phase: "implementation" }] }),
      );
      await writeRows(join(dir, FILE), rows);
      if (other) await writeRows(join(dir, "sessions/1/z.jsonl"), other);
      await fs.rm(join(dir, "usage-recorded.json"), { force: true });
      await createUsageRecorder({
        ledger,
        runsDir: runs,
        runner: RUNNER,
        host: "fixture",
        now: () => new Date("2026-12-27T12:00:00.000Z"),
        log: (line) => logs.push(line),
        probeIssueLock: async () => false,
        isProcessAlive: () => false,
      }).sourceEnded(dir);
    },
    /** A fact as Patchmill recorded it before it knew the 0.91 rows. */
    async seedOld(attempt: string, entry: string, model?: string, file = FILE) {
      const source = `issue-336/${attempt}`;
      const hash = createHash("sha256")
        .update(JSON.stringify([file, entry, null]))
        .digest("hex");
      await ledger.append([
        {
          idempotencyKey: `usage:${source}:${hash}`,
          occurredAt: "2026-12-26T15:02:30.838Z",
          runner: RUNNER,
          issue: 336,
          runAttemptId: attempt,
          type: "usage.recorded",
          payload: {
            source,
            file,
            phase: "implementation",
            ...(model ? { provider: "openai-codex", model } : {}),
            inputTokens: 1,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 1,
            unpriced: false,
          },
        },
      ]);
    },
  };
}

const files = (facts: Recorded[]) =>
  facts.map((fact) => fact.payload.file).sort();

/** The background result with a second child, which has no model. Its usage
 * stays on the tool result. */
function withUnattributed(result: ToolResultRow): ToolResultRow {
  const copy = structuredClone(result);
  const { results } = completionOf(copy);
  const rest = structuredClone(results[0]!);
  delete rest.model;
  rest.usage = { input: 7, output: 7, cacheRead: 0, cacheWrite: 0, cost: 0.5 };
  results.push(rest);
  copy.message.usage = { input: 7, output: 7, cost: { total: 0.5 } };
  return copy;
}

/** A completion `R` with the children `C` and `D`, and the row of `C`. */
function workflow(b: { row: UsageRow; result: ToolResultRow }) {
  const row = { ...structuredClone(b.row), note: "reviewer C" };
  const result = structuredClone(b.result);
  const completion = completionOf(result);
  completion.runId = "R";
  const [first] = completion.results;
  completion.results = [
    { ...first!, runId: "C" },
    { ...structuredClone(first!), runId: "D" },
  ];
  return { row, result };
}

test("a background child is one fact of its completion", async (t) => {
  const s = await setup(t);
  await s.record(A, Object.values(await backgroundRows()));
  const [fact, ...rest] = await s.children();
  assert.deepEqual(rest, []);
  assert.equal(fact?.payload.file, `async/${BACKGROUND}/completion`);
  assert.equal(fact?.payload.provider, "openai-codex");
  assert.equal(fact?.payload.model, CHILD);
  assert.equal(fact?.payload.costUsd, 1.0810711999999998);
});

test("a foreground child is one fact of its entry", async (t) => {
  const s = await setup(t);
  await s.record(A, await foregroundRows());
  const facts = await s.children();
  assert.deepEqual(files(facts), [FILE, FILE]);
  assert.deepEqual(
    facts.map((fact) => fact.payload.costUsd),
    [0.7259907999999999, 0.4219388],
  );
  assert.equal(facts.length, FOREGROUND.length);
});

test("a row without its result counts, and a later attempt adds nothing", async (t) => {
  const s = await setup(t);
  const { header, reply, launch, row, result } = await backgroundRows();
  await s.record(A, [header, reply, launch, row]);
  const before = await s.children();
  assert.deepEqual(files(before), [`async/${BACKGROUND}/rows`]);
  assert.ok(!s.logs.some((line) => line.includes("usage skipped")));
  await s.record(B, [header, result]);
  assert.deepEqual(await s.children(), before);
  await s.record(B, [header, { ...row, id: "new-row" }]);
  assert.deepEqual(await s.children(), before);
});

for (const [name, second] of [
  ["another attempt", B],
  ["the same attempt", A],
] as const)
  test(`a completion in ${name} adds only the child without a row`, async (t) => {
    const s = await setup(t);
    const b = await backgroundRows();
    const { row, result } = workflow(b);
    await s.record(A, [b.header, row]);
    const later = second === A ? [b.header, row, result] : [b.header, result];
    await s.record(second, later);
    const facts = await s.children();
    assert.deepEqual(files(facts), ["async/C/rows", "async/R/completion"]);
    await s.record(second, later);
    assert.deepEqual(await s.children(), facts);
  });

test("a row that the ledger holds under its old key adds nothing", async (t) => {
  const b = await backgroundRows();
  const { header, launch, row } = b;
  for (const rows of [[header, launch, row], Object.values(b)]) {
    const s = await setup(t);
    await s.seedOld(A, row.id, CHILD);
    await s.record(A, rows);
    assert.equal((await s.children()).length, 1);
  }
});

test("a new row next to a held one of the same run counts", async (t) => {
  const s = await setup(t);
  const { header, row } = await backgroundRows();
  await s.seedOld(A, row.id, CHILD);
  await s.record(A, [header, row, { ...row, id: "increase" }]);
  assert.deepEqual(files(await s.children()), [
    `async/${BACKGROUND}/rows`,
    FILE,
  ]);
});

test("old facts of a row and of the rest cover both kinds of child", async (t) => {
  const s = await setup(t);
  const { header, row, result } = await backgroundRows();
  await s.seedOld(A, row.id, CHILD);
  await s.seedOld(A, result.id);
  await s.record(A, [header, row, withUnattributed(result)]);
  assert.equal((await s.children()).length, 2);
});

test("an old fact of the rest does not hide a child with a model", async (t) => {
  const s = await setup(t);
  const { header, result } = await backgroundRows();
  await s.seedOld(A, result.id);
  const rows = [header, withUnattributed(result)];
  await s.record(A, rows);
  const facts = await s.children();
  assert.deepEqual(
    facts.map((fact) => fact.payload.model),
    [undefined, CHILD],
  );
  await s.record(A, rows);
  assert.deepEqual(await s.children(), facts);
});

test("an old fact of the rest adds the attributed children of each completion", async (t) => {
  const s = await setup(t);
  const { header, result } = await backgroundRows();
  await s.seedOld(A, result.id);
  const both = withUnattributed(result);
  const second = structuredClone(completionOf(result));
  second.runId = "second";
  both.message.details.completions!.push(second);
  await s.record(A, [header, both]);
  assert.deepEqual(files(await s.children()), [
    `async/${BACKGROUND}/completion`,
    "async/second/completion",
    FILE,
  ]);
});

test("a held completion adds nothing in its source or a later attempt", async (t) => {
  const s = await setup(t);
  const b = await backgroundRows();
  await s.record(A, Object.values(b));
  const before = await s.events();
  await s.record(A, Object.values(b));
  await s.record(B, [b.header, { ...b.row, id: "new-row" }, b.result]);
  assert.deepEqual(await s.events(), before);
});

test("a row of a child with its own run ID adds nothing to its completion", async (t) => {
  const s = await setup(t);
  const b = await backgroundRows();
  const { row, result } = workflow(b);
  completionOf(result).results.pop();
  await s.record(A, [b.header, row, result]);
  assert.deepEqual(files(await s.children()), ["async/R/completion"]);
});

test("a child without a model counts as a child, not as the aggregate", async (t) => {
  const s = await setup(t);
  const { header, row, result } = await backgroundRows();
  await s.record(A, [header, row, withUnattributed(result)]);
  const facts = await s.children();
  assert.deepEqual(files(facts), [
    `async/${BACKGROUND}/completion`,
    `async/${BACKGROUND}/completion`,
  ]);
  assert.deepEqual(
    facts.map((fact) => fact.payload.costUsd).sort(),
    [0.5, 1.0810711999999998],
  );
});

test("a row counts when its result is in another session file than the launch", async (t) => {
  const s = await setup(t);
  const { header, launch, row, result } = await backgroundRows();
  await s.record(A, [header, launch], [header, row, withUnattributed(result)]);
  assert.deepEqual(files(await s.children()), [
    `async/${BACKGROUND}/completion`,
    `async/${BACKGROUND}/completion`,
  ]);
  assert.ok(!s.logs.some((line) => line.includes("usage skipped")));
});

const OTHER = "sessions/1/z.jsonl";

test("a row in two session files keeps the old key of each file", async (t) => {
  for (const file of [FILE, OTHER]) {
    const s = await setup(t);
    const { header, row } = await backgroundRows();
    await s.seedOld(A, row.id, CHILD, file);
    await s.record(A, [header, row], [header, row]);
    assert.deepEqual(files(await s.children()), [file]);
  }
});

test("a row with another time in a second session file is a conflict", async (t) => {
  const s = await setup(t);
  const { header, row } = await backgroundRows();
  const later = new Date(Date.parse(row.timestamp) + 1000).toISOString();
  await s.record(A, [header, row], [header, { ...row, timestamp: later }]);
  assert.equal((await s.children()).length, 1);
  assert.deepEqual(
    (await s.faults()).map((event) => event.payload.reason),
    ["conflict"],
  );
});

/** A launch of the run `outer`, and the notice that names its session file. */
async function outerRun(s: Awaited<ReturnType<typeof setup>>, rows: unknown[]) {
  const { header, launch } = await backgroundRows();
  launch.message.details.asyncId = "outer";
  await s.writeChild([header, ...rows]);
  await s.record(A, [
    header,
    launch,
    {
      type: "custom_message",
      customType: "subagent-notify",
      id: "notice",
      timestamp: launch.timestamp,
      details: {
        runs: [{ runId: "outer", sessionValue: "../../../outer.jsonl" }],
      },
    },
  ]);
}

/** A wait result with two runs, each with one child at index 0. */
async function twoRuns() {
  const { row, result } = await backgroundRows();
  const second = structuredClone(completionOf(result));
  second.runId = "second";
  second.results[0]!.usage.cost = 2;
  result.message.details.completions!.push(second);
  const secondRow = { ...structuredClone(row), id: "row-2" };
  secondRow.note = "reviewer second";
  secondRow.usage.cost.total = 2;
  return { row, secondRow, result };
}

test("a recovered child file counts each run of a wait once", async (t) => {
  const s = await setup(t);
  const { row, secondRow, result } = await twoRuns();
  await outerRun(s, [row, secondRow, result, { ...result, id: "again" }]);
  assert.deepEqual(
    (await s.children()).map((fact) => fact.payload.costUsd),
    [1.0810711999999998, 2],
  );
  assert.deepEqual(await s.faults(), []);
});

test("a recovered child file adds nothing to its facts with old keys", async (t) => {
  const s = await setup(t);
  const { row, secondRow, result } = await twoRuns();
  const file = "async/outer/file";
  await s.seedOld(A, row.id, CHILD, file);
  await s.seedOld(A, secondRow.id, CHILD, file);
  await outerRun(s, [row, secondRow, result]);
  assert.equal((await s.children()).length, 2);
});

test("a broken row is a fault only without its result", async (t) => {
  const { header, row, result } = await backgroundRows();
  row.usage.input = "broken";
  const alone = await setup(t);
  await alone.record(A, [header, row]);
  assert.equal((await alone.faults()).length, 1);
  assert.deepEqual(await alone.children(), []);
  const both = await setup(t);
  await both.record(A, [header, row, result]);
  assert.deepEqual(await both.faults(), []);
  assert.equal((await both.children()).length, 1);
});
