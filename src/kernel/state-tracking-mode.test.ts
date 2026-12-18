import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FakeHost, writeFakeHostState } from "../../test-support/fake-host.ts";
import { parseConfig, type PatchmillConfig } from "../config/config.ts";
import { ControlPlaneWorkflowState } from "./control-plane-workflow.ts";
import { LabelWorkflowState } from "./label-workflow.ts";
import { LocalWorkflowState } from "./local-workflow.ts";
import {
  stateTrackingMode,
  type WorkflowStateInput,
} from "./state-tracking-mode.ts";
import { WORKFLOW_STATUS_TITLES } from "./workflow-state.ts";
import { localWorkSource } from "./runner/local-work-source.ts";
import { runCommand } from "../process/command.ts";
import { EVENT_LEDGER_FILE, patchmillCloneDir } from "./runner/clone-dir.ts";

async function input(
  t: TestContext,
  config: PatchmillConfig,
): Promise<WorkflowStateInput> {
  const repoRoot = await fs.mkdtemp(join(tmpdir(), "patchmill-mode-"));
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  const stateFile = join(repoRoot, "host.json");
  writeFakeHostState(stateFile, { issues: [] });
  return {
    config,
    host: new FakeHost(stateFile),
    repoRoot,
    now: () => new Date(2026, 10, 21),
    warn: () => {},
  };
}

test("labels mode answers from configured labels", async (t) => {
  const config = parseConfig({ labels: { ready: "queue" } });
  const mode = stateTrackingMode(config);
  assert.equal(mode.name, "labels");
  assert.ok(
    mode.createWorkflowState(await input(t, config)) instanceof
      LabelWorkflowState,
  );
  assert.deepEqual(mode.statusTitles(config), config.labels);
  assert.equal(mode.statusTitles(config).ready, "queue");
  assert.deepEqual(mode.labelsSetup, { allowed: true });
  assert.equal(mode.doctorWorkflowCheck, "labels");
  assert.deepEqual(mode.ignoredStatePaths, []);
});

test("local state mode answers from local state", async (t) => {
  const config = parseConfig({ workflow: { stateTracking: "local" } });
  const mode = stateTrackingMode(config);
  assert.equal(mode.name, "local");
  const workflowInput = await input(t, config);
  assert.ok(
    mode.createWorkflowState(workflowInput) instanceof LocalWorkflowState,
  );
  await assert.rejects(
    fs.readdir(join(workflowInput.repoRoot, ".patchmill/state")),
    { code: "ENOENT" },
  );
  assert.deepEqual(mode.statusTitles(config), WORKFLOW_STATUS_TITLES);
  assert.deepEqual(mode.labelsSetup, {
    allowed: false,
    reason: "Local state mode does not use labels.",
  });
  assert.equal(mode.doctorWorkflowCheck, "state");
  assert.deepEqual(mode.ignoredStatePaths, [".patchmill/state/"]);
});

test("labels and local modes allow run with the local work source", () => {
  for (const stateTracking of ["labels", "local"] as const) {
    const mode = stateTrackingMode(
      parseConfig({ workflow: { stateTracking } }),
    );
    assert.equal(mode.run.allowed, true);
    if (!mode.run.allowed) return;
    assert.equal(mode.run.createWorkSource, localWorkSource);
    assert.equal(mode.run.needsRunnerName, false);
  }
});

test("label and local triage gates grant at first call; control-plane never grants", async () => {
  for (const stateTracking of ["labels", "local", "control-plane"] as const) {
    const mode = stateTrackingMode(
      parseConfig({ workflow: { stateTracking } }),
    );
    assert.ok(mode.run.allowed);
    if (!mode.run.allowed) return;
    const gate = mode.run.createTriageGate({
      intervalMs: 60_000,
      now: () => new Date(2026, 11, 12),
    });
    const grant = await gate.tryGrant();
    assert.equal(grant !== undefined, stateTracking !== "control-plane");
    await grant?.release();
  }
});

test("labels and local modes allow every command and serve the file board", () => {
  for (const stateTracking of ["labels", "local"] as const) {
    const mode = stateTrackingMode(
      parseConfig({ workflow: { stateTracking } }),
    );
    for (const gate of [
      mode.release,
      mode.runOnce,
      mode.interactiveRunOnce,
      mode.triage,
    ])
      assert.deepEqual(gate, { allowed: true });
    assert.equal(mode.serve, "file");
  }
  assert.deepEqual(stateTrackingMode(parseConfig({})).status, {
    kind: "refused",
    reason:
      'patchmill status requires workflow.stateTracking "local" or "control-plane".',
  });
  assert.deepEqual(
    stateTrackingMode(parseConfig({ workflow: { stateTracking: "local" } }))
      .status,
    { kind: "local" },
  );
});

