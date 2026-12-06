# Leased triage lock in the control plane: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Add the leased triage lock to the control plane, make
`patchmill triage` hold it in control-plane mode, add
`patchmill control-plane triage release`, and reject dependency loops in triage
in every mode.

**Architecture:** The control-plane store owns the lock row and its lease in
SQLite. The API exposes three lock routes, and the client wraps them. A new
triage lock holder takes, renews, and releases the lock for one caller.
`patchmill triage` uses the holder. `runTriage` gets a dependency loop check.

**Tech stack:** TypeScript on Node 24, `node:sqlite`, `node:http`, `node:test`.

**Spec:**
`docs/specs/2026-12-06-issue-359-add-the-leased-triage-lock-to-the-control-plane-design.md`

**Inputs:**

- Parent spec, read-only:
  `docs/specs/2026-11-14-issue-356-patchmill-control-plane-prototype-design.md`
  on `origin/main`. Sections Triage, Control-plane protocol > Triage lock,
  Commands in control-plane mode, and Testing.
- Earlier slice:
  `docs/specs/2026-12-04-issue-358-add-the-control-plane-store-issue-copy-and-workf-design.md`.
- The spec's `## Visual explanation` (inline Mermaid and text). The spec has no
  HTML companion and no spec explainer; the maintainer declined the explainer.

**Execution:** inline, with the sibling `executing-plans` skill.

## Global constraints

- The lease is 10 minutes (`600_000` ms). The holder renews every 60 s (`60_000`
  ms).
- New error code `lock-conflict`, HTTP 409.
- `lockId`, `holder`, `requester`: non-blank strings of at most 200 characters
  (`MAX_ID_LENGTH`). `reason`: non-blank, at most 1000 characters.
- Exact output texts:
  - busy: `Triage is running: <holder> holds the triage lock since <time>.`
  - lost: `Triage stopped: the triage lock was lost.`
  - loop warning:
    `Issue #<X>: blocker #<B> would close a dependency loop; skipping.` (through
    the existing `warn`, which adds the `Warning:` prefix)
  - forced release: `Released the triage lock held by <holder>. Triage is due.`
  - free lock: `No one holds the triage lock.`
  - mode refusal:
    `patchmill control-plane requires workflow.stateTracking "control-plane".`
- The caller's name is `os.userInfo().username`, or `operator` when it throws or
  is blank.
- Logs never contain the lock ID, the token, or a request body.
- Label mode and local state mode do not change, except the dependency loop
  check (spec decision 4).
- `package.json` does not change.

## Review focus

1. **A lease that ends while nobody asks.** The lease is checked only at the
   next lock request. Test: after the lease ends, the first take by another
   caller returns `held` and logs `expired` before `taken` (Task 2).
2. **Ctrl-C during triage.** The release must still run, with `finished` false.
   Test: abort the signal during a fake `runTriage`; expect one release with
   `finished: false` (Task 6).
3. **A dependency graph with a cycle that does not include the issue.** The walk
   must end. Test: #B → #C → #B, issue #X; expect `false` and each issue read
   once (Task 4).
4. **A renewal refused while no write is pending.** The Pi session must stop,
   not only the next write. Test: the holder's signal aborts on the next renewal
   tick (Task 5), and `patchmill triage` passes a joined signal to `runTriage`
   (Task 6).
5. **A release body with both forms.** Test: `lockId` with `force: true` is 400
   (Task 2).

---

### Task 1: Store lock operations and migration 2

**Files:**

- Modify: `src/control-plane/schema.ts` (append migration 2)
- Create: `src/control-plane/triage-lock-store.ts`
- Modify: `src/control-plane/store.ts` (`open` option, five methods)
- Test: `src/control-plane/triage-lock-store.test.ts`
- Modify tests: `src/control-plane/store.test.ts` and
  `src/cli/commands/serve/control-plane.test.ts` (assert schema version 2)

**Interfaces:**

