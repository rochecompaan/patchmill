import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openCloneLocalLedger } from "../ledger/clone-local.ts";
import type {
  EventLedger,
  LedgerEvent,
  NewLedgerEvent,
} from "../ledger/types.ts";
import {
  ATTEMPT_A,
  ATTEMPT_B,
  LOST_PROJECTION,
  R2,
  R3,
  R4,
  readRows,
  SELECTION,
  TRIAGE,
  usageFixture,
  writeRows,
} from "../../test-support/pi-usage-fixture.ts";
import { readUsageEvidence } from "./evidence.ts";
import type { StatFn } from "./inventory.ts";
import { readMarker } from "./marker.ts";
import {
  createUsageRecorder,
  isUsageRecorded,
  type UsageRecorder,
} from "./recorder.ts";
import { listSources } from "./source.ts";

const HOUR = 60 * 60 * 1000;
const S1 = "sessions/1/session.jsonl";
const S2 = "sessions/2/session.jsonl";

/** A ledger whose appends can fail with a plain error. */
class FlakyLedger implements EventLedger {
  inner: EventLedger;
  fail = false;
  constructor(inner: EventLedger) {
    this.inner = inner;
  }
  get ledgerId() {
    return this.inner.ledgerId;
  }
  append(events: readonly NewLedgerEvent[]) {
    if (this.fail) return Promise.reject(new Error("disk full"));
    return this.inner.append(events);
  }
  readAfter(position: number, options?: { limit?: number }) {
    return this.inner.readAfter(position, options);
  }
  summary() {
    return this.inner.summary();
  }
  close() {
    return this.inner.close();
  }
}

type Setup = {
  root: string;
  runs: string;
  ledger: FlakyLedger;
  logs: string[];
  clock: { now: Date };
  lock: { held: boolean };
  recorder(options?: { stat?: StatFn }): UsageRecorder;
  newLedger(): Promise<void>;
  events(): Promise<LedgerEvent[]>;
};

async function openLedger(t: TestContext, root: string, name: string) {
  const ledger = await openCloneLocalLedger({
    path: join(root, name),
    now: () => new Date("2026-12-14T12:00:00.000Z"),
  });
  t.after(() => ledger.close());
  return ledger;
}

async function setup(t: TestContext): Promise<Setup> {
  const { root, runs } = await usageFixture(t);
  const ledger = new FlakyLedger(await openLedger(t, root, "ledger.sqlite"));
  const logs: string[] = [];
  // The fixture copy is new, so sources without an end need the quiet hour.
  const clock = { now: new Date(Date.now() + 2 * HOUR) };
  const lock = { held: false };
  let ledgers = 0;
  return {
    root,
    runs,
    ledger,
    logs,
    clock,
    lock,
    recorder: (options = {}) =>
      createUsageRecorder({
        ledger,
        runsDir: runs,
        runner: { name: "host", instanceId: "i-1" },
        host: "fixture",
        now: () => clock.now,
        log: (line) => logs.push(line),
        probeIssueLock: async () => lock.held,
        isProcessAlive: () => false,
        ...options,
      }),
    async newLedger() {
      ledgers += 1;
      ledger.inner = await openLedger(t, root, `ledger-${ledgers}.sqlite`);
    },
    async events() {
      const all: LedgerEvent[] = [];
      for (;;) {
        const page = await ledger.readAfter(all.at(-1)?.position ?? 0);
        all.push(...page);
        if (page.length < 500) return all;
      }
    },
  };
}

/** The facts that a first recording of every fixture source makes. */
async function expectedFacts(runs: string): Promise<number> {
  let count = 0;
  for (const source of await listSources(runs)) {
    const evidence = await readUsageEvidence(source);
    count += evidence.facts.length;
    for (const forms of evidence.asyncForms)
      count += (forms.completion ?? forms.file)?.facts.length ?? 0;
  }
  return count;
}

const of = (events: LedgerEvent[], type: LedgerEvent["type"]) =>
  events.filter((event) => event.type === type);

async function removeMarkers(runs: string): Promise<void> {
  for (const source of await listSources(runs))
    await fs.rm(join(source.dir, "usage-recorded.json"), { force: true });
}

type Row = {
  id?: string;
  timestamp?: string;
  message: { usage: Record<string, unknown> };
};

