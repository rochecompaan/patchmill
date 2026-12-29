import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { DEFAULT_CONFIG } from "../src/config/config.ts";
import { ControlPlaneWorkflowState } from "../src/kernel/control-plane-workflow.ts";
import { LabelWorkflowState } from "../src/kernel/label-workflow.ts";
import { LocalWorkflowState } from "../src/kernel/local-workflow.ts";
import type { WorkflowState } from "../src/kernel/workflow-state.ts";
import { openCloneLocalLedger } from "../src/ledger/clone-local.ts";
import type { EventLedger } from "../src/ledger/types.ts";
import { runCommand } from "../src/process/command.ts";
import { stateDir, StateStore } from "../src/state/store.ts";
import {
  createWorkflowEngine,
  type WorkflowEngineInput,
} from "../src/workflow/engine.ts";
import type {
  AskAnswer,
  AskVisit,
  Participant,
  PromptEnd,
  PromptVisit,
  WaitVisit,
} from "../src/workflow/participant.ts";
import { readRunState, type WorkflowRunState } from "../src/workflow/state.ts";
import { FakeClient, record } from "./fake-control-plane-client.ts";
import { FakeHost, writeFakeHostState } from "./fake-host.ts";
import { createGitFixture } from "./git-fixture.ts";

export const FLOW = `name: flow
description: Check a change, ask for approval, and finish.

steps:
  - id: prepare
    run: $PATCHMILL_WORKFLOW/prepare
    sets: [TICKET]

  - id: check
    wait: test -e $PATCHMILL_RUN_DIR/ready
    exit_codes:
      0: { name: ready, goto: approve }
      1: { name: not-yet, keep_waiting: true }

  - id: approve
    ask: Is the change good?
    maintainer_chooses:
      approved:
        label: "Yes, finish"
        guard: $PATCHMILL_WORKFLOW/approved
        goto: finish
      rejected: { label: "No, stop here", end: unsuitable }

  - id: finish
    run: echo "$PATCHMILL_TICKET" >>$PATCHMILL_RUN_DIR/finished
`;

/** No shebang: the sandbox of the Nix build has no /usr/bin/env. */
export const FLOW_FILES = {
  prepare: "echo TICKET=T-1\n",
  approved:
    'test -e "$PATCHMILL_RUN_DIR/approved" || { echo "No approval file" >&2; exit 1; }\n',
};

export type Mode = "labels" | "local" | "control-plane";

/** Answers in order. Without an answer, it leaves the run. */
export function scriptedParticipant(script: {
  ask?: ((step: AskVisit, signal: AbortSignal) => Promise<AskAnswer>)[];
  prompt?: ((step: PromptVisit, signal: AbortSignal) => Promise<PromptEnd>)[];
  wait?: ((
    step: WaitVisit,
    signal: AbortSignal,
  ) => Promise<"check" | "leave">)[];
}) {
  const asked: AskVisit[] = [];
  const prompted: PromptVisit[] = [];
  const waited: WaitVisit[] = [];
  const participant: Participant = {
    async ask(step, signal) {
      asked.push(step);
      const answer = script.ask?.shift();
      return answer ? answer(step, signal) : { kind: "left" };
    },
    async runPrompt(step, signal) {
      prompted.push(step);
      const answer = script.prompt?.shift();
      return answer ? answer(step, signal) : { kind: "left" };
    },
    async checkAgain(step, signal) {
      waited.push(step);
      const answer = script.wait?.shift();
      return answer ? answer(step, signal) : "leave";
    },
  };
  return { participant, asked, prompted, waited };
}

export const choose =
  (exit: string, by: "maintainer" | "unattended" = "maintainer") =>
  async (): Promise<AskAnswer> => ({ kind: "chosen", exit, by });

/** Settles when the signal aborts. */
export const untilAborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

function statusBackend(mode: Mode, root: string, repoRoot: string) {
  const stateFile = join(root, "host.json");
  const issue = {
    number: 1,
    title: "Add login",
    body: "Login is missing.",
    labels: [],
    state: "open" as const,
    url: "https://example.invalid/1",
    author: "alice",
    createdAt: "2026-12-29T00:00:00Z",
    comments: [],
  };
  writeFakeHostState(stateFile, { issues: [issue] });
  const host = new FakeHost(stateFile);
  const statuses: string[] = [];
  let backend: WorkflowState;
  if (mode === "labels")
    backend = new LabelWorkflowState(host, DEFAULT_CONFIG.labels);
  else if (mode === "local")
    backend = new LocalWorkflowState({
      host,
      store: new StateStore(stateDir(repoRoot)),
      now: () => new Date(),
      warn: () => {},
    });
  else {
    const client = new FakeClient([record(1, { status: "ready" })]);
    client.assign(1, "runner-a");
    backend = new ControlPlaneWorkflowState({
      client,
      host,
      outages: { kind: "fail" },
      runner: "runner-a",
    });
  }
  const workflowState: WorkflowState = {
    sync: (n) => backend.sync(n),
    openIssues: () => backend.openIssues(),
    issue: (n) => backend.issue(n),
    async setStatus(n, update) {
      const warnings = await backend.setStatus(n, update);
      statuses.push(update.status);
      return warnings;
    },
  };
  return { host, workflowState, statuses };
}

