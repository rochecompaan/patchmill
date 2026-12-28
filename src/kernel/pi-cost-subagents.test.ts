import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { writeRows } from "../../test-support/pi-usage-fixture.ts";
import {
  BACKGROUND,
  backgroundRows,
  completionOf,
  FOREGROUND,
  foregroundRows,
} from "../../test-support/pi-usage-subagents-fixture.ts";
import { readSessionUsage } from "./pi-cost.ts";

const CHILD = "gpt-6.3-astra";
const BACKGROUND_COST = 1.0810711999999998;
const FOREGROUND_COSTS = [0.7259907999999999, 0.4219388];

async function directory(
  t: TestContext,
  files: Record<string, unknown[]>,
): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-cost-091-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const [name, rows] of Object.entries(files)) {
    await fs.mkdir(dirname(join(dir, name)), { recursive: true });
    await writeRows(join(dir, name), rows);
  }
  return dir;
}

/** The recorded cost of each counted child of the reviewer's model. */
async function childCosts(dir: string): Promise<(number | undefined)[]> {
  const records = await readSessionUsage(dir);
  return (records ?? [])
    .filter((record) => record.model === CHILD)
    .map((record) => record.usage.costUsd);
}

/** One reply of a child session, or its copy in a transcript. */
const childReply = (total: number, id?: string) => ({
  type: "message",
  ...(id ? { id } : {}),
  message: {
    role: "assistant",
    model: CHILD,
    usage: { input: 10, output: 5, cost: { total } },
  },
});

const transcript = (run: string) =>
  `subagent-artifacts/${run}_reviewer_0_transcript.jsonl`;

test("a background child counts once below a parent named session.jsonl", async (t) => {
  const b = await backgroundRows();
  const dir = await directory(t, { "session.jsonl": Object.values(b) });
  assert.deepEqual(await childCosts(dir), [BACKGROUND_COST]);
  assert.equal((await readSessionUsage(dir))?.length, 2);
});

test("each foreground child counts once", async (t) => {
  const dir = await directory(t, { "parent.jsonl": await foregroundRows() });
  assert.deepEqual(await childCosts(dir), FOREGROUND_COSTS);
});

test("only the child files count when they are below the directory", async (t) => {
  const b = await backgroundRows();
  const dir = await directory(t, {
    "session.jsonl": Object.values(b),
    [`${BACKGROUND}/run-0/session.jsonl`]: [childReply(3, "c1")],
  });
  assert.deepEqual(await childCosts(dir), [3]);
  const foreground = await directory(t, {
    "parent.jsonl": await foregroundRows(),
    [`${FOREGROUND[0]}/run-0/session.jsonl`]: [childReply(4, "c1")],
    [`${FOREGROUND[1]}/run-0/session.jsonl`]: [childReply(5, "c2")],
  });
  assert.deepEqual((await childCosts(foreground)).sort(), [4, 5]);
});

test("a row without its tool result counts once", async (t) => {
  const { header, reply, launch, row } = await backgroundRows();
  const dir = await directory(t, {
    "session.jsonl": [header, reply, launch, row],
  });
  assert.deepEqual(await childCosts(dir), [BACKGROUND_COST]);
});

test("a completion that a second wait repeats counts once", async (t) => {
  const b = await backgroundRows();
  const dir = await directory(t, {
    "session.jsonl": [...Object.values(b), { ...b.result, id: "again" }],
  });
  assert.deepEqual(await childCosts(dir), [BACKGROUND_COST]);
});

test("the last entry of a run counts when its usage grew", async (t) => {
  const b = await backgroundRows();
  const later = structuredClone(b.result);
  later.id = "later";
  completionOf(later).results[0]!.usage.cost = 2;
  const increase = structuredClone(b.row);
  increase.id = "increase";
  increase.usage.cost.total = 2 - BACKGROUND_COST;
  const dir = await directory(t, {
    "session.jsonl": [...Object.values(b), increase, later],
  });
  assert.deepEqual(await childCosts(dir), [2]);
});

test("a completion whose child has its own run ID counts once", async (t) => {
  const b = await backgroundRows();
  completionOf(b.result).results[0]!.runId = "C";
  b.row.note = "reviewer C";
  const dir = await directory(t, { "session.jsonl": Object.values(b) });
  assert.deepEqual(await childCosts(dir), [BACKGROUND_COST]);
});

test("two runs of one wait result both count", async (t) => {
  const b = await backgroundRows();
  const second = structuredClone(completionOf(b.result));
  second.runId = "second";
  b.result.message.details.completions!.push(second);
  const row = { ...b.row, id: "row-2", note: "reviewer second" };
  const { result, ...before } = b;
  const dir = await directory(t, {
    "session.jsonl": [...Object.values(before), row, result],
  });
  assert.deepEqual(await childCosts(dir), [BACKGROUND_COST, BACKGROUND_COST]);
});

test("a row without a note counts", async (t) => {
  const { header, row } = await backgroundRows();
  delete row.note;
  const dir = await directory(t, { "session.jsonl": [header, row] });
  assert.deepEqual(await childCosts(dir), [BACKGROUND_COST]);
});

test("without the result, a child session wins over its row and transcript", async (t) => {
  const { header, reply, launch, row } = await backgroundRows();
  for (const folder of ["", "parent/run-0/"]) {
    const dir = await directory(t, {
      "session.jsonl": [header, reply, launch, row],
      [`${BACKGROUND}/run-0/session.jsonl`]: [childReply(3, "c1")],
      [`${folder}${transcript(BACKGROUND)}`]: [childReply(3)],
    });
    assert.deepEqual(await childCosts(dir), [3], folder);
  }
});

test("without the result and the child session, the row wins over the transcript", async (t) => {
  const { header, reply, launch, row } = await backgroundRows();
  const dir = await directory(t, {
    "session.jsonl": [header, reply, launch, row],
    [transcript(BACKGROUND)]: [childReply(3)],
  });
  assert.deepEqual(await childCosts(dir), [BACKGROUND_COST]);
});

test("a transcript that is the only evidence counts", async (t) => {
  const { header, reply, launch } = await backgroundRows();
  const dir = await directory(t, {
    "session.jsonl": [header, reply, launch],
    [transcript(BACKGROUND)]: [childReply(3)],
  });
  assert.deepEqual(await childCosts(dir), [3]);
});