async function editRows(
  path: string,
  edit: (rows: Row[]) => void,
): Promise<void> {
  const rows = (await readRows(path)) as Row[];
  edit(rows);
  await writeRows(path, rows);
}

test("recorder: re-recording does not double count", async (t) => {
  const s = await setup(t);
  const expected = await expectedFacts(s.runs);
  assert.ok(expected >= 20, String(expected));
  await s.recorder().catchUp();
  assert.equal((await s.events()).length, expected);
  await removeMarkers(s.runs);
  await s.recorder().catchUp();
  const events = await s.events();
  assert.equal(events.length, expected);
  assert.deepEqual(of(events, "usage.faulted"), []);
});

test("recorder: a hook and a catch-up for one source add nothing twice", async (t) => {
  const s = await setup(t);
  const recorder = s.recorder();
  await recorder.sourceEnded(join(s.runs, ATTEMPT_A));
  const afterHook = (await s.events()).length;
  assert.ok(afterHook > 0);
  await recorder.catchUp();
  const events = await s.events();
  assert.equal(events.length, await expectedFacts(s.runs));
  assert.deepEqual(of(events, "usage.faulted"), []);
  assert.equal(
    events.filter((event) => event.runAttemptId === "20261201-100000-aaaa")
      .length,
    afterHook,
  );
});

test("recorder: facts keep their issue, Run attempt, and phase", async (t) => {
  const s = await setup(t);
  await s.recorder().catchUp();
  const facts = of(await s.events(), "usage.recorded");
  const attempt = (id: string) =>
    facts.filter((event) => event.runAttemptId === id);
  for (const id of ["20261201-100000-aaaa", "20261202-100000-bbbb"]) {
    assert.ok(attempt(id).length > 0);
    assert.ok(attempt(id).every((event) => event.issue === 7));
  }
  const phases = (id: string) =>
    new Set(
      attempt(id).map(
        (event) => event.type === "usage.recorded" && event.payload.phase,
      ),
    );
  assert.deepEqual(
    phases("20261202-100000-bbbb"),
    new Set(["planning", "implementation"]),
  );
  const bySource = (key: string) =>
    facts.filter(
      (event) =>
        event.type === "usage.recorded" && event.payload.source === key,
    );
  assert.deepEqual(
    bySource(TRIAGE).map((event) => [event.issue, event.runAttemptId]),
    [[7, undefined]],
  );
  assert.deepEqual(
    bySource(SELECTION).map((event) => [event.issue, event.runAttemptId]),
    [[undefined, undefined]],
  );
});

test("recorder: a fault is recorded once, cleared on repair, and comes back", async (t) => {
  const s = await setup(t);
  const path = join(s.runs, ATTEMPT_A, S1);
  let cost: unknown;
  await editRows(path, (rows) => {
    cost = rows[2]!.message.usage.cost;
    delete rows[2]!.message.usage.cost;
  });
  await s.recorder().catchUp();
  let events = await s.events();
  const faults = of(events, "usage.faulted");
  assert.equal(faults.length, 1);
  assert.match(
    faults[0]!.idempotencyKey,
    /^usage-fault:issue-7\/20261201-100000-aaaa:missing-cost:sessions\/1\/session.jsonl:3:[0-9a-f]{64}:1$/u,
  );
  assert.ok(
    s.logs.includes(
      `patchmill run: usage-data fault in ${ATTEMPT_A}: missing-cost ${S1}:3`,
    ),
  );
  assert.equal((await readMarker(join(s.runs, ATTEMPT_A)))?.status, "faulted");
  assert.equal(events.length, (await expectedFacts(s.runs)) + 1);

  await removeMarkers(s.runs);
  s.clock.now = new Date(s.clock.now.getTime() + HOUR);
  await s.recorder().catchUp();
  assert.equal((await s.events()).length, events.length);

  await editRows(path, (rows) => {
    rows[2]!.message.usage.cost = cost;
  });
  const recorder = s.recorder();
  await recorder.catchUp();
  events = await s.events();
  const cleared = of(events, "usage.fault-cleared");
  assert.deepEqual(
    cleared.map(
      (event) => event.type === "usage.fault-cleared" && event.payload.faultKey,
    ),
    [faults[0]!.idempotencyKey],
  );
  assert.equal((await readMarker(join(s.runs, ATTEMPT_A)))?.status, "recorded");

  await editRows(path, (rows) => {
    delete rows[2]!.message.usage.cost;
  });
  await recorder.catchUp();
  const again = of(await s.events(), "usage.faulted");
  assert.equal(again.length, 2);
  assert.equal(
    again[1]!.idempotencyKey,
    faults[0]!.idempotencyKey.replace(/:1$/u, ":2"),
  );
});

