import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  FakeClient,
  record,
} from "../../test-support/fake-control-plane-client.ts";
import { FakeHost, writeFakeHostState } from "../../test-support/fake-host.ts";
import { DEFAULT_CONFIG } from "../config/config.ts";
import { ControlPlaneWorkflowState } from "../kernel/control-plane-workflow.ts";
import { LabelWorkflowState } from "../kernel/label-workflow.ts";
import { LocalWorkflowState } from "../kernel/local-workflow.ts";
import type { WorkflowState } from "../kernel/workflow-state.ts";
import { openCloneLocalLedger } from "../ledger/clone-local.ts";
import type { EventLedger } from "../ledger/types.ts";
import { StateStore } from "../state/store.ts";
import {
  archiveRunState,
  readRunState,
  runStarted,
  sendEvents,
  sendStatus,
  statusOf,
  stepChanged,
  writeRunState,
  type HistoryEntry,
  type WorkflowRunState,
} from "./state.ts";

const AT = "2026-12-29T10:00:00.000Z";
const RUNNER = { name: "runner-a", instanceId: "a-1" };

async function tempDir(t: TestContext): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), "patchmill-state-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function state(over: Partial<WorkflowRunState> = {}): WorkflowRunState {
  return {
    version: 1,
    runId: "run-1",
    issue: 1,
    workflow: "flow",
    commit: "c0ffee",
    digest: "d1",
    step: "one",
    visit: 1,
    entries: { one: 1 },
    values: { BRANCH: "b" },
    status: { kind: "active" },
    history: [],
    nextEvent: 1,
    startedAt: AT,
    unsentEvents: [],
    statusSent: false,
    ...over,
  };
}

const entry: HistoryEntry = {
  step: "one",
  visit: 1,
  exit: "done",
  target: { goto: "two" },
  by: "script",
  at: AT,
  note: "A note",
  guard: "none",
  request: "r1",
};

async function openLedger(t: TestContext, dir: string) {
  const ledger = await openCloneLocalLedger({
    path: join(dir, "ledger.sqlite"),
    now: () => new Date(AT),
  });
  t.after(() => ledger.close());
  return ledger;
}

const keys = async (ledger: EventLedger) =>
  (await ledger.readAfter(0)).map((event) => event.idempotencyKey);

test("a state round-trips, and a missing file gives undefined", async (t) => {
  const dir = await tempDir(t);
  assert.equal(await readRunState(dir), undefined);
  const full = stepChanged(
    runStarted(state({ history: [entry] }), RUNNER),
    entry,
    RUNNER,
  );
  assert.equal(full.unsentEvents.length, 2);
  await writeRunState(dir, full);
  assert.deepEqual(await readRunState(dir), full);
  const { issue: _issue, ...withoutIssue } = full;
  await writeRunState(dir, withoutIssue);
  assert.deepEqual(await readRunState(dir), withoutIssue);
});

test("a damaged state rejects with its path", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "state.json");
  const event = stepChanged(state(), entry, RUNNER).unsentEvents[0]!;
  const { goto: _goto, ...payload } = event.payload as { goto?: string };
  const withoutTarget = { ...event, payload };
  const bad: unknown[] = [
    "{",
    "[]",
    { ...state(), version: 2 },
    { ...state(), visit: "1" },
    { ...state(), values: { A: 1 } },
    { ...state(), status: { kind: "stopped" } },
    { ...state(), history: [{ ...entry, by: "nobody" }] },
    { ...state(), history: [{ ...entry, target: {} }] },
    { ...state(), step: undefined },
    { ...state(), unsentEvents: [{}] },
    { ...state(), unsentEvents: [withoutTarget] },
  ];
  for (const value of bad) {
    await fs.writeFile(
      path,
      typeof value === "string" ? value : JSON.stringify(value),
    );
    await assert.rejects(readRunState(dir), (error: Error) =>
      error.message.includes(path),
    );
  }
});

