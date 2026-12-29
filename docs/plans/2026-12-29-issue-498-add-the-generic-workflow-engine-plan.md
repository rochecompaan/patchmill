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
- `src/workflow` does not import from `src/console`. From `src/cli` it imports
  only the type `PiCommandSpec`, as `src/kernel` does. It does not name specs,
  plans, or pull requests.
- Statuses in YAML: `done`, `needs-info`, `unsuitable`. In code: the matching
  `WorkflowStatus` values.
- Fixed variables: `WORKFLOW`, `SCRIPTS`, `ISSUE`, `RUN_ID`, `RUN_DIR`, `HOST`,
  `REPO`, `BASE`, each with the prefix `PATCHMILL_`. `sets` cannot use them.
- Notes in Ledger events: at most 2,000 characters. No run values and no script
  output in events.
- Loop limit: 20 entries of one step by an exit. The 21st stops the run. The
  table in the spec's section Workflow step visits is the rule for visits and
  counts.
- Commit after each task. Do not use a closing keyword for #498 in a commit.

## Review Focus

- A script prints `KEY=value` with CRLF, spaces, or `=` in the value: only the
  line ending is removed (Task 2).
- A pull request waits for days, with hundreds of checks: the run stays In
  Progress and never reaches the loop limit (Task 4).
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
| `src/workflow/participant.ts`                       | The `Participant` types, no code          |
| `src/workflow/requests.ts`                          | Requests and answers                      |
| `src/workflow/prompt-text.ts`                       | The text that an agent gets               |
| `src/workflow/unattended.ts`                        | Unattended `Participant`                  |
| `src/pi/step-done-extension.ts`                     | The step tool in an unattended session    |
| `src/console/workflow-participant.ts`               | Parent session `Participant`              |
| `src/cli/commands/step/main.ts`                     | `patchmill step`                          |
| `docs/workflow.schema.json`                         | JSON Schema for editors                   |
| `site/src/content/docs/reference/workflow-files.md` | One-page reference                        |