test("recorder: a changed row is a conflict, and new rows still count", async (t) => {
  const s = await setup(t);
  await s.recorder().catchUp();
  const before = (await s.events()).length;
  const path = join(s.runs, ATTEMPT_A, S1);
  await editRows(path, (rows) => {
    (rows[2]!.message.usage.output as number) += 1;
    rows.push({
      ...structuredClone(rows[3]!),
      id: "new00001",
      timestamp: "2026-09-06T10:30:00.000Z",
    });
  });
  await removeMarkers(s.runs);
  await s.recorder().catchUp();
  const events = await s.events();
  const faults = of(events, "usage.faulted");
  assert.deepEqual(
    faults.map(
      (event) =>
        event.type === "usage.faulted" && [
          event.payload.reason,
          event.payload.file,
          event.payload.line,
        ],
    ),
    [["conflict", S1, 3]],
  );
  assert.equal(events.length, before + 2);
  await s.recorder().catchUp();
  assert.equal((await s.events()).length, before + 2);
});

test("recorder: a skip prints once over two catch-ups", async (t) => {
  const s = await setup(t);
  const recorder = s.recorder();
  await recorder.catchUp();
  await recorder.catchUp();
  await s.recorder().catchUp();
  const line = `patchmill run: usage skipped for ${LOST_PROJECTION}/sessions/1: planning record missing`;
  assert.equal(s.logs.filter((entry) => entry === line).length, 1);
  const async = `patchmill run: usage skipped for ${ATTEMPT_A}/async/${R3}: subagent usage not found`;
  assert.equal(s.logs.filter((entry) => entry === async).length, 1);
});

test("recorder: a new ledger records every source and open fault again", async (t) => {
  const s = await setup(t);
  await editRows(join(s.runs, ATTEMPT_A, S1), (rows) => {
    delete rows[2]!.message.usage.cost;
  });
  await s.recorder().catchUp();
  const first = await s.events();
  await s.newLedger();
  await s.recorder().catchUp();
  const second = await s.events();
  assert.equal(second.length, first.length);
  assert.deepEqual(
    of(second, "usage.faulted").map((event) => event.idempotencyKey),
    of(first, "usage.faulted").map((event) => event.idempotencyKey),
  );
});

test("recorder: a failed append leaves the marker, and the next catch-up records", async (t) => {
  const s = await setup(t);
  s.ledger.fail = true;
  await s.recorder().catchUp();
  assert.equal(await readMarker(join(s.runs, ATTEMPT_A)), undefined);
  assert.ok(s.logs.some((line) => line.includes("disk full")));
  s.ledger.fail = false;
  await s.recorder().catchUp();
  assert.equal((await s.events()).length, await expectedFacts(s.runs));
});

test("recorder: an attempt with a held lock waits for the lock and the quiet hour", async (t) => {
  const s = await setup(t);
  await fs.rm(join(s.runs, ATTEMPT_A, "result.json"));
  s.clock.now = new Date();
  s.lock.held = true;
  const recorder = s.recorder();
  await recorder.catchUp();
  const attempt = (events: LedgerEvent[]) =>
    events.filter((event) => event.runAttemptId === "20261201-100000-aaaa");
  assert.deepEqual(attempt(await s.events()), []);
  s.lock.held = false;
  s.clock.now = new Date(Date.now() + 2 * HOUR);
  await recorder.catchUp();
  assert.ok(attempt(await s.events()).length > 0);
});