test("a failed write leaves the old file whole", async (t) => {
  const dir = await tempDir(t);
  await writeRunState(dir, state());
  const probe = await fs.open(join(dir, "probe"), "w");
  const prototype = Object.getPrototypeOf(probe) as fs.FileHandle;
  await probe.close();
  await fs.rm(join(dir, "probe"));
  const full = t.mock.method(prototype, "writeFile", async () => {
    throw new Error("ENOSPC: no space left on device");
  });
  await assert.rejects(writeRunState(dir, state({ step: "two" })), /ENOSPC/);
  full.mock.restore();
  assert.deepEqual(await readRunState(dir), state());
  assert.deepEqual(await fs.readdir(dir), ["state.json"]);
});

test("sendEvents appends once, also after a crash before the state write", async (t) => {
  const dir = await tempDir(t);
  const ledger = await openLedger(t, dir);
  const unsent = stepChanged(runStarted(state(), RUNNER), entry, RUNNER);
  await writeRunState(dir, unsent);
  assert.deepEqual(await sendEvents(dir, ledger), []);
  assert.deepEqual((await readRunState(dir))!.unsentEvents, []);
  // The crash: the ledger has the events, the state does not know it.
  await writeRunState(dir, unsent);
  assert.deepEqual(await sendEvents(dir, ledger), []);
  assert.deepEqual(await keys(ledger), [
    "workflow:run-1:1",
    "workflow:run-1:2",
  ]);
  const events = await ledger.readAfter(0);
  assert.deepEqual(events[1]!.payload, {
    runId: "run-1",
    step: "one",
    visit: 1,
    exit: "done",
    goto: "two",
    by: "script",
    note: "A note",
    guard: "none",
  });
  assert.equal(events[1]!.issue, 1);
});

test("an event cuts its note to 2,000 characters", async (t) => {
  const dir = await tempDir(t);
  const ledger = await openLedger(t, dir);
  const note = `${"n".repeat(1999)}😀 and more`;
  await writeRunState(dir, stepChanged(state(), { ...entry, note }, RUNNER));
  assert.deepEqual(await sendEvents(dir, ledger), []);
  const [event] = await ledger.readAfter(0);
  assert.ok(event!.type === "workflow-step.changed");
  assert.equal(event!.payload.note, "n".repeat(1999));
});

test("events of archived runs go first, in order", async (t) => {
  const dir = await tempDir(t);
  for (const n of [1, 2, 3]) {
    await writeRunState(
      dir,
      runStarted(
        state({
          // The IDs sort the other way, so the start time gives the order.
          runId: `run-${9 - n}`,
          startedAt: `2026-12-0${n}T10:00:00.000Z`,
          status: { kind: "ended", status: "done" },
        }),
        RUNNER,
      ),
    );
    await archiveRunState(dir);
  }
  await writeRunState(dir, runStarted(state({ runId: "run-0" }), RUNNER));
  const ledger = await openLedger(t, dir);
  const failing = {
    append: () => Promise.reject(new Error("disk full")),
  } as unknown as EventLedger;
  const warnings = await sendEvents(dir, failing);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /disk full/);
  // Events of an unreadable run hold back the later ones.
  const oldest = join(dir, "run-8", "state.json");
  const text = await fs.readFile(oldest, "utf8");
  await fs.writeFile(oldest, "{");
  assert.match((await sendEvents(dir, ledger))[0]!, /run-8/);
  assert.deepEqual(await keys(ledger), []);
  await fs.writeFile(oldest, text);
  assert.deepEqual(await sendEvents(dir, ledger), []);
  const all = ["run-8", "run-7", "run-6", "run-0"].map(
    (id) => `workflow:${id}:1`,
  );
  assert.deepEqual(await keys(ledger), all);
  assert.deepEqual(await sendEvents(dir, ledger), []);
  assert.deepEqual(await keys(ledger), all);
});

