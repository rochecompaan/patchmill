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
import { createTriagePi } from "../../test-support/triage-fixture.ts";
import { parseConfig, type PatchmillConfig } from "../config/config.ts";
import type { Issue } from "../host/types.ts";
import { STATE_DIR, StateStore } from "../state/store.ts";
import { ControlPlaneWorkflowState } from "./control-plane-workflow.ts";
import { LabelWorkflowState } from "./label-workflow.ts";
import { LocalWorkflowState } from "./local-workflow.ts";
import {
  runTriage,
  selectTriageCandidates,
  type TriageOptions,
  type TriageProgressEvent,
} from "./triage.ts";
import type { WorkflowState } from "./workflow-state.ts";

type Mode = PatchmillConfig["workflow"]["stateTracking"];

function issue(number: number): Issue {
  return {
    number,
    labels: [],
    title: `Issue ${number}`,
    body: "Details",
    author: "reporter",
    state: "open",
    url: `https://github.com/fixture/repo/issues/${number}`,
    createdAt: "2026-10-01",
    comments: [],
  };
}

const block = (blockedBy: number[] = [], comment = "Looks clear.") =>
  `\`\`\`json\n${JSON.stringify({ label: "agent-ready", comment, blockedBy })}\n\`\`\``;

const open = (number: number, repository = "fixture/repo") => ({
  repository,
  number,
  state: "open" as const,
});