test("isUsageRecorded: needs a current, clean, stopped or old marker", async (t) => {
  const s = await setup(t);
  await s.recorder().catchUp();
  const id = s.ledger.ledgerId;
  const dir = (key: string) => join(s.runs, key);
  assert.equal(await isUsageRecorded(dir(ATTEMPT_B), id), true);
  assert.equal(await isUsageRecorded(dir(ATTEMPT_B), "other"), false);
  // Skipped entries block retention.
  assert.equal(await isUsageRecorded(dir(ATTEMPT_A), id), false);
  assert.equal(await isUsageRecorded(dir(LOST_PROJECTION), id), false);
  // Finished only by the quiet hour: 7 days.
  assert.equal(await isUsageRecorded(dir(SELECTION), id), false);
  assert.equal(
    await isUsageRecorded(
      dir(SELECTION),
      id,
      new Date(s.clock.now.getTime() + 8 * 24 * HOUR),
    ),
    true,
  );
  await fs.appendFile(join(dir(ATTEMPT_B), "result.json"), " ");
  assert.equal(await isUsageRecorded(dir(ATTEMPT_B), id), false);
});

/** A `bg_wait` result that returns a completion for `runId`. */
function completion(runId: string, timestamp: string) {
  return {
    type: "message",
    id: "c0ffee01",
    parentId: null,
    timestamp,
    message: {
      role: "toolResult",
      toolName: "bg_wait",
      content: [{ type: "text", text: "…" }],
      details: {
        mode: "management",
        results: [],
        completions: [
          {
            runId,
            agent: "reviewer",
            state: "complete",
            results: [
              {
                agent: "reviewer",
                model: "openai-codex/gpt-6.1-sol",
                usage: {
                  input: 10,
                  output: 20,
                  cacheRead: 0,
                  cacheWrite: 0,
                  cost: 0.5,
                },
              },
            ],
          },
        ],
      },
    },
  };
}

function notice(runId: string, sessionValue: string, timestamp: string) {
  return {
    type: "custom_message",
    customType: "subagent-notify",
    content: "…",
    display: false,
    details: {
      runs: [
        {
          agent: "reviewer",
          status: "completed",
          runId,
          sessionLabel: "Session file",
          sessionValue,
        },
      ],
    },
    id: `n-${runId.slice(0, 6)}`,
    parentId: null,
    timestamp,
  };
}

test("recorder: an async launch keeps the form that the ledger holds", async (t) => {
  const s = await setup(t);
  const path = join(s.runs, ATTEMPT_A, S2);
  // Resolve r3 first, so that only the new skip blocks retention.
  await editRows(path, (rows) => {
    rows.push(
      notice(
        R3,
        "../../../external/child-r4.jsonl",
        "2026-12-12T13:00:00.000Z",
      ) as never,
    );
  });
  await s.recorder().catchUp();
  const files = (events: LedgerEvent[], name: string) =>
    events.filter(
      (event) => event.type === "usage.recorded" && event.payload.file === name,
    );
  assert.equal(files(await s.events(), `async/${R2}/file`).length, 2);
  await editRows(path, (rows) => {
    rows.push(completion(R2, "2026-12-12T13:01:00.000Z") as never);
  });
  await removeMarkers(s.runs);
  await s.recorder().catchUp();
  assert.deepEqual(files(await s.events(), `async/${R2}/completion`), []);
  assert.equal(
    await isUsageRecorded(join(s.runs, ATTEMPT_A), s.ledger.ledgerId),
    true,
  );

  await fs.rename(
    join(s.root, "external", "child-r2.jsonl"),
    join(s.root, "child-r2.jsonl"),
  );
  // With the old marker in place, the skip prints once over two catch-ups.
  const recorder = s.recorder();
  await recorder.catchUp();
  await recorder.catchUp();
  const line = `patchmill run: usage skipped for ${ATTEMPT_A}/async/${R2}: recorded subagent usage missing`;
  assert.equal(s.logs.filter((entry) => entry === line).length, 1);
  await removeMarkers(s.runs);
  await s.recorder().catchUp();
  assert.deepEqual(files(await s.events(), `async/${R2}/completion`), []);
  assert.deepEqual((await readMarker(join(s.runs, ATTEMPT_A)))?.skipped, [
    `async/${R2} held-form-missing`,
  ]);
  assert.equal(
    await isUsageRecorded(join(s.runs, ATTEMPT_A), s.ledger.ledgerId),
    false,
  );
});

