import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  ATTEMPT_A,
  ATTEMPT_B,
  LOST_PROJECTION,
  NO_REPLY,
  R1,
  R2,
  R3,
  R4,
  readRows,
  RETRO,
  SELECTION,
  TRIAGE,
  usageFixture,
  writeRows,
} from "../../test-support/pi-usage-fixture.ts";
import { readUsageEvidence, type UsageEvidence } from "./evidence.ts";
import { isFinished, sourceAt, type UsageSource } from "./source.ts";

async function evidence(
  runs: string,
  key: string,
  options: Parameters<typeof readUsageEvidence>[1] = {},
): Promise<UsageEvidence> {
  return readUsageEvidence(await source(runs, key), options);
}

async function source(runs: string, key: string): Promise<UsageSource> {
  const found = await sourceAt(runs, join(runs, key));
  assert.ok(found, key);
  return found;
}

function where(result: UsageEvidence, file: string) {
  return result.facts.filter((fact) => fact.payload.file === file);
}

const S1 = "sessions/1/session.jsonl";
const S2 = "sessions/2/session.jsonl";

test("evidence: the first attempt gives one fact per usage row", async (t) => {
  const { runs } = await usageFixture(t);
  const result = await evidence(runs, ATTEMPT_A);
  // Three nonzero assistant messages and the compaction; the error row adds nothing.
  assert.deepEqual(
    where(result, S1).map((fact) => fact.line),
    [3, 4, 6, 7],
  );
  assert.ok(
    where(result, S1).every((fact) => fact.payload.phase === "planning"),
  );
  // The priced message, two child records, and one aggregate.
  const second = where(result, S2);
  assert.deepEqual(
    second.map((fact) => fact.line),
    [3, 4, 4, 5],
  );
  assert.ok(second.every((fact) => fact.payload.phase === "implementation"));
  // The child session file and the transcript in subfolders add nothing.
  assert.deepEqual(
    [...new Set(result.facts.map((fact) => fact.payload.file))].sort(),
    [S1, S2],
  );
  assert.deepEqual(result.faults, []);
  assert.equal(result.stopped, true);
  assert.equal(result.unstable, false);
});

test("evidence: async launches give completion and file forms", async (t) => {
  const { root, runs } = await usageFixture(t);
  const result = await evidence(runs, ATTEMPT_A);
  const forms = new Map(result.asyncForms.map((form) => [form.asyncId, form]));
  // Two waits return the same completion; its facts appear once.
  assert.equal(forms.get(R1)?.completion?.facts.length, 1);
  assert.equal(forms.get(R1)?.file, undefined);
  assert.deepEqual(
    result.facts
      .filter((fact) => fact.payload.file === `async/${R1}/completion`)
      .map((fact) => fact.idempotencyKey),
    [],
    "the completion form is for the recorder to choose",
  );
  const file = forms.get(R2)?.file?.facts ?? [];
  assert.equal(file.length, 2);
  assert.ok(file.every((fact) => fact.payload.file === `async/${R2}/file`));
  assert.ok(file.every((fact) => fact.payload.phase === "implementation"));
  assert.equal(forms.get(R2)?.completion, undefined);
  assert.deepEqual(forms.get(R3), { asyncId: R3 });
  assert.deepEqual(result.skipped, [
    { entry: `async/${R3}`, why: "async-usage-not-found" },
  ]);
  const external = join(root, "external", "child-r2.jsonl");
  assert.ok(result.inventory.some((entry) => entry.path === external));
  assert.ok(
    result.inventory.some(
      (entry) => entry.path === join(runs, ATTEMPT_A, "history.jsonl"),
    ),
  );
  // Nothing outside the source is searched for r3.
  assert.ok(
    result.inventory.every(
      (entry) =>
        entry.path.startsWith(join(runs, ATTEMPT_A)) || entry.path === external,
    ),
  );

  await fs.rm(external);
  const gone = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(gone.skipped, [
    { entry: `async/${R2}`, why: "async-usage-not-found" },
    { entry: `async/${R3}`, why: "async-usage-not-found" },
  ]);
  assert.ok(
    gone.inventory.some(
      (entry) => entry.path === external && "missing" in entry,
    ),
  );
});