/** One repository with the workflow `flow` on its base branch. */
export async function createWorkflowFixture(
  input: {
    parent?: string;
    yaml?: string;
    files?: Record<string, string>;
    mode?: Mode;
  } = {},
) {
  const mode = input.mode ?? "local";
  const git = await createGitFixture(input.parent);
  const { repoRoot, env } = git;
  const run = async (...args: string[]) => {
    const result = await runCommand("git", args, { cwd: repoRoot, env });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  /** Commits workflow files and pushes them to the base branch. */
  const push = async (files: Record<string, string>) => {
    const folder = join(repoRoot, ".patchmill/workflows/flow");
    for (const [name, text] of Object.entries(files)) {
      const path = join(folder, name);
      await fs.mkdir(dirname(path), { recursive: true });
      await fs.writeFile(path, text);
      await fs.chmod(path, 0o755);
    }
    await run("add", "-f", "-A", ".patchmill/workflows");
    await run("commit", "-m", "Change the workflow");
    await run("push", "origin", "HEAD:main");
  };
  await push({
    ...(input.yaml === undefined ? FLOW_FILES : {}),
    ...input.files,
    "workflow.yaml": input.yaml ?? FLOW,
  });
  const backend = statusBackend(mode, git.dir, repoRoot);
  const dir = join(repoRoot, ".patchmill/runs/issue-1/workflow");
  let ledger: EventLedger | undefined;
  if (mode !== "control-plane")
    ledger = await openCloneLocalLedger({
      path: join(repoRoot, ".git/patchmill/ledger.sqlite"),
      now: () => new Date(),
    });
  const lines: string[] = [];
  const engine = (
    participant: Participant = scriptedParticipant({}).participant,
    over: Partial<WorkflowEngineInput> = {},
  ) =>
    createWorkflowEngine({
      dir,
      repoRoot,
      issue: 1,
      facts: { host: "github-gh", repo: "fixture/repo", base: "main" },
      interactive: false,
      participant,
      runner: runCommand,
      ...(ledger ? { ledger } : {}),
      workflowState: backend.workflowState,
      trusted: ["alice"],
      runnerIdentity: { name: "runner-a", instanceId: "a-1" },
      timeoutMinutes: 1,
      now: () => new Date(),
      report: (line) => lines.push(line),
      ...over,
    });
  const state = async (): Promise<WorkflowRunState> => {
    const found = await readRunState(dir);
    assert.ok(found, "no run state");
    return found;
  };
  return {
    ...git,
    ...backend,
    workflowDir: dir,
    ledger,
    lines,
    engine,
    state,
    push,
    /** The folder of the current run. */
    runFolder: async () => join(dir, (await state()).runId),
    async close() {
      await ledger?.close();
    },
  };
}
export type WorkflowFixture = Awaited<ReturnType<typeof createWorkflowFixture>>;

export async function setupWorkflow(
  t: TestContext,
  input: Parameters<typeof createWorkflowFixture>[0] = {},
): Promise<WorkflowFixture> {
  const fixture = await createWorkflowFixture(input);
  t.after(async () => {
    await fixture.close();
    await fs.rm(fixture.dir, { recursive: true, force: true });
  });
  return fixture;
}

/**
 * Makes a repository in `dir` with local state tracking, and a run of the flow
 * workflow for issue 1 that waits at `check`. Prints the repository path.
 */
export async function startFlowRun(dir: string): Promise<void> {
  const fixture = await createWorkflowFixture({ parent: dir });
  await fs.writeFile(
    join(fixture.repoRoot, "patchmill.config.json"),
    `${JSON.stringify({ workflow: { stateTracking: "local" } }, null, 2)}\n`,
  );
  const engine = fixture.engine();
  await engine.start("flow");
  const at = await engine.advance();
  assert.deepEqual(at, { kind: "waiting", step: "check" });
  await fixture.close();
  console.log(fixture.repoRoot);
}