test("recorder: a notice that names a missing child file records it when the file appears", async (t) => {
  const s = await setup(t);
  const r5 = "55555555-0000-4000-8000-000000000005";
  const path = join(s.runs, ATTEMPT_A, S2);
  await editRows(path, (rows) => {
    const launch = structuredClone(
      rows.find((row) => row.id === "8a9d237e")!,
    ) as unknown as {
      id: string;
      timestamp: string;
      message: { details: { asyncId: string } };
    };
    launch.id = "5a5a5a5a";
    launch.timestamp = "2026-12-12T13:00:00.000Z";
    launch.message.details.asyncId = r5;
    rows.push(launch as never);
    rows.push(
      notice(
        r5,
        "../../../external/child-r5.jsonl",
        "2026-12-12T13:05:00.000Z",
      ) as never,
    );
  });
  const recorder = s.recorder();
  await recorder.catchUp();
  assert.ok(
    s.logs.includes(
      `patchmill run: usage skipped for ${ATTEMPT_A}/async/${r5}: subagent usage not found`,
    ),
  );
  await fs.copyFile(
    join(s.root, "external", "child-r4.jsonl"),
    join(s.root, "external", "child-r5.jsonl"),
  );
  await recorder.catchUp();
  const facts = of(await s.events(), "usage.recorded").filter(
    (event) =>
      event.type === "usage.recorded" &&
      event.payload.file === `async/${r5}/file`,
  );
  assert.equal(facts.length, 2);
});

test("recorder: an unstable read records nothing until a stable read", async (t) => {
  const s = await setup(t);
  const target = join(s.runs, ATTEMPT_A, S1);
  let calls = 0;
  await s
    .recorder({
      async stat(path) {
        const stat = await fs.stat(path);
        calls += path === target ? 1 : 0;
        return path === target
          ? { size: stat.size, mtimeMs: stat.mtimeMs + calls }
          : stat;
      },
    })
    .catchUp();
  const attempt = (events: LedgerEvent[]) =>
    events.filter((event) => event.runAttemptId === "20261201-100000-aaaa");
  assert.deepEqual(attempt(await s.events()), []);
  assert.equal(await readMarker(join(s.runs, ATTEMPT_A)), undefined);
  await s.recorder().catchUp();
  assert.ok(attempt(await s.events()).length > 0);
});

test("recorder: new files, notices, rows, and damage are read again", async (t) => {
  const s = await setup(t);
  const recorder = s.recorder();
  await recorder.catchUp();
  const count = async () => (await s.events()).length;
  let before = await count();
  // A new session file.
  const rows = await readRows(join(s.runs, ATTEMPT_A, S1));
  await writeRows(join(s.runs, ATTEMPT_A, "sessions", "2", "late.jsonl"), [
    rows[2],
  ]);
  await recorder.catchUp();
  assert.equal(await count(), before + 1);
  before = await count();
  // A notice for r3.
  await editRows(join(s.runs, ATTEMPT_A, S2), (all) => {
    all.push(
      notice(
        R3,
        "../../../external/child-r4.jsonl",
        "2026-12-12T13:00:00.000Z",
      ) as never,
    );
  });
  await recorder.catchUp();
  assert.equal(await count(), before + 2);
  before = await count();
  // A grown file, then a broken row.
  await editRows(join(s.runs, ATTEMPT_A, S1), (all) => {
    all.push({
      ...structuredClone(all[3]!),
      id: "grown001",
      timestamp: "2026-09-06T11:00:00.000Z",
    });
  });
  await recorder.catchUp();
  assert.equal(await count(), before + 1);
  await fs.appendFile(join(s.runs, ATTEMPT_A, S1), "{broken\n");
  await recorder.catchUp();
  const faults = of(await s.events(), "usage.faulted");
  assert.equal(faults.length, 1);
  assert.equal(
    faults[0]!.type === "usage.faulted" && faults[0]!.payload.reason,
    "unreadable",
  );
});

test("recorder: a hook whose append failed is recorded at the next catch-up", async (t) => {
  const s = await setup(t);
  const dir = join(s.runs, TRIAGE);
  await fs.writeFile(
    join(dir, "source.json"),
    JSON.stringify({ issue: 7, pid: process.pid, host: "fixture" }),
  );
  s.clock.now = new Date();
  s.ledger.fail = true;
  const recorder = s.recorder();
  await recorder.sourceEnded(dir);
  assert.equal(await readMarker(dir), undefined);
  s.ledger.fail = false;
  s.clock.now = new Date(Date.now() + 5 * 60 * 1000);
  await recorder.catchUp();
  assert.equal((await readMarker(dir))?.status, "recorded");
});

