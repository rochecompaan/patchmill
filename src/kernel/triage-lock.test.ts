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
import {
  createHangingPi,
  createTriagePi,
  waitForLaunch,
} from "../../test-support/triage-fixture.ts";
import { parseConfig } from "../config/config.ts";
import { ControlPlaneError } from "../control-plane/client.ts";
import {
  holdTriageLock,
  type TriageLockClock,
} from "../control-plane/triage-lock-holder.ts";
import type { Issue } from "../host/types.ts";
import { ControlPlaneWorkflowState } from "./control-plane-workflow.ts";
import { runTriage } from "./triage.ts";

const conflict = () =>
  new ControlPlaneError("conflict", "Control plane: lost", "lock-conflict");

function issue(number: number): Issue {
  return {
    number,
    labels: [],
    title: `Issue ${number}`,
    body: "",
    author: "reporter",
    state: "open",
    url: `https://github.com/fixture/repo/issues/${number}`,
    createdAt: "2026-10-01",
    comments: [],
  };
}

const ready = `\`\`\`json\n${JSON.stringify({ label: "agent-ready", comment: "Clear.", blockedBy: [] })}\n\`\`\``;

async function setup(t: TestContext, hanging: boolean) {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-triage-lock-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateFile = join(root, "host.json");
  writeFakeHostState(stateFile, { issues: [issue(9), issue(10)] });
  const host = new FakeHost(stateFile);
  const client = new FakeClient([record(9), record(10)]);
  const config = parseConfig({
    host: { login: "owner" },
    workflow: { stateTracking: "control-plane" },
  });
  let ids = 0;
  const stderr: string[] = [];
  const deps = {
    host,
    workflow: new ControlPlaneWorkflowState({
      client,
      host,
      outages: { kind: "fail" },
      newWriteId: () => `write-${++ids}`,
    }),
    repoRoot: root,
    piCommand: hanging
      ? await createHangingPi(root)
      : await createTriagePi(root, [ready, ready]),
    now: () => new Date(2026, 9, 15, 12),
    output: { stdout: () => {}, stderr: (s: string) => stderr.push(s) },
  };
  const ticks: (() => void)[] = [];
  const clock: TriageLockClock = {
    setInterval: (fn) => ticks.push(fn),
    clearInterval: () => {},
  };
  const renewals: (Error | undefined)[] = [];
  const lockCalls: string[] = [];
  const held = await holdTriageLock({
    client: {
      takeTriageLock: async () => ({
        result: "held",
        since: "s",
        leaseEndsAt: "e",
      }),
      renewTriageLock: async () => {
        lockCalls.push("renew");
        const error = renewals.shift();
        if (error) throw error;
        return { leaseEndsAt: "e" };
      },
      releaseTriageLock: async () => {
        lockCalls.push("release");
        return { result: "released" };
      },
    },
    holder: "alice",
    requireDue: false,
    clock,
  });
  assert.equal(held.kind, "held");
  if (held.kind !== "held") throw new Error("not held");
  return {
    root,
    host,
    client,
    stderr,
    lock: held.lock,
    renewals,
    lockCalls,
    tick: () => ticks.forEach((fn) => fn()),
    run: () =>
      runTriage(config, deps, {
        signal: held.lock.signal,
        beforeWrite: held.lock.beforeWrite,
      }),
  };
}

test("a refused renewal stops the Pi session and makes no further write", async (t) => {
  const f = await setup(t, true);
  const running = f.run();
  await waitForLaunch(f.root);
  f.renewals.push(conflict());
  f.tick();
  assert.deepEqual(await running, []);
  assert.equal(f.lock.signal.aborted, true);
  assert.deepEqual(f.client.writes, []);
  assert.equal(
    f.host.state().calls.some((call) => call.startsWith("commentIssue")),
    false,
  );
  const launches = (await fs.readFile(join(f.root, "launches"), "utf8"))
    .trim()
    .split("\n");
  assert.equal(launches.length, 1, "no session starts after the loss");
  assert.equal(await f.lock.release(false), undefined);
  assert.deepEqual(f.lockCalls, ["renew"]);
});

test("a refused pre-write renewal stops triage before that write", async (t) => {
  const f = await setup(t, false);
  f.renewals.push(conflict());
  await assert.rejects(
    f.run(),
    (error: unknown) =>
      error instanceof ControlPlaneError && error.code === "lock-conflict",
  );
  assert.equal(f.lock.signal.aborted, true);
  assert.deepEqual(f.client.writes, []);
  assert.deepEqual(f.lockCalls, ["renew"]);
});

test("each write is preceded by a renewal", async (t) => {
  const f = await setup(t, false);
  assert.deepEqual(
    (await f.run()).map((outcome) => outcome.issue),
    [9, 10],
  );
  assert.deepEqual(f.lockCalls, ["renew", "renew"]);
  assert.equal(f.client.writes.length, 2);
});