async function setup(
  t: TestContext,
  mode: Mode,
  outputs: string[],
  numbers = [2, 9, 10],
) {
  const root = await fs.mkdtemp(join(tmpdir(), "patchmill-triage-loop-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateFile = join(root, "host.json");
  writeFakeHostState(stateFile, {
    issues: numbers.map(issue),
    dependencies: { 2: [open(9)] },
  });
  const host = new FakeHost(stateFile);
  const config = parseConfig({
    host: { login: "owner" },
    workflow: { stateTracking: mode },
  });
  const stderr: string[] = [];
  const client = new FakeClient(numbers.map((n) => record(n)));
  let ids = 0;
  const workflow: WorkflowState =
    mode === "labels"
      ? new LabelWorkflowState(host, config.labels)
      : mode === "local"
        ? new LocalWorkflowState({
            host,
            store: new StateStore(join(root, STATE_DIR)),
            now: () => new Date(2026, 9, 15, 12),
            warn: (message) => stderr.push(message),
          })
        : new ControlPlaneWorkflowState({
            client,
            host,
            outages: { kind: "fail" },
            newWriteId: () => `write-${++ids}`,
          });
  const deps = {
    host,
    workflow,
    repoRoot: root,
    piCommand: await createTriagePi(root, outputs),
    now: () => new Date(2026, 9, 15, 12),
    output: {
      stdout: () => {},
      stderr: (s: string) => stderr.push(s),
    },
  };
  return {
    root,
    host,
    client,
    workflow,
    deps,
    stderr,
    run: (options: TriageOptions = {}) => runTriage(config, deps, options),
  };
}

function writesFor(f: Awaited<ReturnType<typeof setup>>, n: number) {
  return [
    ...f.host
      .state()
      .calls.filter((call) =>
        new RegExp(
          `^(addIssueDependency|setLabels|commentIssue):${n}(:|$)`,
        ).test(call),
      ),
    ...f.client.writes.filter((write) => write.n === n).map(() => "setStatus"),
  ];
}

for (const mode of ["labels", "local", "control-plane"] as const) {
  test(`${mode}: a blocker that closes a loop skips the issue before any write`, async (t) => {
    const f = await setup(t, mode, [block(), block([2]), block()]);
    const outcomes = await f.run();
    assert.deepEqual(
      outcomes.map((outcome) => outcome.issue),
      [2, 10],
    );
    assert.deepEqual(writesFor(f, 9), []);
    assert.equal(
      f.host
        .state()
        .calls.some((call) => call.startsWith("addIssueDependency")),
      false,
    );
    assert.equal((await f.workflow.issue(9)).status, "untriaged");
    assert.match(
      f.stderr.join("\n"),
      /Warning: Issue #9: blocker #2 would close a dependency loop; skipping\./,
    );
  });
}

test("a path through a closed issue or another repository is not a loop", async (t) => {
  const f = await setup(t, "labels", [block([2]), block()], [2, 3, 9]);
  const state = f.host.state();
  state.issues.find((i) => i.number === 3)!.state = "closed";
  state.issues.find((i) => i.number === 2)!.labels = ["agent-unsuitable"];
  state.dependencies = {
    2: [open(3), open(9, "other/project")],
    3: [open(9)],
  };
  writeFakeHostState(join(f.root, "host.json"), state);
  assert.deepEqual(await f.run(), [
    { issue: 9, status: "ready", applied: true },
  ]);
  assert.ok(f.host.state().calls.includes("addIssueDependency:9:2"));
});

test("a failed loop read skips the issue with the error", async (t) => {
  const f = await setup(t, "labels", [block([2]), block()]);
  const state = f.host.state();
  state.issues.find((i) => i.number === 2)!.labels = ["agent-unsuitable"];
  writeFakeHostState(join(f.root, "host.json"), state);
  const list = f.host.listIssueDependencies.bind(f.host);
  f.host.listIssueDependencies = async (n) => {
    if (n === 2) throw new Error("read denied");
    return list(n);
  };
  const outcomes = await f.run();
  assert.deepEqual(
    outcomes.map((outcome) => outcome.issue),
    [10],
  );
  assert.deepEqual(writesFor(f, 9), []);
  assert.match(
    f.stderr.join("\n"),
    /Issue #9: cannot check blockers for a dependency loop: read denied; skipping\./,
  );
});

test("a dry run warns about a loop and writes nothing", async (t) => {
  const f = await setup(t, "labels", [block(), block([2]), block()]);
  const progress: TriageProgressEvent[] = [];
  await f.run({ dryRun: true, onProgress: (event) => progress.push(event) });
  assert.match(f.stderr.join("\n"), /blocker #2 would close a dependency loop/);
  assert.deepEqual(
    progress.flatMap((event) =>
      event.type === "triaged" ? [event.commentKind] : [],
    ),
    ["preview", "preview"],
  );
  assert.equal(
    f.host
      .state()
      .calls.some((call) =>
        /setLabels|commentIssue|addIssueDependency/.test(call),
      ),
    false,
  );
});

test("a stale control-plane status write is reported and skipped", async (t) => {
  const f = await setup(t, "control-plane", [block(), block()], [9, 10]);
  let first = true;
  const outcomes = await f.run({
    beforeWrite: async () => {
      if (!first) return;
      first = false;
      // Another writer changes #9 after triage read it.
      f.client.issuesById.set(9, record(9, { revision: "7" }));
    },
  });
  assert.deepEqual(
    outcomes.map((outcome) => outcome.issue),
    [10],
  );
  assert.match(
    f.stderr.join("\n"),
    /Issue #9: .*issue #9 changed since Patchmill read it\./,
  );
  assert.equal(f.client.history.get(9), undefined);
  assert.equal(f.client.history.get(10)?.at(-1)?.status, "ready");
});

test("a failed session leaves the control-plane issue a candidate", async (t) => {
  const f = await setup(t, "control-plane", [], [9]);
  const script = join(f.root, "fail.mjs");
  await fs.writeFile(
    script,
    `console.log(${JSON.stringify(block())});process.exitCode=1;`,
  );
  f.deps.piCommand.argsPrefix = [script];
  assert.deepEqual(await f.run(), []);
  assert.deepEqual(f.client.writes, []);
  const issue = await f.workflow.issue(9);
  assert.equal(issue.status, "untriaged");
  assert.deepEqual(
    selectTriageCandidates([issue], ["owner"]).map((i) => i.number),
    [9],
  );
});

test("control-plane triage records its summary and posts only questions", async (t) => {
  const question = `\`\`\`json\n${JSON.stringify({ label: "needs-info", comment: "Which page?", blockedBy: [] })}\n\`\`\``;
  const f = await setup(t, "control-plane", [block(), question], [9, 10]);
  const progress: TriageProgressEvent[] = [];
  await f.run({ onProgress: (event) => progress.push(event) });
  assert.deepEqual(
    progress.flatMap((event) =>
      event.type === "triaged" ? [event.commentKind] : [],
    ),
    ["recorded", "asked"],
  );
  assert.deepEqual(
    f.host.state().calls.filter((call) => call.startsWith("commentIssue")),
    ["commentIssue:10"],
  );
});