test("recorder: a new recorder finds an open fault after many events", async (t) => {
  const s = await setup(t);
  await s.ledger.append(
    Array.from({ length: 600 }, (_, i) => ({
      type: "runner.started" as const,
      idempotencyKey: `runner-${i}`,
      occurredAt: "2026-12-14T10:00:00.000Z",
      runner: { name: "host", instanceId: `i-${i}` },
      payload: { pid: 1, host: "host" },
    })),
  );
  await editRows(join(s.runs, ATTEMPT_A, S1), (rows) => {
    delete rows[2]!.message.usage.cost;
  });
  await s.recorder().catchUp();
  await removeMarkers(s.runs);
  await s.recorder().catchUp();
  assert.equal(of(await s.events(), "usage.faulted").length, 1);
});

test("recorder: a completion whose launch row is gone keeps the held file form", async (t) => {
  const s = await setup(t);
  await s.recorder().catchUp();
  const path = join(s.runs, ATTEMPT_A, S2);
  const before = (await s.events()).length;
  await editRows(path, (rows) => {
    rows.splice(
      rows.findIndex((row) => row.id === "3c84960f"),
      1,
    );
    rows.push(completion(R2, "2026-12-12T13:01:00.000Z") as never);
  });
  await removeMarkers(s.runs);
  await s.recorder().catchUp();
  const events = await s.events();
  assert.deepEqual(
    events.filter(
      (event) =>
        event.type === "usage.recorded" &&
        event.payload.file === `async/${R2}/completion`,
    ),
    [],
  );
  assert.equal(events.length, before);
});

test("recorder: the first Console log of an unresolved planning launch is read", async (t) => {
  const s = await setup(t);
  const console = join(s.runs, "issue-7", "console");
  const aside = join(s.root, "console-aside");
  await fs.rename(console, aside);
  const recorder = s.recorder();
  await recorder.catchUp();
  const r4 = async () =>
    of(await s.events(), "usage.recorded").filter(
      (event) =>
        event.type === "usage.recorded" &&
        event.payload.file === `async/${R4}/file`,
    );
  assert.deepEqual(await r4(), []);
  await fs.mkdir(console);
  await recorder.catchUp();
  assert.deepEqual(await r4(), []);
  for (const name of await fs.readdir(aside))
    await fs.copyFile(join(aside, name), join(console, name));
  await recorder.catchUp();
  assert.equal((await r4()).length, 2);
});

test("isUsageRecorded: a folder that cannot be listed is not recorded", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores permissions");
  const s = await setup(t);
  await s.recorder().catchUp();
  const folder = join(s.runs, ATTEMPT_B, "sessions", "2");
  assert.equal(
    await isUsageRecorded(join(s.runs, ATTEMPT_B), s.ledger.ledgerId),
    true,
  );
  await fs.writeFile(join(folder, "late.jsonl"), "");
  await fs.chmod(folder, 0o300);
  try {
    assert.equal(
      await isUsageRecorded(join(s.runs, ATTEMPT_B), s.ledger.ledgerId),
      false,
    );
  } finally {
    await fs.chmod(folder, 0o700);
  }
});

test("recorder: a source.json that appears during the read is read again", async (t) => {
  const s = await setup(t);
  const dir = join(s.runs, TRIAGE);
  const sourceFile = join(dir, "source.json");
  const content = await fs.readFile(sourceFile, "utf8");
  await fs.rm(sourceFile);
  let written = false;
  await s
    .recorder({
      async stat(path) {
        if (!written && path.startsWith(join(dir, "sessions"))) {
          written = true;
          await fs.writeFile(sourceFile, content);
        }
        return fs.stat(path);
      },
    })
    .catchUp();
  const triage = async () =>
    of(await s.events(), "usage.recorded").filter(
      (event) =>
        event.type === "usage.recorded" && event.payload.source === TRIAGE,
    );
  assert.ok(written);
  assert.deepEqual(await triage(), []);
  await s.recorder().catchUp();
  assert.deepEqual(
    (await triage()).map((event) => event.issue),
    [7],
  );
});

