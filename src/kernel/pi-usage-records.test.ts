import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSessionRows } from "./pi-cost.ts";
import {
  parseUsageRecord,
  asyncLaunch,
  childUsageRow,
  notifiedChildFiles,
  readUsageAmounts,
  usageCandidates,
} from "./pi-usage-records.ts";

test("parseSessionRows keeps a broken line as an unreadable row", () => {
  const rows = parseSessionRows(
    Buffer.from('{"a":1}\n{"b":\n\n{"c":3}\n{"cut":'),
  );
  assert.deepEqual(rows, [
    { line: 1, value: { a: 1 } },
    { line: 2, error: "unreadable" },
    { line: 4, value: { c: 3 } },
    { line: 5, error: "unreadable" },
  ]);
});

test("readUsageAmounts reads strict usage", () => {
  assert.deepEqual(
    readUsageAmounts({
      input: 2,
      output: 91,
      cacheRead: 5,
      cacheWrite: 15604,
      cost: { total: 0 },
    }),
    { input: 2, output: 91, cacheRead: 5, cacheWrite: 15604, cost: 0 },
  );
  assert.deepEqual(readUsageAmounts({ input: 1, output: 2, cost: 0.5 }), {
    input: 1,
    output: 2,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0.5,
  });
  assert.deepEqual(readUsageAmounts({ input: 1, output: 1 }), {
    fault: "missing-cost",
  });
  for (const raw of [
    { input: "x", output: 1, cost: 1 },
    { input: 1, output: 1, cost: "x" },
    { input: 1, output: 1, cost: { total: -1 } },
    { input: 1, cost: 1 },
    { input: 1, output: 1, cacheRead: Number.POSITIVE_INFINITY, cost: 1 },
    undefined,
  ])
    assert.deepEqual(readUsageAmounts(raw), { fault: "invalid-usage" });
});

