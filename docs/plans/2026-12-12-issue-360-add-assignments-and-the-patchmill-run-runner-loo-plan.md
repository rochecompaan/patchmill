# Assignments and the `patchmill run` runner loop Implementation Plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill (Patchmill kernel run). Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** Add assignments, issue selection, and the assignment routes to the
control plane, and run `patchmill run --runner <name>` in control-plane mode
through a new control-plane Work source.

**Architecture:** The store owns every assignment transaction (SQL in
`assignment-store.ts`). HTTP routes in `api-assignments.ts` validate and call
it. The client returns typed results. A deep control-plane Work source behind
the existing Runner shell seam runs Loop steps 2 to 5. The state-tracking mode
object gives the Work source, the Triage gate, and the Event ledger of each
mode.

**Tech Stack:** TypeScript on Node 24 (`node:sqlite`, `node:http`, `node:test`),
no new dependencies.

**Spec:**
[`docs/specs/2026-12-12-issue-360-add-assignments-and-the-patchmill-run-runner-loo-design.md`](../specs/2026-12-12-issue-360-add-assignments-and-the-patchmill-run-runner-loo-design.md)

**Inputs:**

- The spec above, with its decisions 1 to 26 and its Visual explanation.
- Parent spec
  `docs/specs/2026-11-14-issue-356-patchmill-control-plane-prototype-design.md`
  on `origin/main` (read-only).
- Earlier slices: the #358 and #359 designs, and the #398 local runner design.
- No mockup: the web page does not change.

## Global Constraints

- One `active` assignment per issue (partial unique index). Capacity default 3,
  flag range 1 to 100.
- Every store write is one `BEGIN IMMEDIATE` transaction. No transaction waits
  on the network.
- IDs (`runner`, `requester`) follow the existing `id` rule: non-blank, at most
  200 characters (`MAX_ID_LENGTH`). `reason`: non-blank, at most 1000 characters
  (`MAX_REASON_LENGTH`). Runner names on the CLI: `^[A-Za-z0-9._-]{1,200}$`.
- New error codes `ownership-conflict` and `lifecycle-conflict`, both 409.
- `run.waitBackoff` default `{ initialSeconds: 60, maxSeconds: 900 }`, checked
  like `idleBackoff`.
- Label and local modes keep their behavior. Their existing tests stay
  unchanged, except type updates to fakes and the expected-text updates that
  each task lists under "Existing tests".
- No log line has a token, header, or event body.
- Documentation prose follows `.patchmill/skills/simple-english`.

## Review Focus

1. **A runner restarted mid-run** finds its `inProgress` assignment with a stale
   per-issue lock file. Expected: `acquireLock` replaces a dead owner's lock as
   today, the completion check does not delay it, and the run resumes. Test in
   Task 6 (`resumes an inProgress assignment after a restart` and
   `an open inProgress assignment is resumed in the same pass ...`).
2. **The hand-back retry after a lost response.** Expected: a second hand-back
   of an abandoned record returns the stored record and does not fetch again or
   append another `ready`. Test in Task 2 and Task 3.