test("recorder: a Console notice appended during the read is not missed", async (t) => {
  const s = await setup(t);
  const console = join(s.runs, "issue-7", "console");
  const [name] = await fs.readdir(console);
  const log = join(console, name!);
  const rows = (await readRows(log)) as { customType?: string }[];
  const index = rows.findIndex(
    (row) =>
      row.customType === "subagent-notify" && JSON.stringify(row).includes(R4),
  );
  assert.ok(index >= 0);
  const [notice] = rows.splice(index, 1);
  await writeRows(log, rows);
  let appended = false;
  await s
    .recorder({
      async stat(path) {
        // The append lands after the Console read and before its first stat.
        if (!appended && path === log) {
          appended = true;
          await fs.appendFile(log, JSON.stringify(notice) + "\n");
        }
        return fs.stat(path);
      },
    })
    .catchUp();
  assert.ok(appended);
  await s.recorder().catchUp();
  const r4 = of(await s.events(), "usage.recorded").filter(
    (event) =>
      event.type === "usage.recorded" &&
      event.payload.file === `async/${R4}/file`,
  );
  assert.equal(r4.length, 2);
});

test("recorder: a runs folder that cannot be listed is reported", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores permissions");
  const s = await setup(t);
  const triage = join(s.runs, "triage");
  await fs.chmod(triage, 0o300);
  try {
    await s.recorder().catchUp();
  } finally {
    await fs.chmod(triage, 0o700);
  }
  assert.ok(
    s.logs.some(
      (line) =>
        line.startsWith("patchmill run: cannot list usage sources in ") &&
        line.includes(triage),
    ),
    s.logs.join("\n"),
  );
  // Readable siblings are still recorded.
  assert.ok((await readMarker(join(s.runs, ATTEMPT_B))) !== undefined);
});

test("recorder: an unreadable source.json is a fault, not usage without an issue", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores permissions");
  const s = await setup(t);
  const file = join(s.runs, TRIAGE, "source.json");
  await fs.chmod(file, 0o000);
  try {
    await s.recorder().catchUp();
  } finally {
    await fs.chmod(file, 0o600);
  }
  const triage = async () =>
    of(await s.events(), "usage.recorded").filter(
      (event) =>
        event.type === "usage.recorded" && event.payload.source === TRIAGE,
    );
  assert.deepEqual(await triage(), []);
  assert.ok(
    of(await s.events(), "usage.faulted").some(
      (event) =>
        event.type === "usage.faulted" &&
        event.payload.source === TRIAGE &&
        event.payload.file === "source.json",
    ),
  );
  // Access comes back with the same size and time: the next catch-up records.
  await s.recorder().catchUp();
  assert.deepEqual(
    (await triage()).map((event) => event.issue),
    [7],
  );
});

test("recorder: an unreadable Console log is a fault and is read again", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores permissions");
  const s = await setup(t);
  const console = join(s.runs, "issue-7", "console");
  const [name] = await fs.readdir(console);
  const log = join(console, name!);
  await fs.chmod(log, 0o000);
  try {
    await s.recorder().catchUp();
  } finally {
    await fs.chmod(log, 0o600);
  }
  const r4 = async () =>
    of(await s.events(), "usage.recorded").filter(
      (event) =>
        event.type === "usage.recorded" &&
        event.payload.file === `async/${R4}/file`,
    );
  assert.deepEqual(await r4(), []);
  assert.ok(
    of(await s.events(), "usage.faulted").some(
      (event) =>
        event.type === "usage.faulted" &&
        event.payload.file === `async/${R4}/file`,
    ),
  );
  await s.recorder().catchUp();
  assert.equal((await r4()).length, 2);
});

test("recorder: a later attempt that waits for an earlier attempt's run adds nothing", async (t) => {
  const s = await setup(t);
  await s.recorder().catchUp();
  const r2 = async () =>
    of(await s.events(), "usage.recorded").filter(
      (event) =>
        event.type === "usage.recorded" &&
        event.payload.file.startsWith(`async/${R2}/`),
    );
  const before = await r2();
  assert.ok(before.length > 0);
  const folder = join(s.runs, ATTEMPT_B, "sessions", "2");
  const [name] = await fs.readdir(folder);
  await editRows(join(folder, name!), (rows) => {
    rows.push(completion(R2, "2026-12-12T13:01:00.000Z") as never);
  });
  await s.recorder().catchUp();
  assert.deepEqual(await r2(), before);
});