test("evidence: a planning launch recovers its child file from the Console", async (t) => {
  const { runs } = await usageFixture(t);
  const result = await evidence(runs, ATTEMPT_B);
  const r4 = result.asyncForms.find((form) => form.asyncId === R4);
  assert.equal(r4?.file?.facts.length, 2);
  assert.ok(r4?.file?.facts.every((fact) => fact.payload.phase === "planning"));
  // Two planning replies and two own fork rows; Console usage never counts.
  assert.equal(result.facts.length, 4);
  assert.equal(where(result, "sessions/1/console-planning.jsonl").length, 2);
  assert.deepEqual(result.skipped, []);
});

test("evidence: an interactive attempt without its projection is skipped", async (t) => {
  const { runs } = await usageFixture(t);
  const result = await evidence(runs, LOST_PROJECTION);
  assert.deepEqual(result.skipped, [
    { entry: "sessions/1", why: "planning-record-missing" },
  ]);
  assert.deepEqual(result.facts, []);
});

test("evidence: a file that changes during the read is unstable", async (t) => {
  const { runs } = await usageFixture(t);
  const target = join(runs, ATTEMPT_A, S1);
  let calls = 0;
  const result = await evidence(runs, ATTEMPT_A, {
    async stat(path) {
      const stat = await fs.stat(path);
      if (path !== target) return stat;
      calls += 1;
      return { size: stat.size, mtimeMs: stat.mtimeMs + calls };
    },
  });
  assert.equal(result.unstable, true);
});

test("evidence: a summary takes the model of the message before it", async (t) => {
  const { runs } = await usageFixture(t);
  const result = await evidence(runs, ATTEMPT_A);
  const compaction = where(result, S1).find((fact) => fact.line === 7);
  assert.equal(compaction?.payload.model, "gpt-5.6-sol");
  assert.equal(compaction?.payload.provider, "openai-codex");
  const aggregate = where(result, S2).find((fact) => fact.line === 5);
  assert.equal(aggregate?.payload.model, undefined);
  assert.equal(aggregate?.payload.provider, undefined);
});

test("evidence: token fields equal the recorded usage", async (t) => {
  const { runs } = await usageFixture(t);
  const result = await evidence(runs, ATTEMPT_A);
  const rows = await readRows(join(runs, ATTEMPT_A, S1));
  for (const fact of where(result, S1)) {
    const row = rows[fact.line - 1] as {
      usage?: Record<string, unknown>;
      message?: { usage: Record<string, unknown> };
    };
    const usage = (row.message?.usage ?? row.usage)!;
    assert.deepEqual(
      [
        fact.payload.inputTokens,
        fact.payload.outputTokens,
        fact.payload.cacheReadTokens,
        fact.payload.cacheWriteTokens,
      ],
      [usage.input, usage.output, usage.cacheRead, usage.cacheWrite],
    );
  }
});

test("evidence: only the cost 0 child is Unpriced next to a priced parent", async (t) => {
  const { runs } = await usageFixture(t);
  const result = await evidence(runs, ATTEMPT_A);
  const [parent, priced, unpriced] = where(result, S2);
  assert.equal(parent?.payload.unpriced, false);
  assert.equal(priced?.payload.unpriced, false);
  assert.equal(priced?.payload.provider, "openai-codex");
  assert.equal(priced?.payload.model, "gpt-5.6-terra");
  assert.equal(unpriced?.payload.unpriced, true);
  assert.equal(unpriced?.payload.costUsd, 0);
  assert.equal(unpriced?.payload.provider, "claude-bridge");
});