- Produces, on `ControlPlaneStore`:
  - `static open({ path, repository, now, triageLeaseMs? })`, default
    `TRIAGE_LEASE_MS = 600_000` (exported from `triage-lock-store.ts`).
  - `takeTriageLock({ lockId, holder, requireDue }): TakeResult`, where
    `TakeResult = ({ kind: "held"; holder; since; leaseEndsAt } | { kind: "busy"; holder; since } | { kind: "none" }) & { expired?: { holder } }`.
  - `renewTriageLock({ lockId }): ({ kind: "renewed"; leaseEndsAt } | { kind: "lost" }) & { expired? }`
  - `releaseTriageLock({ lockId, finished }): ({ kind: "released"; holder } | { kind: "lost" }) & { expired? }`
  - `forceReleaseTriageLock(): ({ kind: "released"; holder } | { kind: "free" }) & { expired? }`
  - `triageLock(): { holder; since; leaseEndsAt } | undefined`
  - Times are ISO strings from the store's `now`.
  - Every result of the four write operations also has `dueSet: boolean`: true
    when the operation changed the due flag from clear to set (an ended lease,
    an unfinished release, or a forced release).

- [ ] **Step 1: Write the failing tests** in
      `src/control-plane/triage-lock-store.test.ts`, on a temporary database
      with a mutable injected clock:
  - `take without due and requireDue true is none`; with `requireDue: false` it
    is `held`, and `triageDue()` stays false.
  - `a poll with changes makes triage due, and a take clears it`: apply a
    download batch with a new issue through `store.applyDownload`, then take →
    `held`, `triageDue() === false`.
  - `a second lock ID is busy` with the first holder and `since`.
  - `a retried take extends the lease`: advance 5 min, take with the same ID →
    `held`, `leaseEndsAt` = now + 10 min.
  - `renew extends the lease`; `renew with another ID is lost`.
  - `an ended lease frees the lock and sets due`: advance 10 min exactly; a take
    by another ID → `held` with `expired.holder` equal to the first holder;
    `renew` by the first ID → `lost`.
  - `dueSet is true only when the flag changes from clear to set`: an unfinished
    release while already due has `dueSet: false`.
  - `release finished false sets due`;
    `release finished true keeps a due flag set during the hold`;
    `release with an old ID is lost`.
  - `forced release sets due and reports the holder`; on a free lock it is
    `free` and `triageDue()` does not change.
  - `the lock survives reopening`: close, open the same file, `triageLock()` is
    the same.
  - `a version 1 database migrates to version 2` with the lock free and the due
    flag kept.
- [ ] **Step 2:** Run
      `devenv shell -- node --test src/control-plane/triage-lock-store.test.ts`.
      Expected: FAIL.
- [ ] **Step 3:** Append migration 2 to `MIGRATIONS`:
      `ALTER TABLE triage_lock ADD COLUMN` `lock_id TEXT`, `holder TEXT`,
      `taken_at TEXT`, `lease_ends_at TEXT`. In `triage-lock-store.ts`, write
      the five operations as functions of `(db, now, leaseMs, input)`. Each
      first calls `endExpiredLease(db, now)`, which clears the four columns and
      sets `due = 1` when `lease_ends_at <= now`. The store methods wrap each
      call in its private `write` transaction, except `triageLock()`, which only
      reads and reports a lease that ended as `undefined`.
- [ ] **Step 4:** Change the schema version assertions in
      `src/control-plane/store.test.ts` and
      `src/cli/commands/serve/control-plane.test.ts` from 1 to 2. Run the same
      command, then
      `devenv shell -- node --test src/control-plane/store.test.ts src/cli/commands/serve/control-plane.test.ts`.
      Expected: PASS.
- [ ] **Step 5:** Commit: `feat(control-plane): store the leased triage lock`.

### Task 2: Lock routes, protocol types, and log lines

**Files:**

- Modify: `src/control-plane/protocol.ts`
- Create: `src/control-plane/api-errors.ts`,
  `src/control-plane/api-triage-lock.ts`
- Modify: `src/control-plane/api-server.ts`, `src/control-plane/log.ts`
- Test: `src/control-plane/api-triage-lock.test.ts`
- Modify tests: `src/control-plane/api-server.test.ts` (add the five lock
  methods to `failingStore()` as `fail` stubs, because `ApiStore` grows)

**Interfaces:**

