# Generic workflow engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use sibling `executing-plans` to
> implement this plan task-by-task, inline. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** An engine runs a workflow from a YAML file, stores the current step,
and resumes there.

**Architecture:** `src/workflow` owns definitions, the copied files, run state,
scripts, requests, and the step loop. It reaches people and agents through one
seam, `Participant`, with a console adapter and an unattended adapter.
`patchmill step` uses the engine, or sends a request to the process that holds
the Issue lock.

**Tech Stack:** TypeScript on Node 24, `node:test`, `yaml` 2.9.0, Bash, Pi
extensions.

**Spec:**
[design](../specs/2026-12-29-issue-498-add-the-generic-workflow-engine-design.md)

**Plan inputs:** the spec and its
[design page](../specs/2026-12-29-issue-498-add-the-generic-workflow-engine-design-page.html).

## Global Constraints

- The current Issue run keeps today's code. Do not change the expectations of
  its tests.
- `src/workflow` does not import from `src/console` or `src/cli`, and does not
  name specs, plans, or pull requests.
- Statuses in YAML: `done`, `needs-info`, `unsuitable`. In code: the matching
  `WorkflowStatus` values.
- Fixed variables: `WORKFLOW`, `SCRIPTS`, `ISSUE`, `RUN_ID`, `RUN_DIR`, `HOST`,
  `REPO`, `BASE`, each with the prefix `PATCHMILL_`. `sets` cannot use them.
- Notes in Ledger events: at most 2,000 characters. No run values and no script
  output in events.
- Loop limit: the 21st start of one step since a maintainer last ended or set a
  step stops the run.
- Commit after each task. Do not use a closing keyword for #498 in a commit.

## Review Focus

- A script prints `KEY=value` with CRLF, spaces, or `=` in the value: only the
  line ending is removed (Task 2).
- `patchmill step done` runs just as the live process exits: the command sees
  the free lock and applies the request itself, once (Task 5).
- The maintainer ends a prompt step while the agent works: the agent's later
  `patchmill_step_done` changes nothing (Tasks 4 and 6).
- The disk is full during a state write: the old state file stays whole (Task
  3).
- The base branch has no `.patchmill/workflow-scripts/`: the run starts, and a
  script that uses `$PATCHMILL_SCRIPTS` fails with Bash's own error (Task 2).

## File structure

| File                                                | Responsibility                            |
| --------------------------------------------------- | ----------------------------------------- |
| `src/workflow/definition.ts`                        | Types, parsing, and validation            |
| `src/workflow/snapshot.ts`                          | Copy from the base commit, and the digest |
| `src/workflow/script.ts`                            | Bash, environment, `cwd`, and `sets`      |
| `src/workflow/state.ts`                             | State file and unsent entries             |
| `src/workflow/engine.ts`                            | Step loop, exits, guards, and stops       |
| `src/workflow/participant.ts`                       | The `Participant` types                   |
| `src/workflow/requests.ts`                          | Requests and answers                      |
| `src/workflow/prompt-text.ts`                       | The text that an agent gets               |
| `src/workflow/unattended.ts`                        | Unattended `Participant`                  |
| `src/pi/step-done-extension.ts`                     | The step tool in an unattended session    |
| `src/console/workflow-participant.ts`               | Parent session `Participant`              |
| `src/cli/commands/step/main.ts`                     | `patchmill step`                          |
| `docs/workflow.schema.json`                         | JSON Schema for editors                   |
| `site/src/content/docs/reference/workflow-files.md` | One-page reference                        |

Each module has a `.test.ts` beside it.

### Task 1: Workflow definition

**Files:**

- Create: `src/workflow/definition.ts`, `src/workflow/definition.test.ts`,
  `docs/workflow.schema.json`,
  `site/src/content/docs/reference/workflow-files.md`
- Modify: `package.json`, `package-lock.json`, `npm-shrinkwrap.json`,
  `nix/package.nix`

**Interfaces:**

- Produces:

```ts
export type EndStatus = "done" | "needsInfo" | "unsuitable";
export type Target = { goto: string } | { end: EndStatus };
export type StepExit = {
  name: string;
  target: Target | "keep-waiting";
  guard?: string;
  when?: string;
  label?: string;
  code?: number;
};
type Common = { id: string; exits: StepExit[] };
export type Step =
  | (Common & {
      kind: "run" | "wait";
      script: string;
      cwd?: string;
      sets: string[];
    })
  | (Common & { kind: "prompt"; prompt: string; skill?: string; cwd?: string })
  | (Common & { kind: "ask"; question: string; unattended?: string });
export type WorkflowDefinition = {
  name: string;
  description: string;
  steps: Step[];
};
export class WorkflowDefinitionError extends Error {
  readonly problems: string[];
}
export function parseWorkflow(input: {
  text: string;
  file: string;
  folder: string;
}): WorkflowDefinition;
```