test("evidence: a fork, a projection, and empty sessions count only own rows", async (t) => {
  const { runs } = await usageFixture(t);
  const fork = (await evidence(runs, ATTEMPT_B)).facts.filter((fact) =>
    fact.payload.file.startsWith("sessions/2/"),
  );
  assert.deepEqual(
    fork.map((fact) => fact.line),
    [5, 6],
  );
  const noReply = await evidence(runs, NO_REPLY);
  assert.deepEqual([noReply.facts, noReply.faults], [[], []]);
  const dir = join(runs, ATTEMPT_A, "sessions", "3");
  await fs.mkdir(dir);
  const empty = await evidence(runs, ATTEMPT_A);
  assert.equal(empty.facts.length, 8);
  await writeRows(
    join(dir, "header.jsonl"),
    (await readRows(join(runs, ATTEMPT_A, S1))).slice(0, 1),
  );
  const withHeader = await evidence(runs, ATTEMPT_A);
  assert.equal(withHeader.facts.length, 8);
  assert.deepEqual(
    withHeader.skipped.filter((skip) => skip.entry === "sessions/3"),
    [{ entry: "sessions/3", why: "no-phase" }],
  );
});

test("evidence: keys are stable and do not hold the content", async (t) => {
  const { runs } = await usageFixture(t);
  const first = await evidence(runs, ATTEMPT_A);
  const second = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(
    first.facts.map((fact) => fact.idempotencyKey),
    second.facts.map((fact) => fact.idempotencyKey),
  );
  assert.ok(
    first.facts.every((fact) =>
      fact.idempotencyKey.startsWith(`usage:${ATTEMPT_A}:`),
    ),
  );
  const path = join(runs, ATTEMPT_A, S1);
  const rows = (await readRows(path)) as {
    message: { usage: { output: number } };
  }[];
  rows[2]!.message.usage.output += 1;
  await writeRows(path, rows);
  const changed = await evidence(runs, ATTEMPT_A);
  assert.equal(
    changed.facts.find((fact) => fact.line === 3 && fact.payload.file === S1)
      ?.idempotencyKey,
    first.facts.find((fact) => fact.line === 3 && fact.payload.file === S1)
      ?.idempotencyKey,
  );
});

type Row = {
  timestamp?: string;
  message: { usage?: Record<string, unknown> };
};

test("evidence: bad usage rows are faults without facts", async (t) => {
  const { runs } = await usageFixture(t);
  const path = join(runs, ATTEMPT_A, S1);
  const rows = (await readRows(path)) as Row[];
  delete rows[2]!.message.usage!.cost;
  rows[3]!.message.usage!.input = "x";
  rows[5]!.message.usage!.cost = "x";
  await writeRows(path, rows);
  const result = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(
    result.faults.map((fault) => [
      fault.payload.reason,
      fault.payload.file,
      fault.payload.line,
    ]),
    [
      ["missing-cost", S1, 3],
      ["invalid-usage", S1, 4],
      ["invalid-usage", S1, 6],
    ],
  );
  assert.deepEqual(
    where(result, S1).map((fact) => fact.line),
    [7],
  );
  const hash = where(result, S1)[0]!.fileHash;
  assert.equal(
    result.faults[0]?.base,
    `${ATTEMPT_A}:missing-cost:${S1}:3:${hash}`,
  );
});

test("evidence: a row without a time or without usage is invalid", async (t) => {
  const { runs } = await usageFixture(t);
  const path = join(runs, ATTEMPT_A, S1);
  const rows = (await readRows(path)) as Row[];
  delete rows[2]!.timestamp;
  delete rows[3]!.message.usage;
  await writeRows(path, rows);
  const result = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(
    result.faults.map((fault) => [fault.payload.reason, fault.payload.line]),
    [
      ["invalid-usage", 3],
      ["invalid-usage", 4],
    ],
  );
});