Each module with code has a `.test.ts` beside it.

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
      files, then run `bash scripts/update-npm-deps-hash.sh`.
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
/** Rejects when the files do not match `digest`, or a skill is missing. */
export function openSnapshot(input: {
  /** The main checkout, for the skills. */
  repoRoot: string;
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
  - A file with the bytes 0 to 255, and a file with `export-ignore` in
    `.gitattributes`, arrive unchanged.
  - A `skill` that is missing in the main checkout, or that leaves it with `..`,
    is an error with the field. `openSnapshot` gives the same error, also with a
    run folder outside the checkout and a linked worktree as the current
    directory.
  - A `dir` with a space, `*`, `?`, or `[` is an error that names the path.
- [ ] **Step 2:** Write failing script tests with real Bash:
  - Exit code, stdout, and stderr come back.
  - The environment has the given variables, and stdin is empty.
  - A limit gives `timed-out` and kills a child process in the background.
  - `readSets(["A", "B"], "A=1\r\nX=9\nA=a=b c\n")` gives `{ A: "a=b c" }` and
    missing `["B"]`.
  - `resolveCwd("$PATCHMILL_WORKTREE/web", …)` resolves; an unset variable
    throws with its name.
- [ ] **Step 3:** Run
      `node --test src/workflow/snapshot.test.ts src/workflow/script.test.ts`.
      Expected: FAIL.
- [ ] **Step 4:** Implement. Fetch the base first. List files with
      `git ls-tree -r -z`. `CommandRunner` returns text, so copy each blob with
      `bash -c 'git cat-file blob "$1" >"$2"' _ <object> <path>`. Write to a
      temporary folder that a rename puts in place. Hash sorted path, mode, and
      content, each with its length. Run Bash with `processGroup: true`.
- [ ] **Step 5:** Run both tests. Expected: PASS. Commit.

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
  /** The ID of the request that made this change. */
  request?: string;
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
  /** The loop count of each step. */
  entries: Record<string, number>;
  values: Record<string, string>;
  status: RunStatus;
  history: HistoryEntry[];
  nextEvent: number;
  startedAt: string;
  unsentEvents: NewLedgerEvent[];
  statusSent: boolean;
};
export function readRunState(
  dir: string,
): Promise<WorkflowRunState | undefined>;
export function writeRunState(
  dir: string,
  state: WorkflowRunState,
): Promise<void>;
/** Moves the state of the ended run into its run folder. */
export function archiveRunState(dir: string): Promise<void>;
/** Sends events of every run in `dir`, oldest first. Returns warnings. */
export function sendEvents(dir: string, ledger: EventLedger): Promise<string[]>;
/** The issue status that a run state stands for. */
export function statusOf(state: WorkflowRunState): StatusUpdate;
/** Skips a status that the issue already has. Returns warnings. */
export function sendStatus(
  dir: string,
  workflowState: WorkflowState,
): Promise<string[]>;
```

- Ledger payloads: `workflow-run.started` is
  `{ runId, workflow, commit, digest }`. `workflow-step.changed` is
  `{ runId, step, visit, exit?, goto? | end?, by, note?, guard }`. Neither
  requires `issue` or `runAttemptId`.

- [ ] **Step 1:** Write failing tests:
  - A state round-trips, and a missing file gives `undefined`.
  - Damaged JSON, a wrong field type, and version 2 each reject with the path.
  - A failed write leaves the old file whole.
  - `sendEvents` with a real clone-local ledger appends once. A crash after the
    append and before the state write, then a second send, adds no event.
  - The last event of a run fails, the run is archived, and a new run starts:
    the next `sendEvents` sends the old event first.
  - Three archived runs without a ledger, then a ledger: all events arrive, in
    order.
  - `sendStatus` after a crash that follows `setStatus` writes no second status,
    in labels and in local mode. After a failure and two more transitions, only
    the latest status is written.
  - In control-plane mode with a runner name, a retry after the Assignment moved
    to another runner gives a warning and does not change the status.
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
  `src/workflow/prompt-text.ts`, `src/workflow/prompt-text.test.ts`,
  `src/workflow/engine.test.ts`, `src/workflow/engine-flow.test.ts`,
  `test-support/workflow-fixture.ts`
- Modify: `src/kernel/envelope.ts`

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
  request?: string;
};
export type SetStep = {
  visit: number;
  step: string;
  note?: string;
  request?: string;
};
export type CurrentStep = {
  runId: string;
  step: string;
  visit: number;
  kind: Step["kind"];
  /** Without `keep_waiting` exits. */
  exits: string[];
};
export type Advance =
  | { kind: "waiting"; step: string }
  | { kind: "stopped"; step: string; reason: string }
  | { kind: "ended"; status: EndStatus }
  | { kind: "paused"; step: string };

type Visit = { runId: string; step: string; visit: number };
export type PromptVisit = Visit & {
  text: string;
  cwd: string;
  skill?: string;
  /** One folder for each visit. A resumed visit finds its session here. */
  sessionDir: string;
  /** Where `sendRequest` reaches this engine. */
  requestsDir: string;
  /** True after an accepted exit of this visit. */
  ended(): boolean;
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
  /** Changes only the text that an agent gets. */
  interactive: boolean;
  participant: Participant;
  runner: CommandRunner;
  ledger?: EventLedger;
  workflowState: WorkflowState;
  /** From `trustedAuthors` of the config, to mark comments in prompts. */
  trusted: string[];
  runnerIdentity: RunnerIdentity;
  timeoutMinutes: number;
  now: () => Date;
  report: (line: string) => void;
}): WorkflowEngine;
```

```ts
export function promptText(input: {
  step: Extract<Step, { kind: "prompt" }>;
  cwd: string;
  values: Record<string, string>;
  history: HistoryEntry[];
  issue?: TrackedIssue;
  trusted: string[];
  interactive: boolean;
}): string;
```

- `Participant` and `WorkflowEngine` are as in the spec. The signal of a
  participant aborts when someone other than its agent ends or moves the step.
- The engine reads the issue through `WorkflowState.issue` just before it builds
  the text, so a new visit has the newest comments.
- `test-support/workflow-fixture.ts` exports
  `startFlowRun(dir: string): Promise<void>`. It makes the repository, sets
  local state tracking and issue 1, and advances the flow test's workflow to
  `check`.
- `promptText` uses `renderIssue` and `untrustedBlock` of
  `src/kernel/envelope.ts`. Export the second one.

- [ ] **Step 1:** Write the flow test on a real repository with real Bash, a
      real ledger, and a scripted `Participant`. The workflow has the steps
      `prepare` (run, sets `TICKET`), `check` (wait, with the exits `ready` and
      `not-yet`), `approve` (ask, with a guard), and `finish` (run). The test
      must:
  - advance to `check` and get `waiting`, with the status In Progress;
  - drop the engine, change the workflow on the base, and create a new engine;
  - make the check pass, then choose an exit whose guard fails, and see the
    question again with the guard's error output;
  - make the guard pass, and reach `ended` with `done`;
  - call `setStep` for `approve`, and run to the end again; and
  - compare the history, the ledger events, and the statuses.
- [ ] **Step 2:** Write failing tests for each other rule, one test each:
  - each stop in the Failures section of the spec, with step and reason;
  - each row of the Workflow step visits table, with the visit and the count;
  - 25 checks with `keep_waiting`, across several engines, stay `waiting`;
  - a step that leads to itself runs 20 times and stops at the 21st entry, and a
    new start of that stopped run goes on;
  - `end: needs-info` keeps the step, and the next `advance` starts it again;
  - `start` after `done` archives the old state in its `<run-id>` folder;
  - an old visit, an unknown exit, and a `keep_waiting` exit change nothing;
  - `endStep` during a script or a prompt stops it, and a late end is refused;
  - `setStep` skips guards and records `skipped`;
  - the guard gets the new values of its step. A `keep_waiting` check, a refused
    exit, a failed script, and an exit chosen by hand store no values. An exit
    from code 1 stores its values, and goes on when one of two `sets` names is
    missing. The same output with code 0 stops the run;
  - a changed file in the copy stops the run before the next script;
  - an aborted signal gives `paused`, and the step runs again later;
  - a crash after the write of `done` and before its status: `advance` in a new
    engine sets Done once, and runs no step;
  - a run without an issue sets no status and no `PATCHMILL_ISSUE`;
  - `promptText` has the directory, the values, each exit with its `when` text,
    and earlier summaries, and an issue body cannot close the boundary.
- [ ] **Step 3:** Run `node --test "src/workflow/*.test.ts"`. Expected: the new
      tests FAIL.
- [ ] **Step 4:** Implement. One queue orders `endStep`, `setStep`, and the
      results of the loop. A change is: check the visit, run the guard, check
      the visit again, write the state with its event, then `sendEvents` and
      `sendStatus`.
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
export type StepRequest = { runId: string } & (
  | ({ kind: "end" } & EndStep)
  | ({ kind: "set" } & SetStep)
);
/**
 * Writes `<id>.json`, and waits for `<id>.answer.json`.
 * `own` runs about once a second. It returns an answer when the caller could
 * take the lock and settle the request itself.
 */
export function sendRequest(
  dir: string,
  request: StepRequest,
  options: {
    own?: () => Promise<StepAnswer | undefined>;
    /** Default 30 seconds. After it, an untaken request is withdrawn. */
    takeMs?: number;
    signal?: AbortSignal;
  },
): Promise<StepAnswer>;
/**
 * Takes requests by a rename to `<id>.taken.json`. Resolves after it has settled
 * the requests that a dead process had taken. The result stops the server.
 */
export function serveRequests(
  dir: string,
  answer: (request: StepRequest) => Promise<StepAnswer>,
): Promise<() => Promise<void>>;
```

- `request` in `EndStep` and `SetStep` is the ID. It goes into the history
  entry. The engine answers a known ID with its earlier result.

- [ ] **Step 1:** Write failing tests:
  - A request gets one answer. A damaged request file gets a refusal and does
    not stop the server.
  - The owner is a child process that is killed at one of four points: before it
    takes the request, after it takes it, after the state write, and before the
    answer. Each time, the command prints success, and the history has one
    entry.
  - An owner dies after it takes a request, and a second owner gets the lock
    before the command does. The second owner answers, and the history has one
    entry. Do this with and without the change in the history, and with a run
    that has ended and been replaced.
  - An owner dies after it takes a `set` and before the state write, during a
    `run` step whose script exits at once. A new engine advances: the `set`
    wins, and the script does not start again.
  - An owner that never serves requests: the command withdraws after `takeMs`,
    says so, and exits 1. A withdrawn request is never applied.
  - A `set` that arrives after the step changed is refused.
  - `step done` and `step set` work with a free lock, and with a child process
    that holds the lock and waits in `advance`.
  - The command works from a linked worktree on the state of the main checkout.
  - A refused guard prints its error output and exits 1.
  - An issue without `workflow/state.json` prints that it has no workflow run.
  - Bad arguments print the usage and exit 1. `--note` reaches the history.
  - An unknown step or exit lists the valid names.
- [ ] **Step 2:** Run
      `node --test src/workflow/requests.test.ts src/cli/commands/step/main.test.ts`.
      Expected: FAIL.
- [ ] **Step 3:** Implement. `advance` awaits `serveRequests` before it starts
      or resumes a step, and stops it before it returns. `serveRequests` handles
      each existing `<id>.taken.json` without an answer first. Poll once a
      second, in `<dir>/requests/<uuid>.json`. The command finds the main
      checkout with `git worktree list --porcelain` and tries the lock first.
- [ ] **Step 4:** Run the tests. Expected: PASS. Commit.

### Task 6: Prompt and ask adapters

**Files:**

- Create: `src/workflow/unattended.ts`, `src/pi/step-done-extension.ts`,
  `src/console/workflow-participant.ts`, and their tests
- Modify: `src/kernel/stall-text.ts`, `src/kernel/stall-watch.ts`,
  `src/kernel/stall-supervisor.ts`, `src/kernel/pi-rpc.ts`,
  `src/kernel/pi-rpc-protocol.ts`, `src/console/extension.ts`,
  `src/console/controller.ts`, `src/web/session/web-session.ts`,
  `test-support/fake-pi-rpc.mjs`, `test-support/fake-extension-api.ts`

**Interfaces:**

- Produces:

```ts
export function unattendedParticipant(input: {
  command: PiCommandSpec;
  agentDir: string;
  extensionPaths: string[];
  env: Record<string, string>;
  limits: StallLimits;
  timeoutMs?: number;
}): Participant;
export function consoleWorkflow(input: {
  pi: Pick<
    ExtensionAPI,
    "sendUserMessage" | "sendMessage" | "getActiveTools" | "setActiveTools"
  >;
  /** The parent session's turn. The controller supplies it from Pi's events. */
  turn: { abort(): void; settled(): Promise<void> };
  select: (
    title: string,
    options: string[],
    opts?: { signal?: AbortSignal },
  ) => Promise<string | undefined>;
  awaitContinue(
    message: string,
    signal: AbortSignal,
  ): Promise<"continue" | "quit">;
  setStatus(key: string, text: string | undefined): void;
  notify(line: string): void;
}): {
  participant: Participant;
  /** Call it before `advance`. */
  attach(engine: Pick<WorkflowEngine, "current" | "endStep">): void;
  /** For `patchmill_step_done`: only the visit of the running prompt step. */
  agentDone(exit: string, summary: string): Promise<StepAnswer>;
  /** For `/patchmill-step`: any current step. */
  maintainerDone(exit: string, note?: string): Promise<StepAnswer>;
};
```

- The session label of the stall modules becomes `Phase | "step"`.
  `isTopSession` accepts it. `recoveryPrompt` and the Session cap warning get
  the text that tells the agent how to end, from the caller. Their text for
  today's phases does not change.
- `runPrompt` in the console does this in order: wait until the turn is settled,
  bind the visit, activate the tool, and send the prompt as a follow-up. On an
  abort, or after an accepted exit, it deactivates the tool, unbinds the visit,
  aborts the turn unless the agent ended it, waits until it is settled, and
  returns. `agentDone` resolves when the state is written, so it does not wait
  for its own turn.
- Pi sends no event when a signal closes a dialog. So when the signal of an
  `ask` aborts, the console adapter calls
  `setStatus(QUESTION_CLOSED_STATUS, title)`, then clears that key, and only
  then returns. `QUESTION_CLOSED_STATUS` is `patchmill-question-closed`, in
  `src/kernel/pi-rpc-protocol.ts`. Pi keeps the order of these records, so the
  next question comes later. `web-session.ts` closes its open question only when
  the title is equal, with `settleQuestion` and an entry in `answered`. The
  adapter also calls `notify` with the new step, so a person whose answer
  crossed the change sees what happened.
- `runPrompt` in the unattended adapter calls `superviseStalls` with the
  `sessionDir` of the visit, the newest session file in it, if any, and the
  extensions `BACKGROUND_WORK_EXTENSION_PATH`, `COMMAND_TIMEOUT_EXTENSION_PATH`,
  and the step tool. Its `remind` returns the reminder unless `ended()` is true.
  It reads a Provider failure with `lastProviderFailure(sessionDir)`.

- [ ] **Step 1:** Write failing tests:
  - The step extension, loaded in `fake-extension-api.ts` against a real
    `serveRequests`: an accepted exit, a refused guard with its error output,
    and an old visit.
  - Unattended, with `fake-pi-rpc.mjs`. Add a script action that writes a step
    request and waits for the answer, as the extension does. The tool ends the
    step. After a refused guard, the same session goes on. No choice gives one
    reminder and then `failed`. The Session cap, a Stall block, and a Provider
    failure each give `failed` with their reason. A second run of the same visit
    passes `--session` with the first file. A new visit does not.
  - A recovery prompt and a cap warning of a step do not name `needs-input` or a
    result. The texts of planning and implementation are unchanged.
  - Console. Add the active-tool methods, `abort`, and `agent_settled` to
    `fake-extension-api.ts`. The prompt goes to the parent session, and the tool
    is active only during a prompt step.
  - Two prompt steps in a row have the same exit name. A second tool call from
    the first turn is refused, and the second prompt is sent only after
    `agent_settled`.
  - `setStep` during a turn aborts it, and the next step starts after it is
    settled. Shutdown gives `left`.
  - An `ask` shows its labels in order. A closed dialog waits for continue and
    asks again. A refused guard is in the next question.
  - `/patchmill-step` ends a prompt step and a `wait` step as `maintainer`, and
    shows a refused guard's error output. Without an active step, it says so.
  - `web-session.test.ts`: `/patchmill-step merged` reaches Pi without the
    author's name, also during a reply. Any other message keeps the name.
  - `web-session.test.ts`: a `patchmill-question-closed` record closes the open
    question with that title, and a late answer gets `no_question`. The next
    question stays open and takes an answer. A record with another title closes
    nothing.
  - Console: `setStep` and `/patchmill-step` during an open `ask` send that
    record once, before the next step starts. A normal answer sends none.
- [ ] **Step 2:** Run
      `node --test src/workflow/unattended.test.ts src/pi/step-done-extension.test.ts src/console/workflow-participant.test.ts src/web/session/web-session.test.ts`.
      Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. The extension reads the request folder, run ID, and
      visit from `PATCHMILL_STEP_REQUESTS`, `PATCHMILL_RUN_ID`, and
      `PATCHMILL_STEP_VISIT`, and calls `sendRequest`. Pi reports a handled
      command without a user message, so `web-session.ts` does not put
      `/patchmill-step` in its list of sent messages.
- [ ] **Step 4:** Run the new tests, `node --test "src/console/*.test.ts"`, and
      `node --test "src/kernel/stall*.test.ts" "src/kernel/pi-rpc*.test.ts"`.
      Expected: PASS. Commit.

### Task 7: Final checks

- [ ] **Step 1:** Compare the spec's acceptance criteria with the tests, one by
      one. Add a test for any criterion without one.
- [ ] **Step 2:** Run `npm run lint`, `npm test`, `npm run build`,
      `npm run site:build`, and `npm run test:web`. Expected: all pass.
- [ ] **Step 3:** Confirm that no existing Issue run test changed its
      expectations: `git diff origin/main -- "src/kernel/*.test.ts"`.
- [ ] **Step 4:** In a disposable repository, make a run with
      `startFlowRun(dir)` of `test-support/workflow-fixture.ts`, which stops at
      `check`. Then run `node <worktree>/bin/patchmill.ts step done 1 ready` and
      `node <worktree>/bin/patchmill.ts step set 1 approve --note test`.
      Expected: each prints the new step, and the history has both entries.
      Commit any fix.

## Planning review

Scope of both passes: the spec and the plan together. Reviewer: canonical
`reviewer`, `openai-codex/gpt-6.3-astra`, medium thinking, configured model.
Base: `630e8a833bd16fee3ae5d4e171050814a64ea3fe`.

### Initial pass

- Spec body: `9bbdc585d6963b754ef680f5bc0897f8eee1ade1daf6f7b86d2e5f1307cbaeec`
- Plan body: `3766e3e3b66830385814a1ab8311a386ec81386d8ac214a1e8953f18656b7084`
- Survey: the engine is a deep module, and `Participant` is a real seam. The
  weak parts were recovery, requests, and session wiring.

| Finding                                     | Disposition                                                                                                                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B01 Status delivery after a crash           | Accepted: the status shows the latest state, and an equal status is skipped                                                                                 |
| B02 Lost events of ended runs               | Accepted: each entry sends the events of every run                                                                                                          |
| B03 Visits and loop count                   | Accepted: the Workflow step visits table                                                                                                                    |
| B04 Requests to a live run                  | Accepted: request IDs, a claim by rename, and recovery                                                                                                      |
| B05 Ending any step by hand                 | Accepted: `/patchmill-step`, also as a web message                                                                                                          |
| B06 Old turns of the parent session         | Accepted: abort, settle, and one bound visit                                                                                                                |
| B07 Unattended wiring                       | Accepted: plan Tasks 4 and 6                                                                                                                                |
| B08 Trust in scripts                        | Accepted: exact copy, digest check, and a stated trust rule                                                                                                 |
| B09 Rules for `sets`                        | Accepted, but the `sets` list stays. The maintainer saw it in the format that they approved                                                                 |
| B10 Design page                             | Accepted: page rebuilt                                                                                                                                      |
| S01 Exact commands, S03 Generic stall texts | Accepted                                                                                                                                                    |
| S02 Paths with spaces                       | Rejected: the maintainer approved the unquoted form, and quotes inside YAML make the file harder to read. The engine refuses such a path with a clear error |

### Confirmation

- Spec body: `89e7d18c4cec4acd29a0dbcebf9b67f74c3f4543aa435d2ab42fcf488a4b698a`
- Plan body: `2cba86d248e20be7c50fbbb7d1f446c14f70017ee7389533295093e1ed105bdb`
- Design page object: `1f52795a44b70d345c1919621187c42e5a9b53ad`
- Resolved: B02, B03, B05, B06, B07, B08, S01, S02, and S03.
- Still blocked: B01, B04, B09, and B10. New: B11, `openSnapshot` had no main
  checkout for skills. S04 asked for test counts, and S05 for a repeatable
  manual check.
- All are accepted and corrected after this pass. No reviewer has confirmed
  these last corrections.
- Limits: static review. No build, test, or Pi session ran.
- Spec body after the last corrections:
  `c87090ae17b99187653a83146547c7c5f1d074642517c6770020e97a7fe690ad`
- Plan body after the last corrections:
  `23be95efe0a679ecf4954e785d6476488d0eb928043a06214b88860b4e779506`
- Design page object after the last corrections:
  `e47e3e650de2cb495bcd892ea7d65f243d3daf3e`
- Outcome: `blocked`. The maintainer decides about one more review.

### Second review

The maintainer said that the last corrections look good, and asked for a new
review. Same scope, reviewer, model, and base as above.

- Spec body: `c87090ae17b99187653a83146547c7c5f1d074642517c6770020e97a7fe690ad`
- Plan body: `23be95efe0a679ecf4954e785d6476488d0eb928043a06214b88860b4e779506`
- Design page object: `e47e3e650de2cb495bcd892ea7d65f243d3daf3e`
- Survey: B01, B04, B09, B10, B11, S04, and S05 are resolved. The module
  structure stays as it is.

| Finding                                                     | Disposition                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------- |
| B12 A resumed step can run before an old request is settled | Accepted: `advance` awaits the recovery of requests before any step |
| B13 A web question stays open after its step ended          | Accepted: a status record closes the question                       |
| B14 The page did not say that `step set` can reopen a run   | Accepted: added to the page                                         |
| S06 Unsent status of an ended run                           | Accepted: `advance` sends it first, with a crash test               |
| S07 Trusted authors in prompts                              | Accepted: passed to the engine                                      |
| S08 Skills are not in the copy                              | Accepted: added to the page                                         |

### Confirmation of the second review

- B12, B13, B14, S06, S07, and S08 are resolved. There are no new blockers.
- S09, one more path in the file list of the page: rejected. Plan Task 6 names
  `src/kernel/pi-rpc-protocol.ts` and its use, and the page already describes
  the change of the Web session.
- Limits: static review. No build, test, or Pi session ran.
- Final spec body:
  `a11762e909a514d7b7bec58f3a7b15ddfcfbd2133f9b47df158dc43673544bb0`
- Final plan body:
  `3806c508eed000369262fa051c404de45d5b7f4e8933cbf807315de00cc3400b`
- Final design page object: `c5dd49970b5e8a59a01c0fbafb061270e1ff5685`
- Outcome: `ready`.

### Glossary names after the second review

The maintainer asked for workflow-specific glossary terms: Workflow step,
Workflow step exit, Workflow guard, and Workflow step visit. The edit renames
terms, headings, and references, and says that the spec uses short forms. It
changes no behavior. The maintainer ruled that these renames need no new review.

- Final spec body:
  `45fdca622daf17cc2ea12c4ba87c8421e0240edcea2182dfe5867974f6fcc4dc`
- Final plan body:
  `1212613034dee632b33675e11c384011bf0a0e3d150a9a4fb5611eb560e0ab80`
- Final design page object: `406f323b9a84abff9e50934699781dcebb5af09e`
- Outcome: `ready`, by that ruling.