- Consumes: Task 1's store methods.
- Produces in `protocol.ts`: `ErrorCode` gains `"lock-conflict"` (409);
  `MAX_REASON_LENGTH = 1000`; request types `TriageLockTakeRequest`,
  `TriageLockRenewRequest`, `TriageLockReleaseRequest`,
  `TriageLockForceReleaseRequest`; answers
  `TriageLockTakeResponse = { result: "held"; since; leaseEndsAt } | { result: "busy"; holder; since } | { result: "none" }`,
  `TriageLockRenewResponse = { leaseEndsAt }`,
  `TriageLockReleaseResponse = { result: "released"; holder?: string } | { result: "free" }`.
- Produces in `api-triage-lock.ts`: `triageLockRoute(path, body, store, log)`
  returning `{ status, body }` or `undefined` when the path is not a lock route.
  `api-server.ts` calls it for POST paths under `/v1/triage/lock` after the
  token and repository checks. `ApiStore` gains the five store methods.
- Produces in `log.ts`: op `"triage-lock"`.

- [ ] **Step 1: Write the failing tests** in `api-triage-lock.test.ts`, with
      `startControlPlaneApi` on a temporary store and an injected clock:
  - `two takes at once give one held and one busy`: send both requests with
    `Promise.all`; assert one of each and that `store.triageLock().holder` is
    the `held` caller.
  - `take answers none, held, and busy` per `requireDue` and the due flag;
    `requireDue` defaults to true.
  - `renew and release with an old lock ID are 409 lock-conflict` with the error
    shape `{ error: { code: "lock-conflict", message } }`.
  - `forced release requires a reason` (blank → 400) and answers `released` with
    the holder, or `free`.
  - `a release body with lockId and force is 400`; neither form is 400.
  - `holder over 200 characters is 400`; `reason` over 1000 is 400; `finished`
    that is not a boolean is 400.
  - `lock routes need the token`: 401 without it.
  - `lock changes are logged without the lock ID`: capture log entries; expect
    `taken`, `expired` then `taken`, `released` with `finished`, `forced` with
    `requester` and `reason`, exactly one `warn` line (op `request`) with
    `code: "lock-conflict"` for a refused renewal, and a `due` line exactly when
    a store result has `dueSet`. No entry contains the lock ID string.
- [ ] **Step 2:** Run
      `devenv shell -- node --test src/control-plane/api-triage-lock.test.ts`.
      Expected: FAIL.
- [ ] **Step 3:** Move `ApiError`, `invalid`, and `id` from `api-server.ts` to
      `api-errors.ts`, and import them in both API files. Implement the routes
      in `api-triage-lock.ts`. Map `lost` to
      `ApiError("lock-conflict", "The triage lock is not held by this lock ID.")`.
- [ ] **Step 4:** Run the test, then
      `devenv shell -- node --test src/control-plane/api-server.test.ts`, then
      `devenv shell -- npm run check:types`. Expected: PASS, and no type errors.
      The `request` op's existing `warn` line logs a refused renewal; the lock
      route adds no second line.
- [ ] **Step 5:** Commit: `feat(control-plane): add the triage lock routes`.

### Task 3: Client methods

**Files:**

- Modify: `src/control-plane/client.ts`
- Test: `src/control-plane/client.test.ts`
- Modify tests: `src/kernel/control-plane-workflow.test.ts` (`FakeClient`) and
  `src/cli/commands/status/control-plane.test.ts` (its `ControlPlaneClient`
  object): add the four lock methods as stubs that throw

**Interfaces:**

- Consumes: Task 2's types.
- Produces:
  `export type TriageLockClient = Pick<ControlPlaneClient, "takeTriageLock" | "renewTriageLock" | "releaseTriageLock">`,
  and on `ControlPlaneClient` and `connectControlPlane`:
  - `takeTriageLock({ lockId, holder, requireDue }, options?): Promise<TriageLockTakeResponse>`
  - `renewTriageLock({ lockId }, options?): Promise<TriageLockRenewResponse>`
  - `releaseTriageLock({ lockId, finished }, options?): Promise<TriageLockReleaseResponse>`
  - `forceReleaseTriageLock({ requester, reason }, options?): Promise<TriageLockReleaseResponse>`