test("evidence: a cut-off last line is unreadable for that line only", async (t) => {
  const { runs } = await usageFixture(t);
  const path = join(runs, ATTEMPT_A, S1);
  await fs.appendFile(path, '{"type":"message","id":"cut","mess');
  const result = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(
    result.faults.map((fault) => [fault.payload.reason, fault.payload.line]),
    [["unreadable", 8]],
  );
  assert.deepEqual(
    where(result, S1).map((fact) => fact.line),
    [3, 4, 6, 7],
  );
  assert.ok(result.facts.every((fact) => fact.line !== 8));
});

test("evidence: phases come from result.json without history", async (t) => {
  const { runs } = await usageFixture(t);
  await fs.rm(join(runs, ATTEMPT_A, "history.jsonl"));
  const fromResult = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(fromResult.skipped, [
    { entry: `async/${R3}`, why: "async-usage-not-found" },
  ]);
  assert.ok(
    where(fromResult, S2).every(
      (fact) => fact.payload.phase === "implementation",
    ),
  );
  await fs.rm(join(runs, ATTEMPT_A, "result.json"));
  const none = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(none.skipped, [
    { entry: "sessions/1", why: "no-phase" },
    { entry: "sessions/2", why: "no-phase" },
  ]);
  assert.deepEqual(none.facts, []);
  assert.deepEqual(none.asyncForms, []);
});

test("evidence: triage, ranking, and Retro sources have fixed phases", async (t) => {
  const { runs } = await usageFixture(t);
  const triage = await source(runs, TRIAGE);
  assert.equal(triage.issue, 7);
  assert.deepEqual(
    (await readUsageEvidence(triage)).facts.map((fact) => fact.payload.phase),
    ["triage"],
  );
  const selection = await source(runs, SELECTION);
  assert.equal(selection.issue, undefined);
  const selected = await readUsageEvidence(selection);
  assert.deepEqual(
    selected.facts.map((fact) => fact.payload.phase),
    ["selection"],
  );
  assert.equal(selected.stopped, false);
  const retro = await source(runs, RETRO);
  assert.deepEqual([retro.kind, retro.issue], ["retro", 7]);
  assert.deepEqual(
    (await readUsageEvidence(retro)).facts.map((fact) => fact.payload.phase),
    ["retro"],
  );
  assert.equal(
    await sourceAt(runs, join(runs, "issue-7", "console")),
    undefined,
  );
});

const HOUR = 60 * 60 * 1000;

async function touch(dir: string, at: Date): Promise<void> {
  async function walk(path: string): Promise<void> {
    await fs.utimes(path, at, at);
    if (!(await fs.stat(path)).isDirectory()) return;
    for (const name of await fs.readdir(path)) await walk(join(path, name));
  }
  await walk(dir);
}

test("isFinished: Run attempts, triage, Retros, and ranking", async (t) => {
  const { runs } = await usageFixture(t);
  const now = new Date("2026-12-14T12:00:00.000Z");
  const input = (held: boolean, alive = false) => ({
    now,
    host: "fixture",
    probeIssueLock: async () => held,
    isProcessAlive: () => alive,
  });
  const attempt = await source(runs, ATTEMPT_A);
  await fs.rm(join(attempt.dir, "result.json"));
  await touch(attempt.dir, new Date(now.getTime() - 10 * 60 * 1000));
  assert.equal(await isFinished(attempt, input(true)), false);
  assert.equal(await isFinished(attempt, input(false)), false);
  await touch(attempt.dir, new Date(now.getTime() - 2 * HOUR));
  assert.equal(await isFinished(attempt, input(false)), true);
  assert.equal(await isFinished(attempt, input(true)), false);

  const triage = await source(runs, TRIAGE);
  await fs.writeFile(
    join(triage.dir, "source.json"),
    JSON.stringify({ issue: 7, pid: 4242, host: "fixture" }),
  );
  await touch(triage.dir, new Date(now.getTime() - 2 * HOUR));
  assert.equal(await isFinished(triage, input(false, true)), false);
  assert.equal(await isFinished(triage, input(false, false)), true);
  await touch(triage.dir, new Date(now.getTime() - 10 * 60 * 1000));
  assert.equal(await isFinished(triage, input(false, false)), false);

  const retro = await source(runs, RETRO);
  await fs.rm(join(retro.dir, "source.json"));
  await touch(retro.dir, new Date(now.getTime() - 2 * HOUR));
  assert.equal(await isFinished(retro, input(true)), false);
  assert.equal(await isFinished(retro, input(false)), true);

  const selection = await source(runs, SELECTION);
  await touch(selection.dir, new Date(now.getTime() - 2 * HOUR));
  assert.equal(await isFinished(selection, input(false)), true);
});