test("control-plane mode answers and refuses later-slice commands", () => {
  const config = parseConfig({ workflow: { stateTracking: "control-plane" } });
  const mode = stateTrackingMode(config);
  assert.equal(mode.name, "control-plane");
  assert.deepEqual(mode.statusTitles(config), WORKFLOW_STATUS_TITLES);
  assert.equal(mode.doctorWorkflowCheck, "control-plane");
  assert.deepEqual(mode.ignoredStatePaths, []);
  assert.deepEqual(mode.status, { kind: "control-plane" });
  assert.equal(mode.serve, "control-plane");
  assert.deepEqual(mode.labelsSetup, {
    allowed: false,
    reason: "Control-plane mode does not use labels.",
  });
  assert.equal(mode.run.allowed, true);
  assert.equal(mode.run.allowed && mode.run.needsRunnerName, true);
  assert.deepEqual(mode.release, {
    allowed: false,
    reason:
      "patchmill release does not work in control-plane mode. Use patchmill control-plane abandon.",
  });
  assert.deepEqual(mode.runOnce, {
    allowed: false,
    reason:
      "patchmill run-once without --interactive does not work in control-plane mode. Use patchmill run.",
  });
  assert.deepEqual(mode.interactiveRunOnce, {
    allowed: false,
    reason:
      "patchmill run-once --interactive does not support control-plane mode yet (#362).",
  });
  assert.deepEqual(mode.triage, { allowed: true });
  assert.equal(mode.triagePostsComments, false);
  assert.deepEqual(mode.controlPlaneCommands, { allowed: true });
});

test("labels and local modes have no triage lock and refuse control-plane commands", async (t) => {
  for (const [stateTracking, posts] of [
    ["labels", true],
    ["local", false],
  ] as const) {
    const config = parseConfig({ workflow: { stateTracking } });
    const mode = stateTrackingMode(config);
    assert.equal(mode.triageLockClient(await input(t, config)), undefined);
    assert.equal(mode.triagePostsComments, posts);
    assert.deepEqual(mode.controlPlaneCommands, {
      allowed: false,
      reason:
        'patchmill control-plane requires workflow.stateTracking "control-plane".',
    });
  }
});

test("control-plane triageLockClient is a lazy client that runs nothing", async (t) => {
  const config = parseConfig({ workflow: { stateTracking: "control-plane" } });
  let runs = 0;
  const client = stateTrackingMode(config).triageLockClient({
    ...(await input(t, config)),
    runner: async () => {
      runs++;
      return { code: 0, stdout: "", stderr: "" };
    },
    env: { PATCHMILL_CONTROL_PLANE_URL: "http://127.0.0.1:4281" },
  });
  assert.ok(client);
  assert.equal(client.url, "http://127.0.0.1:4281");
  assert.equal(typeof client.forceReleaseTriageLock, "function");
  assert.equal(runs, 0);
});

test("control-plane createWorkflowState builds the backend without running anything", async (t) => {
  const config = parseConfig({ workflow: { stateTracking: "control-plane" } });
  let runs = 0;
  const workflowInput = {
    ...(await input(t, config)),
    runner: async () => {
      runs++;
      return { code: 0, stdout: "", stderr: "" };
    },
    env: {},
  };
  const state = stateTrackingMode(config).createWorkflowState(workflowInput);
  assert.ok(state instanceof ControlPlaneWorkflowState);
  assert.equal(runs, 0);
  await assert.rejects(
    fs.readdir(join(workflowInput.repoRoot, ".patchmill/state")),
    { code: "ENOENT" },
  );
});

test("control-plane mode has no Event ledger and runs nothing", async () => {
  const config = parseConfig({ workflow: { stateTracking: "control-plane" } });
  let runs = 0;
  assert.equal(
    await stateTrackingMode(config).openEventLedger({
      repoRoot: "/nonexistent",
      runner: async () => {
        runs++;
        return { code: 0, stdout: "", stderr: "" };
      },
      now: () => new Date(2026, 11, 12),
    }),
    undefined,
  );
  assert.equal(runs, 0);
});

test("local mode opens the clone-local ledger in the clone dir", async (t) => {
  const repoRoot = await fs.mkdtemp(join(tmpdir(), "patchmill-mode-ledger-"));
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  const init = await runCommand("git", ["init", "-q", "-b", "main"], {
    cwd: repoRoot,
  });
  assert.equal(init.code, 0, init.stderr);
  const created: string[] = [];
  const ledger = await stateTrackingMode(
    parseConfig({ workflow: { stateTracking: "local" } }),
  ).openEventLedger({
    repoRoot,
    runner: runCommand,
    now: () => new Date(2026, 11, 12),
    onCreate: ({ path }) => created.push(path),
  });
  await ledger.close();
  const path = join(
    await patchmillCloneDir(repoRoot, runCommand),
    EVENT_LEDGER_FILE,
  );
  assert.deepEqual(created, [path]);
  await fs.access(path);
});