- [ ] **Step 1: Write the failing tests** with a fake `fetch`: each method posts
      to its route with the repository key and its fields; a 409 with code
      `lock-conflict` rejects with `kind: "conflict"` and
      `code: "lock-conflict"`; `connectControlPlane` delegates all four.
- [ ] **Step 2:** Run
      `devenv shell -- node --test src/control-plane/client.test.ts`. Expected:
      FAIL.
- [ ] **Step 3:** Add the four methods to both clients, and the stubs to the two
      test fakes.
- [ ] **Step 4:** Run the test, then `devenv shell -- npm run check:types`.
      Expected: PASS, and no type errors.
- [ ] **Step 5:** Commit: `feat(control-plane): add triage lock client calls`.

### Task 4: Dependency loop check in `runTriage`

**Files:**

- Create: `src/kernel/dependency-loop.ts`
- Modify: `src/kernel/triage.ts`
- Test: `src/kernel/dependency-loop.test.ts`, `src/kernel/triage.test.ts`
- Create: `test-support/fake-control-plane-client.ts` (the `FakeClient` class
  moved from `src/kernel/control-plane-workflow.test.ts`, which then imports it)

**Interfaces:**

- Produces:
  `closesDependencyLoop({ issue, blocker, repository, listDependencies }): Promise<boolean>`;
  `repository` is `"owner/repo"`.

- [ ] **Step 1: Write the failing tests** in `dependency-loop.test.ts`, with an
      in-memory map from issue to `IssueDependency[]` and a call counter:
  - `#9 blocked by #2, where #2 is blocked by #9, is a loop`.
  - `a longer chain #2 → #3 → #9 is a loop`.
  - `a closed link is not followed`: #2 → #3 (closed) → #9 is not a loop.
  - `a link to another repository is not followed`.
  - `a cycle without the issue ends`: #2 → #3 → #2 is `false`, and each issue is
    read once.
  - `repository names compare in lowercase`.
  - `a read error rejects`.
- [ ] **Step 2: Write the failing tests** in `triage.test.ts`, using the
      existing `setup` and `block` helpers:
  - `a blocker that closes a loop skips the issue before any write`, run once
    for each of `"labels"`, `"local"`, and `"control-plane"` workflows (the
    control-plane case uses `ControlPlaneWorkflowState` with the fake client
    that this task moves from `src/kernel/control-plane-workflow.test.ts` to
    `test-support/fake-control-plane-client.ts`): issue #9 proposes `[2]`, the
    fake host says #2 is blocked by #9 (open). Expect no `addIssueDependency`,
    `setLabels`, or `commentIssue` call, no status change, the loop warning, and
    that the next issue is still triaged.
  - `a failed loop read skips the issue` with the error in the warning.
  - `a dry run warns about a loop` and writes nothing.
  - Acceptance tests for behaviour that exists today. They fail first only
    because the moved fake does not exist yet:
    - `a stale control-plane status write is reported and skipped`: the fake
      client answers the status write with a `revision-conflict`; expect the
      warning and the next issue triaged.
    - `a failed session leaves the issue a candidate`: a fake Pi that fails;
      expect the issue still `untriaged` and selected by
      `selectTriageCandidates`.
- [ ] **Step 3:** Run
      `devenv shell -- node --test src/kernel/dependency-loop.test.ts src/kernel/triage.test.ts`.
      Expected: FAIL.
- [ ] **Step 4:** Implement `closesDependencyLoop` as a breadth-first walk with
      a visited set. In `runTriage`, after `blockedBy` is computed and before
      the `!options.dryRun` block, check each new blocker with
      `host.listIssueDependencies`. On `true` or a read error, `warn` and
      `continue`. Update existing triage tests only where a fake host must now
      answer `listIssueDependencies` for a blocker.
- [ ] **Step 5:** Run the tests. Expected: PASS.
- [ ] **Step 6:** Commit:
      `feat(triage): reject blockers that close a dependency loop`.

### Task 5: Triage lock holder

**Files:**