test("evidence: a FIFO in a session folder is unreadable and does not block", async (t) => {
  if (process.platform === "win32") return t.skip("no FIFOs");
  const { runs } = await usageFixture(t);
  const fifo = join(runs, ATTEMPT_A, "sessions", "2", "pipe.jsonl");
  execFileSync("mkfifo", [fifo]);
  const result = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(
    result.faults.map((fault) => [fault.payload.reason, fault.payload.file]),
    [["unreadable", "sessions/2/pipe.jsonl"]],
  );
});

test("evidence: two rows with one entry ID and other usage are a conflict", async (t) => {
  const { runs } = await usageFixture(t);
  const path = join(runs, ATTEMPT_A, S1);
  const rows = (await readRows(path)) as Row[];
  const replay = structuredClone(rows[2]!);
  const changed = structuredClone(rows[2]!);
  (changed.message.usage!.output as number) += 1;
  await writeRows(path, [...rows, replay, changed]);
  const result = await evidence(runs, ATTEMPT_A);
  assert.deepEqual(
    where(result, S1).map((fact) => fact.line),
    [3, 4, 6, 7],
  );
  assert.deepEqual(
    result.faults.map((fault) => [fault.payload.reason, fault.payload.line]),
    [["conflict", rows.length + 2]],
  );
});

test(
  "evidence: a FIFO at a metadata path does not block",
  { timeout: 10_000 },
  async (t) => {
    if (process.platform === "win32") return t.skip("no FIFOs");
    const { runs } = await usageFixture(t);
    await fs.rm(join(runs, TRIAGE, "source.json"));
    execFileSync("mkfifo", [join(runs, TRIAGE, "source.json")]);
    await fs.rm(join(runs, ATTEMPT_A, "history.jsonl"));
    execFileSync("mkfifo", [join(runs, ATTEMPT_A, "history.jsonl")]);
    const triage = await source(runs, TRIAGE);
    assert.equal(triage.issue, undefined);
    const read = await readUsageEvidence(triage);
    assert.deepEqual(read.facts, []);
    assert.deepEqual(
      read.faults.map((fault) => [fault.payload.reason, fault.payload.file]),
      [["unreadable", "source.json"]],
    );
    assert.ok((await evidence(runs, ATTEMPT_A)).facts.length > 0);
  },
);

test("evidence: a model name the ledger cannot store is invalid usage", async (t) => {
  const { runs } = await usageFixture(t);
  const path = join(runs, ATTEMPT_A, S1);
  const rows = (await readRows(path)) as Row[];
  const bad = structuredClone(rows[2]!);
  bad.id = "bad00001";
  (bad.message as Record<string, unknown>).provider = "\ud800";
  await writeRows(path, [...rows, bad]);
  const result = await evidence(runs, ATTEMPT_A);
  assert.equal(
    where(result, S1).some((fact) => fact.line === rows.length + 1),
    false,
  );
  assert.deepEqual(
    result.faults.map((fault) => [fault.payload.reason, fault.payload.line]),
    [["invalid-usage", rows.length + 1]],
  );
});