- [ ] **Step 1:** Add `yaml` 2.9.0 to `dependencies` with npm. Update both lock
      files, then `npmDepsHash` with the script that
      `test-support/update-npm-deps-hash.test.ts` tests.
- [ ] **Step 2:** Write failing tests:
  - `loads the example of the spec`: use the spec's YAML word for word. Assert
    five steps, the exit `merged` with code 0, and `open` as `keep-waiting`.
  - `fills in the one exit of a short step`: a `run` without `exit_codes` gets
    `done` with code 0 and `goto` the next step. The last step gets `end`
    `done`.
  - `reports every problem with file and field`: a file with a bad `goto`, an
    unknown key, and two kinds in one step gives three problems. One is
    `workflow.yaml: steps.fix.agent_chooses.fixed.goto: no step "wait"`.
  - `rejects`, as a table: duplicate YAML key, duplicate step `id`, exit name,
    or label; alias; custom tag; exit code 256; `wait` without `keep_waiting`;
    `wait` with only `keep_waiting`; `keep_waiting` with `guard` or `goto`; both
    `goto` and `end`; missing `when` or `label`; `ask` without
    `maintainer_chooses`; `unattended` that names no exit; `sets: [ISSUE]`;
    `cwd: $HOME/x`; name different from the folder; empty `steps`.
- [ ] **Step 3:** Run `node --test src/workflow/definition.test.ts`. Expected:
      FAIL, module not found.
- [ ] **Step 4:** Implement `parseWorkflow` with `parseDocument` and
      `uniqueKeys`. Walk the document by hand, so that each problem has its
      field path.
- [ ] **Step 5:** Run the test. Expected: PASS.
- [ ] **Step 6:** Write the JSON Schema and the reference page. The page holds
      the example and the tables of the spec. Compare each key with the parser
      by hand. No test covers these files.
- [ ] **Step 7:** Run `npm run check:dependencies` and the Nix build
      (`nix build`). Expected: both pass. Commit.

### Task 2: Copied files and scripts

**Files:**

- Create: `src/workflow/snapshot.ts`, `src/workflow/script.ts`, and their tests

**Interfaces:**

- Consumes: `parseWorkflow`, `CommandRunner`, `setupTimeoutMinutes`.
- Produces:

```ts
export type Snapshot = {
  commit: string;
  digest: string;
  definition: WorkflowDefinition;
  workflowDir: string;
  scriptsDir: string;
};
export function takeSnapshot(input: {
  runner: CommandRunner;
  repoRoot: string;
  base: string;
  workflow: string;
  host: string;
  dir: string;
}): Promise<Snapshot>;
/** Rejects when the files do not match `digest`. */
export function openSnapshot(input: {
  dir: string;
  workflow: string;
  host: string;
  commit: string;
  digest: string;
}): Promise<Snapshot>;

export type ScriptResult =
  | { kind: "exited"; code: number; stdout: string; stderr: string }
  | { kind: "timed-out"; minutes: number; stdout: string; stderr: string }
  | { kind: "aborted" };
export function runScript(input: {
  runner: CommandRunner;
  text: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMinutes: number;
  signal?: AbortSignal;
}): Promise<ScriptResult>;
export function readSets(
  names: string[],
  stdout: string,
): { values: Record<string, string>; missing: string[] };
/** Throws when the variable has no value or the folder does not exist. */
export function resolveCwd(
  cwd: string | undefined,
  repoRoot: string,
  env: Record<string, string>,
): Promise<string>;
```

- [ ] **Step 1:** Write failing snapshot tests on a real repository from
      `test-support/git-fixture.ts`:
  - The copy has the content and the executable bit of `origin/main`, not of an
    uncommitted edit or another worktree.
  - A later push to the base does not change the copy or its digest.
  - `openSnapshot` rejects after one byte or one file mode changes.
  - A missing workflow gives an error with its path and the commit.
  - A base without Shared scripts still gives a snapshot.
  - A symbolic link in the workflow folder is an error.
  - A `dir` with a space, `*`, `?`, or `[` is an error that names the path.