- Create: `src/control-plane/triage-lock-holder.ts`
- Test: `src/control-plane/triage-lock-holder.test.ts`

**Interfaces:**

- Consumes: `TriageLockClient` (Task 3), `ControlPlaneError`.
- Produces:
  `holdTriageLock(input): Promise<{ kind: "held"; lock: HeldTriageLock } | { kind: "busy"; holder; since } | { kind: "none" }>`
  and `HeldTriageLock` as the spec gives them. `input.clock` is
  `{ setInterval(fn, ms): unknown; clearInterval(handle): void }`, default the
  global timers. `TRIAGE_RENEW_INTERVAL_MS = 60_000`.

- [ ] **Step 1: Write the failing tests** with a small `TriageLockClient` fake
      local to the test file and a fake clock that runs interval callbacks on
      demand:
  - `release after a lost lock makes no request`.
  - `held starts renewal every 60 s` (assert the interval and one renewal per
    tick).
  - `a lock-conflict renewal aborts the signal` with a reason whose message says
    the lock was lost, and stops the timer.
  - `a transport error in a renewal keeps the lock`: the signal does not abort,
    and the next tick renews again.
  - `beforeWrite renews and throws on any error`, including transport.
  - `a lock-conflict from beforeWrite also aborts the signal`.
  - `a renewal answer after release started is ignored`: hold a renewal pending,
    call `release`, then answer the renewal with `lock-conflict`; the signal
    does not abort.
  - `a take that fails by transport is retried once with the same lock ID`; a
    second failure rejects.
  - `busy and none pass through` and start no timer.
  - `release stops the timer, sends finished, and runs once`; a failed release
    returns a warning string instead of throwing.
  - `each take makes a new lock ID`.
- [ ] **Step 2:** Run
      `devenv shell -- node --test src/control-plane/triage-lock-holder.test.ts`.
      Expected: FAIL.