test("readUsageAmounts reads the No reply row as zero amounts", () => {
  assert.deepEqual(
    readUsageAmounts({ input: 0, output: 0, cost: { total: 0 } }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  );
});

const child = (model: string, usage: unknown) => ({
  agent: "reviewer",
  model,
  usage,
  sessionFile: "/x/run-0/session.jsonl",
});

test("usageCandidates lists child records of a subagent tool result", () => {
  const record = {
    type: "message",
    id: "r1",
    message: {
      role: "toolResult",
      toolName: "subagent",
      usage: { input: 9, output: 9, cost: { total: 9 } },
      details: {
        results: [
          child("anthropic/claude-opus-5-5:high", {
            input: 1,
            output: 2,
            cost: 0.1,
          }),
          child("openai-codex/gpt-6.2-sol", { input: 1, output: 2, cost: 0 }),
        ],
      },
    },
  };
  const candidates = usageCandidates(record);
  assert.deepEqual(
    candidates.map(({ kind, childIndex, provider, model }) => ({
      kind,
      childIndex,
      provider,
      model,
    })),
    [
      {
        kind: "child",
        childIndex: 0,
        provider: "anthropic",
        model: "anthropic/claude-opus-5-5:high",
      },
      {
        kind: "child",
        childIndex: 1,
        provider: "openai-codex",
        model: "openai-codex/gpt-6.2-sol",
      },
    ],
  );
  record.message.details.results[1]!.usage = { input: "x" } as never;
  assert.equal(usageCandidates(record).length, 2);
});

test("usageCandidates gives the aggregate only without child usage", () => {
  const record = {
    message: {
      role: "toolResult",
      toolName: "subagent",
      usage: { input: 9, output: 9, cost: { total: 9 } },
      details: { results: [{ agent: "worker" }] },
    },
  };
  assert.deepEqual(usageCandidates(record), [
    { kind: "aggregate", raw: { input: 9, output: 9, cost: { total: 9 } } },
  ]);
});

test("usageCandidates gives an own candidate for an assistant message", () => {
  assert.deepEqual(
    usageCandidates({ message: { role: "assistant", model: "m" } }),
    [{ kind: "own", raw: undefined, model: "m" }],
  );
  assert.deepEqual(
    usageCandidates({
      type: "compaction",
      usage: { input: 1, output: 1, cost: { total: 1 } },
    }),
    [{ kind: "own", raw: { input: 1, output: 1, cost: { total: 1 } } }],
  );
  assert.deepEqual(usageCandidates({ message: { role: "user" } }), []);
  assert.deepEqual(usageCandidates({ type: "session" }), []);
});

test("usageCandidates names the run of a completion child", () => {
  const usage = { input: 1, output: 1, cost: 1 };
  const candidates = usageCandidates({
    message: {
      role: "toolResult",
      toolName: "bg_wait",
      details: {
        results: [],
        completions: [{ runId: "r1", results: [child("p/m", usage)] }],
      },
    },
  });
  assert.deepEqual(candidates, [
    {
      kind: "child",
      childIndex: 0,
      runId: "r1",
      raw: usage,
      model: "p/m",
      provider: "p",
    },
  ]);
});

test("asyncLaunch and notifiedChildFiles find background runs", () => {
  assert.equal(
    asyncLaunch({
      message: {
        role: "toolResult",
        toolName: "subagent",
        details: { asyncId: "r1", results: [] },
      },
    }),
    "r1",
  );
  assert.equal(
    asyncLaunch({
      message: {
        role: "toolResult",
        toolName: "subagent",
        details: {
          asyncId: "r1",
          results: [child("p/m", { input: 1, output: 1, cost: 1 })],
        },
      },
    }),
    undefined,
  );
  assert.deepEqual(
    notifiedChildFiles({
      type: "custom_message",
      customType: "subagent-notify",
      details: {
        runs: [
          { runId: "r2", sessionValue: "/a/child.jsonl" },
          { runId: "r3" },
        ],
      },
    }),
    [{ runId: "r2", sessionFile: "/a/child.jsonl" }],
  );
});

test("readUsageAmounts: only an omitted cache count reads as 0", () => {
  const base = { input: 1, output: 2, cost: 0.1 };
  assert.deepEqual(readUsageAmounts(base), {
    input: 1,
    output: 2,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0.1,
  });
  for (const field of ["cacheRead", "cacheWrite"])
    assert.deepEqual(readUsageAmounts({ ...base, [field]: null }), {
      fault: "invalid-usage",
    });
});

test("parseUsageRecord keeps reading a null cache count as 0", () => {
  const parsed = parseUsageRecord({
    id: "a1",
    message: {
      role: "assistant",
      model: "m",
      usage: { input: 1, output: 2, cacheRead: null, cacheWrite: null },
    },
  });
  assert.equal(parsed.own.length, 1);
});

const usageRow = {
  type: "usage",
  kind: "subagent",
  id: "u1",
  provider: "openai-codex",
  model: "gpt-6.3-astra",
  usage: { input: 1, output: 2, cost: { total: 0.1 } },
  note: "reviewer r1",
};

test("childUsageRow reads the run ID at the end of the note", () => {
  assert.deepEqual(childUsageRow(usageRow), { runId: "r1" });
  assert.deepEqual(childUsageRow({ ...usageRow, note: undefined }), {});
  assert.equal(childUsageRow({ ...usageRow, kind: "other" }), undefined);
  assert.equal(childUsageRow({ ...usageRow, type: "message" }), undefined);
});

test("usageCandidates gives a row candidate for a child usage row", () => {
  assert.deepEqual(usageCandidates(usageRow), [
    {
      kind: "row",
      runId: "r1",
      raw: usageRow.usage,
      model: "gpt-6.3-astra",
      provider: "openai-codex",
    },
  ]);
});

test("a child with its own run ID names it next to the completion's", () => {
  const usage = { input: 1, output: 1, cost: 1 };
  const [candidate] = usageCandidates({
    message: {
      role: "toolResult",
      toolName: "subagent_wait",
      details: {
        completions: [
          { runId: "R", results: [{ ...child("p/m", usage), runId: "C" }] },
        ],
      },
    },
  });
  assert.equal(candidate?.runId, "R");
  assert.equal(candidate?.childRunId, "C");
});

test("asyncLaunch reads each tool that starts a run", () => {
  const launched = (toolName: string) =>
    asyncLaunch({
      message: { role: "toolResult", toolName, details: { asyncId: "r1" } },
    });
  assert.equal(launched("subagent_resume"), "r1");
  assert.equal(launched("subagent_workflow"), "r1");
  assert.equal(launched("subagent_wait"), undefined);
});