- [ ] **Step 2:** Write failing script tests with real Bash:
  - Exit code, stdout, and stderr come back.
  - The environment has the given variables, and stdin is empty.
  - A limit gives `timed-out` and kills a child process in the background.
  - `readSets(["A", "B"], "A=1\r\nX=9\nA=a=b c\n")` gives `{ A: "a=b c" }` and
    missing `["B"]`.
  - `resolveCwd("$PATCHMILL_WORKTREE/web", …)` resolves; an unset variable
    throws with its name.
- [ ] **Step 3:** Run both tests. Expected: FAIL.
- [ ] **Step 4:** Implement. Fetch the base first. Read files with
      `git ls-tree -r -z` and `git cat-file`, and write them to a temporary
      folder that a rename puts in place. Hash sorted path, mode, and content,
      each with its length. Run Bash with `processGroup: true`.
- [ ] **Step 5:** Run both tests. Expected: PASS. Commit.

`CommandRunner` returns text, so a binary file could change on the way. Copy
with `git archive` to a file and `tar -x` if a test with a binary file fails.

### Task 3: Run state and Ledger events

**Files:**

- Create: `src/workflow/state.ts`, `src/workflow/state.test.ts`
- Modify: `src/ledger/types.ts`, `src/ledger/events.ts`,
  `test-support/event-ledger-contract.ts`

**Interfaces:**

- Produces:

```ts
export type EndedBy = "agent" | "maintainer" | "script" | "unattended";
export type HistoryEntry = {
  step: string;
  visit: number;
  /** Absent for `step set`. */
  exit?: string;
  target: Target;
  by: EndedBy;
  at: string;
  note?: string;
  guard: "passed" | "none" | "skipped";
};
export type RunStatus =
  | { kind: "active" }
  | { kind: "stopped"; reason: string }
  | { kind: "ended"; status: EndStatus };
export type WorkflowRunState = {
  version: 1;
  runId: string;
  issue?: number;
  workflow: string;
  commit: string;
  digest: string;
  step: string;
  visit: number;
  /** Starts of each step since a maintainer last ended or set a step. */
  starts: Record<string, number>;
  values: Record<string, string>;
  /** The Pi session file of the current unattended prompt visit. */
  sessionFile?: string;
  status: RunStatus;
  history: HistoryEntry[];
  nextEvent: number;
  unsent: { events: NewLedgerEvent[]; status?: StatusUpdate };
};
export function readRunState(
  dir: string,
): Promise<WorkflowRunState | undefined>;
export function writeRunState(
  dir: string,
  state: WorkflowRunState,
): Promise<void>;
/** Sends what is unsent. Returns warnings; it never throws for a send failure. */
export function sendUnsent(
  dir: string,
  state: WorkflowRunState,
  to: { ledger?: EventLedger; workflowState: WorkflowState },
): Promise<{ state: WorkflowRunState; warnings: string[] }>;
```

- Ledger payloads: `workflow-run.started` is
  `{ runId, workflow, commit, digest }`. `workflow-step.changed` is
  `{ runId, step, visit, exit?, goto? | end?, by, note?, guard }`. Neither
  requires `issue` or `runAttemptId`.

- [ ] **Step 1:** Write failing tests:
  - A state round-trips, and a missing file gives `undefined`.
  - Damaged JSON, a wrong field type, and version 2 each reject with the path.
  - A failed write leaves the old file whole.
  - `sendUnsent` with a real clone-local ledger appends once. A crash after the
    append and before the state write, then a second send, adds no event.
  - A failed `setStatus` keeps the status and gives a warning.
  - Without a ledger, events stay in order and the status is still set.
- [ ] **Step 2:** Add both event types to the ledger contract test, with a valid
      payload, an unknown key, and a note of 2,001 characters that fails.
- [ ] **Step 3:** Run
      `node --test src/workflow/state.test.ts "src/ledger/*.test.ts"`. Expected:
      FAIL.
- [ ] **Step 4:** Implement. Write to a temporary file in the same folder, sync
      it, and rename it. The idempotency key is
      `workflow:<runId>:<event number>`.
- [ ] **Step 5:** Run the tests. Expected: PASS. Commit.

### Task 4: Engine

**Files:**

- Create: `src/workflow/engine.ts`, `src/workflow/participant.ts`,
  `src/workflow/engine.test.ts`, `src/workflow/engine-flow.test.ts`,
  `test-support/workflow-fixture.ts`

**Interfaces:**

- Consumes: everything from Tasks 1 to 3.
- Produces:

```ts
export type StepAnswer =
  | { ok: true; now: string }
  | { ok: false; reason: string };
export type EndStep = {
  visit: number;
  exit: string;
  by: "agent" | "maintainer";
  note?: string;
};
export type SetStep = { step: string; note?: string };
export type Advance =
  | { kind: "waiting"; step: string }
  | { kind: "stopped"; step: string; reason: string }
  | { kind: "ended"; status: EndStatus }
  | { kind: "paused"; step: string };

type Visit = { step: string; visit: number };
export type PromptVisit = Visit & {
  text: string;
  cwd: string;
  skill?: string;
  sessionFile?: string;
  onSessionFile(path: string): Promise<void>;
  end(exit: string, summary: string): Promise<StepAnswer>;
};
/** `ended`: the step is over, or another request ended it. */
export type PromptEnd =
  | { kind: "ended" }
  | { kind: "failed"; reason: string }
  | { kind: "left" };
export type AskVisit = Visit & {
  question: string;
  options: { exit: string; label: string }[];
  unattended?: string;
  refused?: string;
};
export type AskAnswer =
  | { kind: "chosen"; exit: string; by: "maintainer" | "unattended" }
  | { kind: "no-answer" }
  | { kind: "left" };
export type WaitVisit = Visit & { output: string };

export function createWorkflowEngine(input: {
  dir: string;
  repoRoot: string;
  issue?: number;
  facts: { host: string; repo: string; base: string };
  participant: Participant;
  runner: CommandRunner;
  ledger?: EventLedger;
  workflowState: WorkflowState;
  runnerIdentity: RunnerIdentity;
  timeoutMinutes: number;
  now: () => Date;
  report: (line: string) => void;
}): WorkflowEngine;
```

- `Participant` and `WorkflowEngine` are as in the spec. A participant's signal
  aborts when another request ends or moves its step.

- [ ] **Step 1:** Write the flow test on a real repository with real Bash, a
      real ledger, and a scripted `Participant`. The workflow has the steps
      `prepare` (run, sets `TICKET`), `check` (wait), `approve` (ask, with a
      guard), and `finish` (run). The test must:
  - advance to `check` and get `waiting`, with the status In Progress;
  - drop the engine, change the workflow on the base, and create a new engine;
  - make the check pass, then choose an exit whose guard fails, and see the
    question again with the guard's error output;
  - make the guard pass, and reach `ended` with `done`;
  - call `setStep({ step: "approve" })`, and run to the end again; and
  - compare the history, the ledger events, and the statuses.
- [ ] **Step 2:** Write failing tests for each other rule, one test each:
  - each stop in the Failures section of the spec, with step and reason;
  - `end: needs-info` keeps the step, and the next `advance` starts it again;
  - `start` after `done` archives the old state in its `<run-id>` folder;
  - an old visit, an unknown exit, and a `keep_waiting` exit change nothing;
  - `endStep` during a script or a prompt stops it, and a late end is refused;
  - `setStep` skips guards, resets the loop count, and records `skipped`;
  - the 20th start runs, and the 21st stops;
  - an aborted signal gives `paused`, and the step runs again later;
  - a run without an issue sets no status and no `PATCHMILL_ISSUE`.
- [ ] **Step 3:** Run both tests. Expected: FAIL.
- [ ] **Step 4:** Implement. One queue orders `endStep`, `setStep`, and the
      results of the loop. A change is: check the visit, run the guard, check
      the visit again, write the state with its event and status, then
      `sendUnsent`.
- [ ] **Step 5:** Run both tests. Expected: PASS.
- [ ] **Step 6:** Run the flow test in all three state tracking modes, with the
      backends of `test-support`. In control-plane mode, assert that the events
      stay in the file. Commit.

### Task 5: `patchmill step` and requests

**Files:**

- Create: `src/workflow/requests.ts`, `src/workflow/requests.test.ts`,
  `src/cli/commands/step/main.ts`, `src/cli/commands/step/main.test.ts`
- Modify: `src/workflow/engine.ts`, `src/cli/main.ts`, `src/cli/main.test.ts`

**Interfaces:**

- Produces:

```ts
export type StepRequest =
  | ({ kind: "end"; runId: string } & EndStep)
  | ({ kind: "set"; runId: string } & SetStep);
/** Writes a request and waits for its answer. "no-owner": `gone()` was true. */
export function sendRequest(
  dir: string,
  request: StepRequest,
  gone: () => Promise<boolean>,
  signal?: AbortSignal,
): Promise<StepAnswer | "no-owner">;
/** Answers requests until the returned function is called. */
export function serveRequests(
  dir: string,
  answer: (request: StepRequest) => Promise<StepAnswer>,
): () => Promise<void>;
```