3. **A paused assignment that is already running** when the operator pauses it.
   Expected: the run continues (until #363), and the next pass does not start it
   again. Test in Task 6 (`does not restart a paused assignment`).
4. **The confirm list fails after the lock is taken.** Expected: the lock is
   released and the pass throws, so the shell backs off. Test in Task 6.
5. **`patchmill run` in label mode with `PATCHMILL_RUNNER` set** in the
   environment of a shared shell. Expected: an error that names the variable.
   Test in Task 8.

---

### Task 1: Migration 3, protocol types, and error codes

**Files:**

- Modify: `src/control-plane/schema.ts`, `src/control-plane/protocol.ts`,
  `src/control-plane/store.ts` (`open` takes `maxAssignmentsPerRunner`)
- Test: `src/control-plane/store.test.ts`

**Interfaces:**

- Produces in `protocol.ts`:

```ts
export type AssignmentState = "active" | "completed" | "abandoned";
export type AssignmentMode = "unattended" | "interactive";
export type Assignment = {
  id: string;
  issue: number;
  runner: string;
  state: AssignmentState;
  mode: AssignmentMode;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  abandonedAt?: string;
  abandonedBy?: string;
  abandonReason?: string;
};
export type AssignmentRow = Assignment & {
  title: string;
  status: IssueRecord["status"];
  issueState: "open" | "closed";
};
export type NextAssignmentRequest = {
  repository: string;
  runner: string;
  mode: AssignmentMode;
};
export type NextAssignmentResponse =
  | { result: "assigned"; assignment: Assignment; issue: IssueRecord }
  | { result: "none" }
  | { result: "at-capacity" };
export type AssignmentsResponse = { assignments: AssignmentRow[] };
export type CompleteAssignmentRequest = { repository: string; runner: string };
export type AbandonAssignmentRequest = {
  repository: string;
  requester: string;
  reason: string;
  runner?: string;
};
export type PauseAssignmentRequest = { repository: string; requester: string };
export type AssignmentResponse = { assignment: Assignment };
export const DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER = 3;
```

- `ErrorCode` gains `"ownership-conflict"` and `"lifecycle-conflict"` (409).

- [ ] **Step 1:** Add to `store.test.ts`: `a new database has schema version 3`,
      and `a version 2 database migrates to 3 and keeps its status history`. The
      index itself is tested in Task 2
      (`two active assignments for one issue are impossible`).
- [ ] **Step 2:** Run `node --test src/control-plane/store.test.ts`. Expected:
      FAIL (schema version 2).
- [ ] **Step 3:** Append migration 3 from the spec's Store section to
      `MIGRATIONS`. Add the types and codes. `ControlPlaneStore.open` takes
      optional `maxAssignmentsPerRunner` (default
      `DEFAULT_MAX_ASSIGNMENTS_PER_RUNNER`).
- [ ] **Step 4:** Run the test and `npm run check:types`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(control-plane): add the assignments table`.

### Task 2: Assignment store operations and the ownership check

**Files:**

- Create: `src/control-plane/assignment-store.ts`,
  `src/control-plane/assignment-store.test.ts`
- Modify: `src/control-plane/store.ts`

**Interfaces:**

- Consumes: Task 1 types.
- Produces on `ControlPlaneStore` (each one transaction; SQL functions in
  `assignment-store.ts` take `db`, `now`, and input, like
  `triage-lock-store.ts`):

```ts
nextAssignment(input: { runner: string; mode: AssignmentMode }):
  | { kind: "assigned"; assignment: Assignment; issue: StoredIssue }
  | { kind: "none" } | { kind: "at-capacity" };
assignments(filter: { runner?: string }): AssignmentRow[];
completeAssignment(input: { id: string; runner: string }): AssignmentResult;
abandonAssignment(input: { id: string; requester: string; reason: string }): AssignmentResult;
handBack(input: { id: string; runner: string; reason: string; issue: Issue; dependencies?: DependencyRead }): AssignmentResult;
pauseAssignment(input: { id: string; requester: string }): AssignmentResult;
resumeAssignment(input: { id: string; requester: string }): AssignmentResult;
assignment(id: string): Assignment | undefined; // any state; a read only
type AssignmentResult =
  | { kind: "ok"; assignment: Assignment; changed: boolean }
  | { kind: "not-found" } | { kind: "ownership-conflict"; runner: string }
  | { kind: "lifecycle-conflict"; state: AssignmentState };
```

- `appendStatus` gains a result
  `{ kind: "ownership-conflict"; runner?: string }` when `write.runner` is set
  and that runner does not hold the issue's active assignment (spec decision
  10). `runner` names the other holder when one exists. Extend
  `StatusWriteResult`, and in the same task map it to 409 `ownership-conflict`
  in `api-server.ts`'s status route (it narrows the union before it reads
  `result.revision`, so `check:types` fails otherwise).
- `handBack` reuses the private upsert path of `replaceIssue` inside its own
  transaction. Refactor `replaceIssue`'s body into a private method that runs
  without its own transaction, and call it from both.

- [ ] **Step 1: Write the failing tests** in `assignment-store.test.ts`, on a
      temporary file, seeding issues through `applyDownload`/`replaceIssue` and
      statuses through `appendStatus`:
  - `two store instances on one file get different issues`: open two
    `ControlPlaneStore`s on one file, call `nextAssignment` on each for two
    runners; assert two distinct `issue` values and two committed rows.
    (`node:sqlite` is synchronous; Task 3 tests concurrent HTTP requests.)
  - `at-capacity counts unattended, interactive, and paused assignments` with
    `maxAssignmentsPerRunner: 2`.
  - `selection takes the oldest ready issue` and skips: an issue with an active
    assignment, a completed one, an open dependency, a dependency with
    `repository` not equal to this repository's `owner/repo`, dependency state
    `unknown`, `unreadable`, status `inProgress`, and a closed issue. Ties by
    `createdAt` go to the lower number.
  - `the assignment has the requested mode` and
    `next appends inProgress with the runner`.
  - `two active assignments for one issue are impossible` (direct SQL insert
    throws).
  - `complete is idempotent for the owner`,
    `complete by another runner is ownership-conflict`,
    `complete of an abandoned record is lifecycle-conflict`,
    `unknown id is not-found`.
  - `abandon appends ready with the reason and frees the issue for another runner`;
    `a second abandon returns the stored reason unchanged`;
    `abandon of a completed record is lifecycle-conflict`.
  - `hand-back by another runner is ownership-conflict and changes nothing`;
    `hand-back stores the fresh issue copy in the same transaction` (the new
    title and `closed` state are visible with the abandonment);
    `hand-back status change carries the runner`.
  - `pause and resume are idempotent and keep ownership`; both on a completed
    record are `lifecycle-conflict`.
  - `a status write from a non-owning runner fails without change`;
    `a status write with a runner and no active assignment fails` (after an
    operator abandonment); a write without `runner` is not checked.
  - `after an abandonment, the old runner's write with its old revision is ownership-conflict, not stale`
    (the order is `not-found` → repeated write ID → ownership → `stale`, spec
    decision 10); also as an API case in Task 3 (409 code `ownership-conflict`).
  - `assignment(id) reads an abandoned record`.
  - `assignments are ordered by runner and creation time` and
    `everything survives close and reopen`.
- [ ] **Step 2:** Run `node --test src/control-plane/assignment-store.test.ts`.
      Expected: FAIL (methods missing).
- [ ] **Step 3:** Implement. The repository's `owner/repo` for decision 7 comes
      from the key: the part after the host in
      `<provider>:<host>/<owner>/<repo>`, compared lowercased with the
      dependency's `repository`. Check how `IssueDependency.repository` is
      written in `src/host/types.ts` and match that format. Log each change
      after commit is the API's job (Task 3); the store returns `changed`.
- [ ] **Step 4:** Run the tests and `npm run check:types`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(control-plane): add assignment store operations`.

### Task 3: Assignment routes, hand-back download, and client

**Files:**

- Create: `src/control-plane/api-assignments.ts`,
  `src/control-plane/api-assignments.test.ts`
- Modify: `src/control-plane/api-server.ts`,
  `src/control-plane/issue-download.ts` (+ test), `src/control-plane/client.ts`
  (+ test), `test-support/fake-control-plane-client.ts`

**Interfaces:**

- `IssueDownload` gains
  `fetchIssue(n): Promise<{ issue: Issue; dependencies?: DependencyRead }>`,
  serialized like `syncIssue`, which becomes `fetchIssue` plus
  `store.replaceIssue`. Failures throw `DownloadError` as today.
- `ApiStore` adds the Task 2 methods. `startControlPlaneApi`'s `download` is
  `Pick<IssueDownload, "syncIssue" | "fetchIssue">`.
- `ControlPlaneClient` gains:

```ts
nextAssignment(input: { runner: string; mode: AssignmentMode }, options?): Promise<NextAssignmentResponse>;
assignments(filter: { runner?: string }, options?): Promise<AssignmentRow[]>;
completeAssignment(id: string, input: { runner: string }, options?): Promise<Assignment>;
abandonAssignment(id: string, input: { requester: string; reason: string; runner?: string }, options?): Promise<Assignment>;
pauseAssignment(id: string, input: { requester: string }, options?): Promise<Assignment>;
resumeAssignment(id: string, input: { requester: string }, options?): Promise<Assignment>;
```

Conflicts reject with `ControlPlaneError` kind `conflict` and the code.

- `FakeClient` implements them in memory with the same results, plus
  `assignmentsById` and a `handedBack` list.
- Type-only updates in the same task: the `download` fakes in
  `api-server.test.ts`, `api-triage-lock.test.ts`, and `client.test.ts` gain
  `fetchIssue`; the `ControlPlaneClient` object literal in
  `src/cli/commands/status/control-plane.test.ts` gains the six methods; the
  `failingStore` in `api-server.test.ts` gains the new `ApiStore` methods.
- The abandon route reads `store.assignment(id)` first. An abandoned record is
  returned at once, without a fetch. Only an active record owned by `runner`
  leads to `fetchIssue` and then `handBack`.

- [ ] **Step 1: Write the failing tests** in `api-assignments.test.ts`, with the
      real store on a temporary file and a fake download:
  - each route's 200 shape from the spec's API table;
  - 400 for: missing `runner`, bad `mode`, blank `reason`, a reason of 1001
    characters, a non-UUID `id`, `state=completed`;
  - 401 without a token on every assignment route;
  - 404 `not-found` for an unknown UUID; 409 `ownership-conflict` and
    `lifecycle-conflict` with the error shape `{ error: { code, message } }`;
  - repeat complete, abandon, pause, and resume answer 200 with the same record;
  - `hand-back fetches first`: a fake `fetchIssue` call happens before the store
    change; `a failed fetch is 502 and changes nothing`; a hand-back of an
    already abandoned record does not fetch;
  - `POST /v1/status/{n}` with another runner is 409 `ownership-conflict`.
  - `two next requests at once get different issues` (two HTTP requests released
    from one barrier).
  - 409 `repository-conflict` on `POST /v1/assignments/next` with another key.
  - Add one `issue-download.test.ts` case: `fetchIssue stores nothing`.
  - Add `client.test.ts` cases: each method's method, path, body, and typed
    result, and a 409 code passed through.
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3:** Implement the routes in `api-assignments.ts` (export
      `assignmentRoute(req, url, ctx)` returning `undefined` for other paths, as
      `api-triage-lock.ts` does) and log each change: `op`, `assignment`,
      `issue`, `runner`, `mode`, `requester`, `result`.
- [ ] **Step 4:** Run the tests and `npm run check:types`. Expected: PASS.
- [ ] **Step 5:** Commit
      `feat(control-plane): add assignment routes and client`.

### Task 4: `serve --max-assignments-per-runner`

**Files:**

- Modify: `src/cli/commands/serve/args.ts` (+ test),
  `src/cli/commands/serve/control-plane.ts` (+ test),
  `src/cli/commands/serve/main-modes.test.ts`

- [ ] **Step 1:** Tests: `parseServeArgs` accepts
      `--max-assignments-per-runner 5`, refuses `0`, `101`, `2.5`, and `x` with
      "--max-assignments-per-runner must be a whole number from 1 to 100."; a
      file-mode serve with the flag is refused like `--db`; `startControlPlane`
      passes the cap to the store (next with a cap of 1 gives `at-capacity` on
      the second call).
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Add the flag to `CONTROL_PLANE_FLAGS`,
      `ServeFlags.maxAssignmentsPerRunner`, the usage text, and pass it to
      `ControlPlaneStore.open`. Log it in the start line.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(serve): add --max-assignments-per-runner`.

### Task 5: Runner helpers — schedule, work check, completion

**Files:**

- Create: `src/kernel/runner/assignment-schedule.ts`,
  `src/kernel/runner/issue-work.ts`,
  `src/kernel/runner/assignment-completion.ts`, and a test for each
- Modify: `src/config/config.ts` (+ test): `run.waitBackoff`;
  `src/kernel/runner/backoff.ts`: `RunBackoffConfig` unchanged, export
  `BackoffDelay` as today
- Modify: `src/kernel/control-plane-workflow.ts` (+ test): optional `runner`

**Interfaces:**

```ts
// assignment-schedule.ts
export function assignmentSchedule(input: {
  delay: BackoffDelay;
  now: () => Date;
  random: () => number;
}): {
  due(id: string): boolean;
  later(id: string): number; // streak += 1; returns the ms set
  reset(id: string): void; // after progress
};
// issue-work.ts
export async function hasIssueWork(input: {
  runner: CommandRunner;
  repoRoot: string;
  issue: number;
}): Promise<boolean>;
// assignment-completion.ts
export type CompletionResult =
  | { kind: "completed" }
  | { kind: "waiting"; reason: string } // done or closed, not merged
  | { kind: "open" } // open inProgress, not merged: runnable this pass
  | { kind: "needs-info" }
  | { kind: "lock-held" }
  | { kind: "hand-back"; reason: string } // closed, no work started
  | { kind: "failed"; error: string }; // decision 26
export async function checkAssignmentCompletion(input: {
  config: PatchmillConfig;
  deps: RunOnceDeps;
  workflow: WorkflowState;
  client: Pick<ControlPlaneClient, "completeAssignment">;
  assignment: AssignmentRow;
  runnerName: string;
  acquireLock: typeof acquireLock;
  cleanup: typeof cleanupMergedIssue;
  reportedClosed: Set<number>;
  hasIssueWork: typeof hasIssueWork; // the Work source passes its own
  retro: (issue: number, end: RetroEnd) => Promise<void>;
  log: (line: string) => void;
  signal: AbortSignal;
}): Promise<CompletionResult>;
```

- `ControlPlaneWorkflowState` takes `runner?: string` and sends it with each
  `setStatus`, and `onConflict?: (error: ControlPlaneError) => void`, which it
  calls with the original error before it wraps a `conflict` as today.
- `hasIssueWork`: fetch `origin` with `KernelGit` (`src/kernel/git.ts`; failure
  → report and treat as work started, the conservative answer), then true when a
  local branch, a remote branch (`KernelGit.remoteBranches`), or a
  `git worktree list --porcelain` entry has a branch that
  `isIssueBranch(n, branch)` (`src/kernel/names.ts`) accepts. Do not write new
  branch-name parsing. Take `git: KernelGit` in its input instead of a raw
  runner if that fits the existing `KernelGit` methods.
- `checkAssignmentCompletion`: lock without waiting (`LockHeldError` →
  `lock-held`); read the issue through `workflow`; `collectFacts`; a merged pull
  request that closes the issue →
  `cleanup({ ...services, issue, branch: facts.branch, lock })`; `cleaned` →
  `retro(issue, { kind: "merged", pullRequest })` when `result.merged` and the
  signal has not fired (log a Retro failure, as the sweep does), then
  `completeAssignment` → `completed`; when the signal has fired, return
  `waiting` without `completeAssignment`; `kept`/`skipped` → `waiting` with the
  warnings logged; an open issue with status `inProgress` or `ready` that is not
  merged → `open`; status `done` and not `isReviewWait` and not merged →
  `workflow.setStatus(n, { status: "needsInfo", summary })` with the spec's
  decision 21 text → `needs-info`; closed without a merge and no work started
  (`hasIssueWork` false) → `hand-back` (the Work source abandons with `runner`,
  spec decision 20); closed without a merge with work started → log once per
  `reportedClosed` → `waiting`. `ambiguous-branches`, or a thrown error that is
  not a `ControlPlaneError` conflict → `failed` with the message (decision 26).
  A conflict from the backend arrives as a plain error; the Work source checks
  its conflict record after each check and ends the pass as `fatal` when
  `ownership-conflict` or `repository-conflict` is there, before it looks at the
  result. A direct `ControlPlaneError` conflict (from `completeAssignment`) is
  rethrown. Release the lock in `finally`.

- [ ] **Step 1: Write the failing tests:**
  - schedule: `later` doubles to the cap with jitter from the injected random
    (`random = () => 0` gives half the base); `due` follows the injected clock;
    `reset` clears the streak.
  - issue-work (git fixture from `test-support/git-fixture.ts`): no refs →
    false; a local `agent/issue-7-x` → true; a pushed branch only → true; a
    worktree → true; `agent/issue-70` does not count for issue 7.
  - completion: `a stop after cleanup does not complete`;
  - completion (merged-cleanup fixture and fakes): `cleaned completes` and
    `the Retro runs before completeAssignment`;
    `an open inProgress issue is open`; `skipped and kept do not complete`;
    `a held lock is lock-held`; `done without proof records needsInfo`;
    `a closed issue without a merge is reported once`;
    `completes after a sweep already removed the worktree`.
  - config: `run.waitBackoff` default and validation messages, as for
    `idleBackoff`.
  - backend: `setStatus sends the runner name`;
    `onConflict receives the original ControlPlaneError`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit
      `feat(kernel): add assignment completion and work checks`.

### Task 6: The control-plane Work source

**Files:**

- Create: `src/kernel/runner/control-plane-work-source.ts`,
  `src/kernel/runner/control-plane-work-source.test.ts`

**Interfaces:**

- Consumes: Tasks 3 and 5.
- Produces: `controlPlaneWorkSource(input): WorkSource` with the spec's input
  type (`config`, `deps`, `runOneIssue`, `client`, `runnerName`, `backoff`,
  `random`, `sleep`, optional `acquireLock`, `cleanup`, `hasIssueWork`,
  `retro`). The default `retro` is `runUnattendedRetro`, as `runOneIssue` binds
  it. The completion check is not injectable: tests use the real one.
- Each Run attempt builds
  `new ControlPlaneWorkflowState({ client, host: deps.host, runner: runnerName, outages: { kind: "wait", signal, sleep, random } })`.
  Completion checks use a backend with `outages: { kind: "fail" }` and
  `runner: runnerName`. Both backends pass `onConflict`, which records the error
  code for the pass.

- [ ] **Step 1: Write the failing tests** with `FakeClient`, a fake
      `runOneIssue` that records `{ issue, heldLock }`, and fakes for lock,
      cleanup, work check, and Retro (the completion check is real):
  - `completion checks run before the next issue`;
  - `asks for the next issue only when no own assignment is runnable` (a `ready`
    own assignment runs, and `nextAssignment` is not called);
  - `runs the oldest runnable own assignment first`;
  - `takes the lock before it confirms` (call order lock → `assignments`);
    `a held lock skips the issue and schedules a re-check`;
  - `does not start paused or interactive assignments`, and
    `does not restart a paused assignment` after an operator pause;
  - `confirm fails: releases the lock and throws`;
  - `refused with no work started hands back with the reason, and the pass is idle`;
    `with work started, keeps it and re-checks later`;
    `a hand-back reason of 5000 characters is cut to 1000`;
  - `a run waits through a control-plane outage`: the fake `runOneIssue` calls
    `deps.workflow.issue(n)` while `FakeClient.failures` holds one `transport`
    error; the call resolves after a retry, and the injected `sleep` was called
    (spec decision 18, parent Runner tests);
  - `a failed completion check waits and the pass goes on`: one assignment's
    facts are `ambiguous-branches` (two implementation branches in the git
    fixture); another own `ready` assignment still starts in the same pass, and
    the failed one has a re-check time;
  - `a closed issue with no work started is handed back by the completion check`
    with the reason `Issue #N closed before work started.`;
    `a stop skips the completion check's hand-back`;
    `a failed completion hand-back (502) waits and the pass goes on`;
  - `a repository-conflict from the list, next, or complete is fatal`;
  - `claimed-elsewhere is fatal and keeps the assignment`;
    `ownership-conflict and repository-conflict are fatal`;
  - `a publication error throws`; `stopped inProgress schedules a re-check`;
  - `none and at-capacity are idle`;
  - `resumes an inProgress assignment after a restart` (a new Work source, the
    same `FakeClient`);
  - `a stop never abandons or completes` (abort during the run; no
    `abandonAssignment` or `completeAssignment` calls);
    `a stop before the claim does not hand back` (the fake aborts and returns
    `no-work`, and again `refused` with an AbortError reason);
  - `a conflict that the run's backend reports is fatal` (the fake calls the
    backend's `setStatus`, `FakeClient` answers 409 `ownership-conflict`, and
    the fake returns `stopped`);
  - `an open inProgress assignment is resumed in the same pass as its completion check`,
    with no re-check time set;
  - `completes an interactive assignment whose console exited` and
    `completes an inProgress assignment whose done write failed` (merged pull
    request, `cleaned`);
  - `a conflict in the completion check's backend is fatal at once`: two
    assignments; the first check's `needsInfo` write gets 409
    `ownership-conflict`; the pass is `fatal`, and the second `ready` assignment
    is not started and `nextAssignment` is not called;
    `an open inProgress interactive or paused assignment gets a re-check time`;
  - `needsInfo and done assignments count toward capacity`: with a cap of 2 and
    both held, `nextAssignment` answers `at-capacity`;
  - `one pass runs at most one Run attempt`;
  - `passes the held lock and the issue to runOneIssue`, and the run's backend
    sends the runner name.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the pass from the spec's Control-plane Work source
      section and outcome table. Keep the file under 300 lines; the helpers from
      Task 5 carry the rest.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(kernel): add the control-plane Work source`.

### Task 7: Mode answers

**Files:**

- Existing tests: `src/kernel/state-tracking-mode.test.ts` (the control-plane
  `run` refusal and "rejects until #491" cases) and
  `src/cli/commands/control-plane-refusals.test.ts` (the "(#360)" texts) change
  their expectations in this task. Run both files in Step 4.
- Modify: `src/kernel/state-tracking-mode.ts` (+ test),
  `src/kernel/runner/local-work-source.ts` (input type only)
- Create: `src/kernel/runner/no-triage-gate.ts` (one exported constant gate)

**Interfaces:**

- `run` answer as in the spec's State-tracking mode section, with
  `WorkSourceInput = LocalWorkSourceInput & { runnerName?: string; env: NodeJS.ProcessEnv; random(): number; sleep(ms: number, signal: AbortSignal): Promise<void> }`.
- `openEventLedger` returns `Promise<EventLedger | undefined>`; the
  control-plane mode resolves `undefined`.
- Control-plane refusal texts: `release` → "patchmill release does not work in
  control-plane mode. Use patchmill control-plane abandon.", `runOnce` →
  "patchmill run-once without --interactive does not work in control-plane mode.
  Use patchmill run."

- [ ] **Step 1:** Tests in `state-tracking-mode.test.ts`: each mode's
      `needsRunnerName`; control-plane `createTriageGate` never grants; label
      and local gates grant at first call; control-plane ledger is `undefined`;
      the two refusal texts; label and local modes never create a control-plane
      client.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run with `npm run check:types`. Expected: PASS.
- [ ] **Step 5:** Commit
      `feat(kernel): let control-plane mode run patchmill run`.

### Task 8: `patchmill run --runner`

**Files:**

- Modify: `src/cli/commands/run/main.ts` (+ test)
- Existing tests: `src/cli/commands/run/main.test.ts` expects
  `Unknown argument: --runner` in label mode and has a control-plane refusal
  case. Change them to the new label-mode error and the control-plane start.

- [ ] **Step 1:** Tests in `run/main.test.ts`:
  - control-plane mode without a name exits 1 with
    `patchmill run needs a runner name: use --runner <name> or PATCHMILL_RUNNER.`;
  - `--runner` wins over `PATCHMILL_RUNNER`; the start line includes
    `runner local-0`;
  - an invalid name (`a b`) exits 1;
  - label mode with `--runner` exits 1 with "--runner works only in
    control-plane mode."; label mode with `PATCHMILL_RUNNER` exits 1 with
    "PATCHMILL_RUNNER works only in control-plane mode.";
  - control-plane mode opens no ledger and still releases the Lifetime lock;
  - the injected mode's `createTriageGate` and `createWorkSource` receive the
    runner name.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Parse `--runner <name>` and `PATCHMILL_RUNNER` (from an
      injectable `env` option), use the mode's triage gate, and skip the ledger
      when it is `undefined`. Update `HELP` to
      `Usage: patchmill run [--runner <name>]`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(cli): add --runner to patchmill run`.

### Task 9: `patchmill control-plane list`, `abandon`, `pause`, `resume`

**Files:**

- Modify: `src/cli/commands/control-plane/main.ts` (+ test)
- Create: `src/cli/commands/control-plane/assignments.ts` (parsing and printing
  of the four subcommands), if `main.ts` would pass 200 lines

- [ ] **Step 1:** Tests with a fake client:
  - `list` prints one line per row in the spec's format, and
    `No active assignments.` for none;
  - `abandon --assignment <id> --reason <text>` sends the OS user name as
    `requester` and no `runner`, and prints
    `Abandoned assignment <id> for issue #<n>. The issue is ready again.` and
    `If a runner is still running issue #<n>, it stops at its next status write. Stop it first to avoid that.`;
  - `pause` and `resume` print `Paused assignment <id> (issue #<n>).` and
    `Resumed assignment <id> (issue #<n>).`;
  - missing `--assignment`, missing or blank `--reason`, and unknown subcommands
    exit 1 with the usage;
  - a `conflict` from the client exits 1 with its message;
  - label mode refuses with `CONTROL_PLANE_ONLY`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. The usage lists all five subcommands, with
      `triage release` unchanged.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit
      `feat(cli): add control-plane list, abandon, pause, and resume`.

### Task 10: Smoke test

**Files:**

- Create: `scripts/smoke-control-plane.ts`
- Modify: `package.json`
  (`"smoke:control-plane": "node scripts/smoke-control-plane.ts"`)
- `tsconfig.quality.json` already includes `scripts/**/*.ts`, so
  `npm run check:types` covers the script. ESLint's `lint:ts` does not cover
  `scripts/`; leave that as it is.

The script follows the spec's decision 2. It uses `createGitFixture`,
`FakeHost`, `writeFakeHostState`, and `fake-pi.mjs` from `test-support/`, opens
the store on a temporary file with `maxAssignmentsPerRunner: 2`, starts the API
on a free port, and builds two `createControlPlaneClient` clients and two
`controlPlaneWorkSource`s (runners `smoke-a` and `smoke-b`) over two clones of
one bare remote. It drives passes directly; it does not use the Runner shell's
sleeps. The control plane's `createIssueDownload` reads the `FakeHost`, and the
script calls `poll()` where a step needs fresh data. The API gets that download.
Each step asserts store rows through the API. The steps keep the parent's
numbers:

- **Step 1:** Both runners call `pass` at once. Two different issues are
  assigned.
- **Step 2:** `smoke-a` reaches 2 assignments and gets `at-capacity`.
- **Step 3:** An issue is closed in `FakeHost` after the last poll; the runner
  that gets it hands it back, and selection does not assign it again.
- **Step 4:** `smoke-a`'s Work source is replaced. The new one resumes its
  assignments.
- **Step 5:** The API and store close and reopen on the same file. Every
  assignment and status history is equal before and after.
- **Step 6:** A run stops with `needsInfo`. The assignment stays. A trusted
  reply is added in `FakeHost`, the poll runs, and `runTriage` (as
  `patchmill triage` does, under `holdTriageLock`, with the fake Pi triage
  script) makes it `ready`. The same runner resumes it before it calls
  `nextAssignment`.
- **Step 7:** The pull request is merged in the bare remote and `FakeHost`. The
  next pass cleans up and completes, and the runner gets a new issue.
- **Step 8:** An operator abandons one of `smoke-b`'s assignments through the
  client. `smoke-a` gets it and resumes from the pushed branch.
- **Step 10:** A paused assignment is not started; after resume it runs.
- **Step 11:** Neither clone has `.patchmill/state/`.

Use bullets with explicit labels, not an ordered list: Prettier renumbers
ordered lists.

- [ ] **Step 1:** Write the script with numbered `assert` blocks and one
      `console.log("smoke:control-plane ok")` at the end. Clean up temporary
      directories in `finally`.
- [ ] **Step 2:** Run `npm run smoke:control-plane`. Expected:
      `smoke:control-plane ok`. Fix product code where a step fails; do not
      weaken an assertion.
- [ ] **Step 3:** Commit
      `test(control-plane): add the control-plane smoke test`.

### Task 11: Documentation

**Files:**

- Modify: `README.md`, `site/src/content/docs/using-patchmill/run.md`,
  `site/src/content/docs/getting-started/configuration.md`,
  `site/src/content/docs/reference/configuration-example.md`, and the `serve`
  page under `site/src/content/docs/` if it lists flags

- [ ] **Step 1:** Document control-plane mode: `serve` with its flags including
      `--max-assignments-per-runner`, `run --runner`, `PATCHMILL_RUNNER`, the
      `control-plane` subcommands, that triage runs with `patchmill triage`
      until the runner's triage lane exists, `run.waitBackoff`, and spec
      decision 24 (stop a runner before you abandon the issue it is running),
      and decision 25 (control-plane runners do not resolve merge conflicts yet;
      a person resolves them or abandons the assignment). Follow
      `simple-english`.
- [ ] **Step 2:** Verify with `npm run lint` (Prettier covers Markdown) and
      `npm run site:build`. Expected: PASS.
- [ ] **Step 3:** Commit `docs: document control-plane mode runners`.

### Task 12: Final verification

- [ ] Run `devenv shell -- npm test`, `devenv shell -- npm run lint`,
      `devenv shell -- npm run build`,
      `devenv shell -- npm run smoke:control-plane`. Expected: all pass. If
      `package-lock.json` changed, also run `nix build`.

## Verification choice

Automated tests cover every behavior in the spec's Testing section. Docs, config
defaults, and `package.json` are checked with lint, build, and direct
inspection, not with tests.

## Visual explanation

Task order and dependencies:

```mermaid
flowchart LR
  T1[1 schema + types] --> T2[2 store ops]
  T2 --> T3[3 routes + client]
  T2 --> T4[4 serve flag]
  T3 --> T5[5 runner helpers]
  T5 --> T6[6 Work source]
  T6 --> T7[7 mode answers]
  T7 --> T8[8 run --runner]
  T3 --> T9[9 control-plane commands]
  T8 --> T10[10 smoke]
  T9 --> T10
  T4 --> T10
  T10 --> T11[11 docs]
  T11 --> T12[12 verify]
```

```text
Ownership by module
control-plane/   Tasks 1-4  (store owns transactions; API validates; client types)
kernel/runner/   Tasks 5-6  (Work source owns the pass; helpers own one check each)
kernel/mode      Task 7     (mode answers every mode-dependent question)
cli/             Tasks 8-9
scripts/, docs   Tasks 10-11
```

## Planning review

### Review 1 (combined: spec and plan)

- Scope: the spec and the plan
  `docs/plans/2026-12-12-issue-360-add-assignments-and-the-patchmill-run-runner-loo-plan.md`,
  and the `GLOSSARY.md` change. Input: the parent spec on `origin/main`.
- Reviewer: `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking `high`.
  Base revision `e6ba10b`.
- Reviewed body SHA-256: spec
  `47e6d71345e57e897fc4993d41b67b58e429810433e8ea08c040e96aa7ef0138`, plan
  `1b752c149d682e8d710edaff06910fc4f91908e40bef3af68061661781dda296`.
- Survey: Runner shell and Work source seam, the mode object, `runOneIssue` with
  an explicit issue and a held lock, the store, API, download, and cleanup
  modules, and their test fakes.
- Findings, all **accepted**:
  - S1 (blocker): a stop could hand back an assignment. The outcome table now
    checks the stop signal first.
  - S2 (blocker): the completion check's backoff starved `inProgress`
    assignments. An open, unmerged one now goes on to step 3 in the same pass.
  - S3 (blocker): an ownership conflict inside a run could not be fatal.
    Decision 18 adds `onConflict`. Decision 10 makes the status check strict.
  - S4: the Retro on a merge (decision 23). S5: abandoning a running assignment
    (decision 24). S6: glossary wording. S7: the completion backend sends the
    runner. S8: the API logs.
  - P1 to P6: the type-check order in Task 2, type-only fake updates,
    `assignment(id)`, a real completion check in Work source tests, more tests,
    and smoke numbering and wiring.
- Confirmation (after commit `82105df`, spec body
  `09db0e516179d9f340982afdc65f58992dccba4e9e0e45fa7581b2f1df75c3f4`, plan body
  `7908e22f4cc1a687a017f2c1ced3cb79e56c58c1833803793587d4d3925a084d`): every
  finding above is resolved. One new blocker, N1: the order of the ownership and
  revision checks. Suggestions N2 to N5: the store table and decision 11
  wording, conflicts in the completion check, a re-check of assignments that
  cannot start, and no completion after a stop.
- Corrections after the confirmation, all **accepted**: N1 (decision 10 and a
  store and API test fix the order), and N2 to N5.
- Inspection limits: documents only. No test suite ran.
- Outcome: `blocked`. The N1 correction has had no confirmation within this
  review's bound.

### Review 2 (combined: spec and plan)

- Requested by the maintainer after Review 1 ended `blocked`.
- Reviewer: `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking `high`.
  Base revision `e6ba10b`, documents at `bf5d352`.
- Reviewed body SHA-256: spec
  `b2a0d5efe6215972a5f553d061368895c3e5f2a6cd7e398f63b4f8a77ffbcd99`, plan
  `5d338cb2fe84fd0603cb6a64610f91c1eae7a807d1da7bca7b54078ea35535c1`.
- Review 1's N1 correction (the order of the status checks) is confirmed.
- Findings, all **accepted**:
  - B1 (blocker): no rule for a failed completion check. Decision 26.
  - B2 (blocker): Conflict resolution never runs in control-plane mode. The
    maintainer chose to defer it to a follow-up issue. Decision 25.
  - B3 (blocker): no test that a run waits through an outage. Task 6 test.
  - S1 to S9: a closed issue with no work started is handed back; conflicts from
    any client call are fatal; a hand-back is `idle` and its reason is cut to
    1000 characters; `isIssueBranch` for the work check; the glossary Control
    plane entry; the existing tests that change; smoke step labels; the decision
    count; the flowchart paths.
- Confirmation (after commit `c4350a1`, spec body
  `91b18acf10d69b3b712aab6c8fc1564549c0fc92d0b5ce624b5f2968cdfa2d56`, plan body
  `b02eebc35d7f51274917cd320e137020135ab5f7eef93c386879cb0527cc946a`): every
  finding above is resolved. One new blocker, N1: a conflict in the completion
  check's own status write became `failed`, so the pass went on. Suggestions N2
  to N5: `hasIssueWork` in the check's input, the hand-back reason text, the
  stop and failure rules for the check's hand-back, and a misplaced test line.
- Corrections after the confirmation, all **accepted**: N1 (decision 26 makes a
  recorded conflict end the pass at once, with a two-assignment test), and N2 to
  N5.
- Inspection limits: documents and source only. No test suite ran.
- Maintainer-requested confirmation (after commit `0435309`): N1 to N5 are
  resolved, no new blocker. Two wording suggestions (decision 15 names only a
  run's hand-back; the flowchart shows a recorded conflict as fatal) are
  **accepted**.
- Outcome: `ready`.