function modes(dir: string) {
  const stateFile = join(dir, "host.json");
  writeFakeHostState(stateFile, {
    issues: [
      {
        number: 1,
        title: "T",
        body: "",
        labels: [],
        state: "open",
        url: "https://example.invalid/1",
        author: "a",
        createdAt: AT,
        comments: [],
      },
    ],
  });
  const host = new FakeHost(stateFile);
  const store = new StateStore(join(dir, "store"));
  const local = new LocalWorkflowState({
    host,
    store,
    now: () => new Date(AT),
    warn: () => {},
  });
  return {
    host,
    store,
    local,
    labels: new LabelWorkflowState(host, DEFAULT_CONFIG.labels),
  };
}

test("a crash after setStatus writes no second status", async (t) => {
  const dir = await tempDir(t);
  const { host, store, local, labels } = modes(dir);
  const crashed = state({ status: { kind: "stopped", reason: "Broken" } });
  await writeRunState(dir, crashed);
  assert.deepEqual(await sendStatus(dir, labels), []);
  assert.equal((await readRunState(dir))!.statusSent, true);
  await writeRunState(dir, crashed);
  await sendStatus(dir, labels);
  const calls = (name: string) =>
    host.state().calls.filter((call) => call.startsWith(name)).length;
  assert.equal(calls("setLabels"), 1);
  assert.equal(calls("commentIssue"), 1);

  await writeRunState(dir, crashed);
  await sendStatus(dir, local);
  await writeRunState(dir, crashed);
  await sendStatus(dir, local);
  const changes = await store.readStatus(1);
  assert.deepEqual(
    changes.map(({ status, runId, summary }) => ({ status, runId, summary })),
    [{ status: "needsInfo", runId: "run-1", summary: "Broken" }],
  );
});

test("after a failure only the latest status is written", async (t) => {
  const dir = await tempDir(t);
  const { store, local } = modes(dir);
  const down = {
    issue: () => Promise.reject(new Error("offline")),
  } as unknown as WorkflowState;
  await writeRunState(dir, state());
  const warnings = await sendStatus(dir, down);
  assert.match(warnings[0]!, /offline/);
  assert.equal((await readRunState(dir))!.statusSent, false);
  await writeRunState(dir, state({ status: { kind: "stopped", reason: "x" } }));
  await writeRunState(
    dir,
    state({
      status: { kind: "ended", status: "done" },
      history: [{ ...entry, target: { end: "done" } }],
    }),
  );
  await sendStatus(dir, local);
  assert.deepEqual(
    (await store.readStatus(1)).map((change) => change.status),
    ["done"],
  );
});

test("a runner that lost its Assignment changes no status", async (t) => {
  const dir = await tempDir(t);
  const client = new FakeClient([record(1, { status: "ready" })]);
  client.assign(1, "runner-b");
  const workflow = new ControlPlaneWorkflowState({
    client,
    host: { commentIssue: async () => "https://q/1" },
    outages: { kind: "fail" },
    runner: "runner-a",
  });
  await writeRunState(dir, state());
  const warnings = await sendStatus(dir, workflow);
  assert.equal(warnings.length, 1);
  assert.equal((await client.issue(1)).status, "ready");
  assert.equal((await readRunState(dir))!.statusSent, false);
});

test("a run without an issue sends no status", async (t) => {
  const dir = await tempDir(t);
  const { issue: _issue, ...withoutIssue } = state();
  await writeRunState(dir, withoutIssue);
  assert.deepEqual(await sendStatus(dir, {} as WorkflowState), []);
});

test("the issue shows the last note of the maintainer, but no summary of an agent", () => {
  const ended = (by: HistoryEntry["by"]) =>
    statusOf(
      state({
        status: { kind: "ended", status: "needsInfo" },
        history: [
          {
            step: "fix",
            visit: 1,
            exit: "unclear",
            target: { end: "needsInfo" },
            by,
            at: AT,
            note: "token-123",
            guard: "none",
          },
        ],
      }),
    ).summary;
  assert.equal(ended("maintainer"), "token-123");
  assert.equal(
    ended("agent"),
    'Step "fix" ended the run with the exit "unclear". The run state on the runner has the summary of the agent.',
  );
});