- [ ] **Step 1:** Write failing tests:
  - A request gets one answer. A damaged request file gets a refusal and does
    not stop the server.
  - When the owner exits without an answer, the request is withdrawn with an
    atomic rename. Exactly one side can take it.
  - `step done` and `step set` work with a free lock, and with a child process
    that holds the lock and waits in `advance`.
  - A refused guard prints its error output and exits 1.
  - An issue without `workflow/state.json` prints that it has no workflow run.
  - Bad arguments print the usage and exit 1. `--note` reaches the history.
  - An unknown step or exit lists the valid names.
- [ ] **Step 2:** Run both tests. Expected: FAIL.
- [ ] **Step 3:** Implement. `advance` calls `serveRequests` when it starts and
      stops it before it returns. Poll once a second, in
      `<dir>/requests/<uuid>.json`. The command tries the lock first.
- [ ] **Step 4:** Run the tests. Expected: PASS. Commit.

### Task 6: Prompt and ask adapters

**Files:**

- Create: `src/workflow/prompt-text.ts`, `src/workflow/unattended.ts`,
  `src/pi/step-done-extension.ts`, `src/console/workflow-participant.ts`, and
  their tests
- Modify: `src/kernel/stall-text.ts`, `src/kernel/stall-watch.ts`,
  `src/kernel/stall-supervisor.ts`, `src/console/extension.ts`,
  `src/console/controller.ts`

**Interfaces:**

- Produces:

```ts
export function promptText(input: {
  step: Extract<Step, { kind: "prompt" }>;
  cwd: string;
  values: Record<string, string>;
  history: HistoryEntry[];
  issue?: { number: number; title: string; body: string };
  interactive: boolean;
}): string;
export function unattendedParticipant(input: {
  command: PiCommandSpec;
  agentDir: string;
  extensionPaths: string[];
  env: Record<string, string>;
  limits: StallLimits;
  timeoutMs?: number;
  dir: string;
}): Participant;
export function consoleParticipant(input: {
  pi: Pick<
    ExtensionAPI,
    "sendUserMessage" | "sendMessage" | "getActiveTools" | "setActiveTools"
  >;
  select: (
    title: string,
    options: string[],
    opts?: { signal?: AbortSignal },
  ) => Promise<string | undefined>;
  awaitContinue(
    message: string,
    signal: AbortSignal,
  ): Promise<"continue" | "quit">;
}): Participant & {
  /** For the tool and the terminal command. */
  endStep(
    exit: string,
    by: "agent" | "maintainer",
    note?: string,
  ): Promise<StepAnswer>;
};
```

- The session label of the stall modules becomes `Phase | "step"`.
- The issue body in `promptText` stands in the same untrusted-content boundary
  as in `src/kernel/envelope.ts`.

- [ ] **Step 1:** Write failing tests:
  - `promptText` has the directory, the values, each exit with its `when` text,
    and earlier summaries. An issue body cannot close the boundary.
  - Unattended, with `test-support/fake-pi-rpc.mjs`: the tool ends the step. A
    refused guard comes back as the tool result, and the same session goes on.
    No choice gives one reminder and then `failed`. The Session cap, a Stall
    block, and a Provider failure each give `failed` with their reason. An
    existing `sessionFile` continues that session.
  - Console, with `test-support/fake-extension-api.ts`: the prompt goes to the
    parent session, and the tool is active only during a prompt step. An `ask`
    shows its labels in order. A closed dialog waits for continue and asks
    again. A refused guard is in the next question. Shutdown gives `left`.
  - `/patchmill-step fixed` ends a prompt step as `maintainer`. Without an
    active step, it says so.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. The extension reads the request folder, run ID, and
      visit from `PATCHMILL_STEP_REQUESTS`, `PATCHMILL_RUN_ID`, and
      `PATCHMILL_STEP_VISIT`, and calls `sendRequest`. The unattended adapter
      uses `superviseStalls` with a `remind` callback for the exit.
- [ ] **Step 4:** Run the new tests, `node --test "src/console/*.test.ts"`, and
      `node --test "src/kernel/stall*.test.ts"`. Expected: PASS. Commit.

### Task 7: Final checks

- [ ] **Step 1:** Compare the spec's acceptance criteria with the tests, one by
      one. Add a test for any criterion without one.
- [ ] **Step 2:** Run `npm run lint`, `npm test`, `npm run build`,
      `npm run site:build`, and `npm run test:web`. Expected: all pass.
- [ ] **Step 3:** Confirm that no existing Issue run test changed its
      expectations: `git diff origin/main -- "src/kernel/*.test.ts"`.
- [ ] **Step 4:** Run `patchmill step done` and `step set` by hand in a
      disposable repository against a paused test run. Commit any fix.