- [ ] **Step 3:** Implement it. Ignore a renewal tick that starts while a
      previous renewal is pending.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(control-plane): add the triage lock holder`.

### Task 6: Mode answers and `patchmill triage` in control-plane mode

**Files:**

- Modify: `src/kernel/state-tracking-mode.ts`, `src/kernel/triage.ts`
  (`commentKind`), `src/cli/commands/triage/main.ts`
- Create: `src/cli/operator-name.ts`
- Test: `src/kernel/state-tracking-mode.test.ts`, `src/kernel/triage.test.ts`
  (`commentKind`), `src/cli/commands/triage/main.test.ts`,
  `src/cli/commands/control-plane-refusals.test.ts`

**Interfaces:**

- Consumes: Tasks 3 and 5.
- Produces on `StateTrackingMode`: `triage` allowed in all modes;
  `triageLockClient(input: WorkflowStateInput): ControlPlaneClient | undefined`;
  `triagePostsComments: boolean`; `controlPlaneCommands: Gate`.
- Produces: `operatorName(): string` in `src/cli/operator-name.ts`.
- `triage/main.ts` `Options` gains `env?: NodeJS.ProcessEnv`, `clock?`, and
  `holdTriageLock?: typeof holdTriageLock` for tests.

- [ ] **Step 1: Write the failing tests:**
  - Mode test: each mode's `triage`, `triagePostsComments` (`true`, `false`,
    `false`), `controlPlaneCommands`, and `triageLockClient` (`undefined` for
    labels and local).
  - Triage `commentKind` is `recorded` or `asked` in control-plane mode.
  - `triage/main.test.ts`, control-plane config with a fake `holdTriageLock` and
    a fake `runTriage`:
    - it takes the lock with `operatorName()` and `requireDue: false`, and
      passes `beforeWrite` and a signal to `runTriage`;
    - `busy` prints the busy text and returns 1 without calling `runTriage`;
    - Ctrl-C while the take is pending: the fake take then answers `held`;
      expect one release with `finished: false`;
    - a full run releases with `finished: true` and returns 0;
    - `--issue 5` releases with `finished: false`;
    - Ctrl-C (abort the command's controller, or emit `SIGINT`) while the fake
      `runTriage` waits releases once with `finished: false` and returns 0, as a
      cancelled triage does today;
    - a `runTriage` throw releases with `finished: false` and returns 1;
    - aborting the lock's signal during `runTriage` aborts the signal that
      `runTriage` got, releases with `finished: false`, prints the lost text,
      and returns 1;
    - a release warning is printed and the exit code stays 0;
    - `--dry-run` calls no `holdTriageLock`.
  - Label and local mode: `runTriage` runs and `holdTriageLock` is never called.
  - Remove the `triage` case from `control-plane-refusals.test.ts`.
- [ ] **Step 2:** Run
      `devenv shell -- node --test src/kernel/state-tracking-mode.test.ts src/kernel/triage.test.ts src/cli/commands/triage/main.test.ts src/cli/commands/control-plane-refusals.test.ts`.
      Expected: FAIL.
- [ ] **Step 3:** Implement the mode answers. The control-plane
      `triageLockClient` returns `connectControlPlane` with the input's `env`,
      `host`, `runner`, and `repoRoot`. In `runTriage`, read
      `stateTrackingMode(config).triagePostsComments` instead of comparing
      strings. In `triage/main.ts`, follow the spec's five steps; join signals
      with `AbortSignal.any`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit:
      `feat(triage): hold the triage lock in control-plane mode`.

### Task 7: `patchmill control-plane triage release`

**Files:**

- Create: `src/cli/commands/control-plane/main.ts`
- Modify: `src/cli/main.ts` (register `control-plane`)
- Test: `src/cli/commands/control-plane/main.test.ts`, `src/cli/main.test.ts`

**Interfaces:**

- Consumes: `controlPlaneCommands`, `triageLockClient`, `operatorName`.
- Produces: `main(args, options)` with the same `Options` shape as other
  commands, plus `client?: Pick<ControlPlaneClient, "forceReleaseTriageLock">`
  for tests. Usage: `patchmill control-plane triage release --reason <text>`.

- [ ] **Step 1: Write the failing tests:** a forced release sends the operator
      name and the reason and prints the released text; `free` prints the free
      text and returns 0; a missing or blank `--reason` returns 1; another
      subcommand returns 1 with the usage; label and local mode print the
      refusal and return 1; a client error returns 1 with its message; `--help`
      prints the usage; the top-level `patchmill --help` lists `control-plane`
      (assert in `src/cli/main.test.ts`).
- [ ] **Step 2:** Run
      `devenv shell -- node --test src/cli/commands/control-plane/main.test.ts`.
      Expected: FAIL.
- [ ] **Step 3:** Implement the command, register it in `COMMANDS`, and add it
      to `HELP_TEXT` in `src/cli/main.ts`.
- [ ] **Step 4:** Run
      `devenv shell -- node --test src/cli/commands/control-plane/main.test.ts src/cli/main.test.ts`.
      Expected: PASS.
- [ ] **Step 5:** Commit:
      `feat(cli): add patchmill control-plane triage release`.

### Task 8: Full verification

- [ ] Run `devenv shell -- npm test`. Expected: all tests pass.
- [ ] Run `devenv shell -- npm run lint`. Expected: no errors.
- [ ] Run `devenv shell -- npm run build`. Expected: success.
- [ ] Do the manual check from the spec's Verification section when a real
      repository is available, and report the result. Otherwise, say that it did
      not run.

## Visual explanation

Task order and dependencies:

```mermaid
flowchart LR
  T1["1 Store + migration 2"] --> T2["2 API routes + logs"]
  T2 --> T3["3 Client"]
  T3 --> T5["5 Lock holder"]
  T3 --> T4["4 Loop check (all modes)"]
  T4 --> T6["6 Mode + patchmill triage"]
  T5 --> T6
  T3 --> T7["7 control-plane triage release"]
  T6 --> T7
  T6 --> T8["8 Verification"]
  T7 --> T8
```

Files that each task owns:

```text
src/control-plane/
├── schema.ts                 # 1: migration 2
├── triage-lock-store.ts      # 1: lock SQL, lease end
├── store.ts                  # 1: lock methods
├── protocol.ts               # 2: lock types, lock-conflict
├── api-errors.ts             # 2: shared API errors
├── api-triage-lock.ts        # 2: routes, validation, logs
├── api-server.ts             # 2: calls the lock routes
├── log.ts                    # 2: triage-lock op
├── client.ts                 # 3: four lock calls
└── triage-lock-holder.ts     # 5: take, renew, release
src/kernel/
├── dependency-loop.ts        # 4: loop walk
├── triage.ts                 # 4, 6: loop check, comment kind
└── state-tracking-mode.ts    # 6: mode answers
src/cli/
├── operator-name.ts          # 6
├── commands/triage/main.ts   # 6
├── commands/control-plane/   # 7
└── main.ts                   # 7: register, help
test-support/
└── fake-control-plane-client.ts  # 4: moved fake client
```

Each new source file has a `.test.ts` file beside it, except `api-errors.ts`,
`operator-name.ts`, and the `test-support` fake. Their callers' tests cover
them.

## Planning review

### Review 1 (combined: spec and plan)

- Scope: this document together with the spec
  `docs/specs/2026-12-06-issue-359-add-the-leased-triage-lock-to-the-control-plane-design.md`.
- Reviewer: `reviewer` agent, model `claude-opus-5-5`, thinking `high`. Base
  revision `5f31031` (`origin/main`).
- Reviewed body SHA-256: not captured for the initial pass or the confirmation.
- Survey: the store, API, client, triage, mode object, CLI, and test fakes were
  inspected against the parent spec and #358.
- Findings and dispositions (all accepted): P-B1, schema version assertions in
  two existing tests (plan, Task 1 revised); P-B2, missing Ctrl-C test (plan,
  Task 6 revised); S1, approval of decisions 6–16 (spec states that approval of
  the spec covers them); S2, a closed blocker counts as a loop (decision 6
  documents it); S3, no release request after a lost lock (decision 13); S4,
  stray spaces (fixed); S5, shared API errors (`api-errors.ts`); S6, shared fake
  client (`test-support`); S7, a real poll in the due test (Task 1); S8,
  top-level help (Task 7) and README deferred to #360; S9, `holdTriageLock` name
  and a narrower `TriageLockClient`; S10, file tree; S11, `TriageGrant` change
  left to #361.
- Confirmation: all corrections resolved. New blocker N1: two
  `ControlPlaneClient` test fakes break type checks (accepted; Task 3 revised).
  Optional S-n1 to S-n4 accepted.
- Outcome: `blocked` (N1 remained after confirmation). The maintainer asked for
  a new review.
- Limits: tests and builds not run; Mermaid read as text.

### Review 2 (combined: spec and plan), requested by the maintainer

- Scope: this document together with the spec
  `docs/specs/2026-12-06-issue-359-add-the-leased-triage-lock-to-the-control-plane-design.md`.
- Reviewer: `reviewer` agent, model `claude-opus-5-5`, thinking `high`. Base
  revision `5f31031` (`origin/main`).
- Reviewed body SHA-256 of the initial pass: not captured.
- Findings and dispositions (all accepted): B1, the `ApiStore` test fake
  `failingStore()` breaks type checks (plan, Task 2 revised); S1, `commentKind`
  test file (Task 6); S2, task graph edge T3 to T4; S3, a pre-write
  `lock-conflict` also aborts the signal (decision 12); S4, `dueSet` in store
  results drives the `due` log line; S5, no second log line for a refused
  renewal; S6, signal handlers before the take; S7, a renewal answer after
  release is ignored (decision 12); S8, two acceptance tests marked as such
  (Task 4).
- Confirmation: all findings resolved; no other typed fake of `ApiStore`,
  `ControlPlaneClient`, `ControlPlaneStore`, or `StateTrackingMode` breaks; no
  new contradiction.
- Final spec body SHA-256:
  `ff954a818f43a793939366f9884a71bde7f4b7ab11d778e49d704ebddeb125ba`.
- Final plan body SHA-256:
  `6058ce163d5ec5556d90a96cd210d60b748a96f7a501d20eb678f9e7de744e8f` (compared
  with the spec body above).
- Outcome: `ready`.
- Limits: tests and builds not run, because the plan is not carried out yet;
  Mermaid read as text.
