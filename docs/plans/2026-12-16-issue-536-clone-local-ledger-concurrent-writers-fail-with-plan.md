# Clone-local write-lock wait Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Let `CloneLocalLedger.append` wait up to 60 s for the SQLite write
lock with async jittered backoff, so concurrent writers on slow storage do not
fail with `database is locked`.

**Architecture:** A new internal module `src/ledger/clone-local-write-lock.ts`
retries `BEGIN IMMEDIATE` with `busy_timeout = 0` and awaited backoff until a
deadline. On success it runs the synchronous work and `COMMIT` in the same turn.
`CloneLocalLedger.append` calls it through a per-handle promise chain.

**Tech Stack:** TypeScript, `node:sqlite` (`DatabaseSync`), Node test runner.

**Spec:**
[`docs/specs/2026-12-16-issue-536-clone-local-ledger-concurrent-writers-fail-with-design.md`](../specs/2026-12-16-issue-536-clone-local-ledger-concurrent-writers-fail-with-design.md)

**Inputs:** the spec above and its Visual explanation. The spec has no mockup,
no spec explainer, and no domain companions.

## Global Constraints

- `WRITE_LOCK_DEADLINE_MS = 60_000`.
- Backoff: first try without delay; waits start at 5 ms, double, cap at 100 ms;
  each wait is random in `[step / 2, step]`, and the requested wait is capped at
  the time left; after each wait, call `checkOpen()` first, then check the
  deadline, and do not start a try after it.
- Give-up error: plain `Error` with the message
  `The Event ledger <path> stayed locked by another writer for <N> s.`, where
  `<N>` is `String(deadlineMs / 1000)` (`60`, `0.3`), and the last busy error as
  `cause`.
- `BUSY_TIMEOUT_MS` stays 5000 for the open and the reads. It is restored
  directly after every `BEGIN IMMEDIATE` attempt.
- No `await` between `BEGIN IMMEDIATE` and `COMMIT`. The helper runs `work` and
  `COMMIT` in the turn of the successful `BEGIN IMMEDIATE`.
- Do not change `synchronous = FULL`, WAL mode, the `EventLedger` interface, or
  `EventLedgerErrorCode`.
- Do not change the existing concurrency test.

## Review Focus

- `close()` while an append is in backoff: the append must reject with `closed`
  and must not touch the closed `db`. Task 2 tests it.
- Appends on one handle that start while an earlier append is in backoff: they
  must not overtake it. Task 2 tests it.
- A failed append must not stop later appends on the same handle. Task 2 tests
  it inside the order test.
- A give-up or a failed `work` must leave no open transaction, and the busy
  timeout must be back at 5000. Task 1 tests it.
- A damage error inside the append must still become `corrupt`. No test can
  easily damage the file between the open and an append. Verify by direct
  inspection in Task 2 Step 4 that the async guard uses the mapping of `#guard`.

---

### Task 1: The write-transaction helper

**Files:**

- Create: `src/ledger/clone-local-write-lock.ts`
- Modify: `src/ledger/clone-local-open.ts` (export `BUSY_TIMEOUT_MS` and
  `isBusy`)
- Test: `src/ledger/clone-local-write-lock.test.ts`

**Interfaces:**

- Produces:
  - `export const WRITE_LOCK_DEADLINE_MS = 60_000;`
  - `export async function inWriteTransaction<T>(db: DatabaseSync, input: { path: string; checkOpen: () => void; deadlineMs?: number }, work: () => T): Promise<T>`
  - From `clone-local-open.ts`: `export const BUSY_TIMEOUT_MS = 5000;` and
    `export function isBusy(error: unknown): boolean`.

- [ ] **Step 1: Write the failing tests** in
      `src/ledger/clone-local-write-lock.test.ts`. Each test creates a ledger
      with `openCloneLocalLedger` in a temp dir and closes it. Then it opens two
      plain `DatabaseSync` handles on the file, `db` and `holder`, with
      `PRAGMA busy_timeout` set to `BUSY_TIMEOUT_MS`. Close both in `t.after`.
  - `"inWriteTransaction: gives up at the deadline"`: `holder` runs
    `BEGIN IMMEDIATE`. Call
    `inWriteTransaction(db, { path, checkOpen: () => {}, deadlineMs: 300 }, work)`
    with a `work` that counts its calls. Assert:
    - it rejects after at least 300 ms;
    - the error is not an `EventLedgerError`;
    - its message is "The Event ledger PATH stayed locked by another writer for
      0.3 s." with the real path in place of PATH;
    - `error.cause.errcode & 0xff` is 5;
    - `work` ran 0 times, and `db.isTransaction` is false;
    - `PRAGMA busy_timeout` on `db` is `BUSY_TIMEOUT_MS`.
  - `"inWriteTransaction: runs the work after a released lock"`: `holder` runs
    `BEGIN IMMEDIATE`; a timer runs `holder.exec("COMMIT")` after 300 ms. The
    `work` inserts nothing and returns `db.isTransaction`. The call resolves
    with `true`. Afterwards `db.isTransaction` is false and
    `PRAGMA busy_timeout` is `BUSY_TIMEOUT_MS`.
  - `"inWriteTransaction: a failed work rolls back"`: `work` runs
    `DELETE FROM meta` and then throws `new Error("boom")`. The call rejects
    with that error. `db.isTransaction` is false. `SELECT COUNT(*) FROM meta`
    is 1.
  - `"inWriteTransaction: checkOpen stops the wait"`: `holder` holds the lock;
    `checkOpen` throws `new Error("stop")` on its second call. The call rejects
    with that error, and `work` ran 0 times.
  - `"inWriteTransaction: close wins over the deadline"`: `holder` holds the
    lock; `deadlineMs: 1000`. Mock `performance.now()` with `t.mock.method` to
    return a variable `clock`, which starts at 0. `checkOpen` only reads a
    `closed` flag and throws `new Error("closed")` when it is true. Start the
    call and keep its promise. In the same synchronous turn, before the backoff
    timer can fire, set `clock = 5000` and `closed = true`. The call rejects
    with the `closed` error, not the lock-timeout error, and `work` ran 0 times.
    A helper that checked the deadline first would reject with the timeout
    error.

  - `"inWriteTransaction: no try starts after the deadline"`: `holder` holds the
    lock; `deadlineMs: 1000`; mock `performance.now()` as in the test above, and
    `checkOpen` never throws. Start the call. In the same synchronous turn, set
    `clock = 5000` and run `holder.exec("COMMIT")`, so the lock is free when the
    timer fires. The call rejects with the lock-timeout error, and `work` ran 0
    times.

- [ ] **Step 2: Run them to see them fail**

  Run: `node --test src/ledger/clone-local-write-lock.test.ts`

  Expected: FAIL, module `./clone-local-write-lock.ts` not found.

- [ ] **Step 3: Implement `inWriteTransaction`** per the spec's "The
      write-transaction helper", steps 1–6. Use `performance.now()` for the
      deadline and `setTimeout` from `node:timers/promises` for the waits.
      Import `BUSY_TIMEOUT_MS` and `isBusy` from `clone-local-open.ts`; do not
      copy them.

- [ ] **Step 4: Run the tests to see them pass**

  Run:
  `node --test src/ledger/clone-local-write-lock.test.ts src/ledger/clone-local.test.ts`

  Expected: PASS.

- [ ] **Step 5: Commit**

  ```bash
  git add src/ledger/clone-local-write-lock.ts src/ledger/clone-local-write-lock.test.ts src/ledger/clone-local-open.ts
  git commit -m "fix(ledger): add an async write-lock wait for clone-local appends"
  ```

### Task 2: Append waits for the lock in call order

**Files:**

- Modify: `src/ledger/clone-local.ts`
- Test: `src/ledger/clone-local.test.ts`

**Interfaces:**

- Consumes: `inWriteTransaction` from Task 1.
- Produces: no new export. `append` keeps its signature.

- [ ] **Step 1: Write the failing tests** in `src/ledger/clone-local.test.ts`.
      Add a helper that opens a plain `DatabaseSync` holder on the ledger path
      and runs `BEGIN IMMEDIATE`. Build events like
      `test-support/ledger-append-worker.ts` does. In each test, await or clear
      the release timer before the holder closes.
  - `"clone-local: append waits for a write lock held past the old busy timeout"`:
    hold the lock; a timer runs `holder.exec("COMMIT")` after 5500 ms;
    `await append` of one event resolves with `position === 1`; elapsed is at
    least 5400 ms.
  - `"clone-local: appends on one handle keep call order while they wait"`: hold
    the lock; start `a = append([eventA])`; wait 50 ms, so `a` is in backoff.
    Start `b = append([invalidEvent])` and attach
    `assert.rejects(b, { code: "invalid-event" })`. Then, in one synchronous
    turn, run `holder.exec("COMMIT")` and start `c = append([eventC])`. `a`
    cannot resume in that turn, so without the queue `c` would take position 1.
    Assert `a` has position 1 and `c` has position 2.
  - `"clone-local: close during the wait rejects the append"`: hold the lock;
    start `p = append([event])` and attach a rejection assertion for
    `EventLedgerError` code `closed`; wait 50 ms, so `p` is in backoff;
    `await ledger.close()`; run `holder.exec("COMMIT")`; await the assertion.
    Open a new ledger handle and assert `summary().position === 0`.

- [ ] **Step 2: Run them to see them fail**

  Run:
  `node --test --test-name-pattern="wait|call order" src/ledger/clone-local.test.ts`

  Expected: FAIL. The first test fails with `database is locked` after 5 s.

- [ ] **Step 3: Change `append` in `src/ledger/clone-local.ts`**
  - Add `#appendChain: Promise<unknown> = Promise.resolve()`. `append` starts
    its work after the chain settles, also after a rejection, and stores a
    version of the new promise that never rejects.
  - Validate and copy the events when `append` is called, before the wait for
    the chain, so that the caller can reuse its objects. Keep a validation error
    and throw it in the work.
  - In the work: check closed, return `[]` for an empty batch, then return
    `inWriteTransaction(this.#db, { path: this.#path, checkOpen }, () => this.#appendInTransaction(valid))`.
    `checkOpen` throws
    `new EventLedgerError("closed", "The Event ledger is closed.")` when
    `#closed` is true. Remove the old `BEGIN`, `COMMIT`, and `ROLLBACK` from
    `append`.
  - Wrap the work in `async #guardAsync<T>(work: () => Promise<T>): Promise<T>`
    that applies the same damage mapping as `#guard`. Share one mapping function
    between the two.

- [ ] **Step 4: Run the ledger tests and inspect the guard**

  Run: `node --test src/ledger/*.test.ts`

  Expected: PASS, including the contract tests and the unchanged concurrency
  test. Then check by reading that `#guardAsync` and `#guard` call the same
  damage mapping, and that `#guardAsync` awaits the helper inside its `try`, so
  a damage error after a backoff reaches the mapping.

- [ ] **Step 5: Commit**

  ```bash
  git add src/ledger/clone-local.ts src/ledger/clone-local.test.ts
  git commit -m "fix(ledger): let clone-local appends wait for the write lock"
  ```

### Task 3: Verify

- [ ] **Step 1: Run the repository checks**

  Run: `npm run lint && npm test`

  Expected: both pass.

- [ ] **Step 2: Stress the concurrency test**

  Run the concurrency test 5 times with every CPU busy and a parallel sync disk
  load, for example one `yes > /dev/null` per CPU and a `dd` loop with
  `oflag=sync`:
  `node --test --test-name-pattern="concurrent writers" src/ledger/clone-local.test.ts`

  Expected: 5 of 5 pass. Record the times.

- [ ] **Step 3: Run the Nix build**

  Run: `nix build .#patchmill`

  Expected: success. No npm dependency changes, so this confirms the test suite
  inside the build.

## Visual explanation

Task order and ownership:

```mermaid
flowchart LR
  T1["Task 1<br/>clone-local-write-lock.ts<br/>inWriteTransaction + tests"] --> T2["Task 2<br/>clone-local.ts append<br/>queue + guard + tests"]
  T2 --> T3["Task 3<br/>lint, test, stress, nix build"]
```

## Planning review

### Review 1, pass 1: combined spec and plan review

- Scope: the spec and the plan
  `docs/plans/2026-12-16-issue-536-clone-local-ledger-concurrent-writers-fail-with-plan.md`
  together.
- Reviewer: `reviewer` agent, model `openai-codex/gpt-6.2-sol` (configured user
  override, not passed), thinking `xhigh`. Base revision
  `f801c198d92d0712b4e0488d660c4f5892fa4e3a`.
- Reviewed body SHA-256: not recorded for the first draft.
- Survey: retry and per-handle order belong in the clone-local backend; no new
  public seam, glossary change, ADR, or frontend design.
- Findings:
  - B1 (blocker): `await beginImmediate()` yields with a transaction open.
    Accepted: the helper became `inWriteTransaction(db, input, work)`, which
    runs `work` and `COMMIT` in the turn of the successful `BEGIN IMMEDIATE`.
  - B2 (blocker): the lock-hold test held the lock for only 1500 ms. Accepted:
    5500 ms, past the old 5 s busy timeout.
  - B3 (blocker): a late timer could start a try after the deadline. Accepted:
    check the deadline after each wait; keep the last busy error as the cause;
    the deadline bounds try starts only.
  - B4 (blocker): the close test did not close during the backoff. Accepted.
  - S1 to S3 (suggestions): a discriminating FIFO test, damage mapping by direct
    inspection, softer fairness and disk-speed claims. Accepted.
- Confirmation: B1 to B4 resolved. New blocker B5: a close during the last wait
  could lose to the deadline. Outcome: `blocked`. The maintainer asked for a fix
  and a new review. Fix: after each wait, `checkOpen()` runs before the deadline
  check.

### Review 2, pass 1: combined spec and plan review

- Scope, reviewer, model, and base: as in review 1.
- Reviewed body SHA-256: spec
  `39cb0e69800c26b13a49164950cd979f367fdd7f7c6810bb9342a02946b26ede`, plan
  `9f24dfd93ba6691a317da1250687310fe14adfbc50d775a1ee6be193fb8e4323`.
- Findings:
  - B1 (blocker): the close-over-deadline test did not control the clock.
    Accepted: mock `performance.now()`.
  - B2 (blocker): the FIFO test could pass without a queue (8 of 30 in a
    simulation). Accepted: release the lock and start the last append in one
    turn.
  - S1 (suggestion): the sequence diagram and the intent claim. Accepted.
  - S2 (suggestion): check that `#guardAsync` awaits inside its `try`. Accepted.
- Confirmation: B2, S1, and S2 resolved. B1 not resolved: the mocked clock still
  let both check orders pass. Outcome: `blocked`. The maintainer asked for the
  reviewer's fix and a new review.

### Review 3, pass 1: combined spec and plan review

- Scope, reviewer, model, and base: as in review 1.
- Reviewed body SHA-256: spec
  `b54c071449aeb92c93d2a838f47ae1ef268589f136f2e7803230e5b2826ee1f8`, plan
  `7d890c68615e9591b81b822b564845adc10a7c49973f20624d6669e5fc7eb744`.
- Survey: no blockers. The close-over-deadline test now sets the clock and the
  closed flag before the backoff timer fires, so it tells the check orders
  apart.
- Findings:
  - S1 (suggestion): test that no try starts after the deadline when the lock is
    free at the wake. Accepted: plan Task 1 adds the test.
  - S2 (suggestion): explain typed versus operational errors. Accepted: spec
    "Changes in `CloneLocalLedger.append`" revised.
- Inspection limits: the proposed tests, the stress run, and the Nix build are
  not run yet.
- Confirmation: S1 and S2 correct; no new blocker.
- Final body SHA-256: spec
  `9c55d9086cffafd0b7b343e2aec978fd4f4e2e74251f2fd1ebf02299431ac8ea`, plan
  `63ed0fe583ad6abc949d7847ae19d40d457f39f0b728d7e565b0505a8e4f61aa`; the plan
  was compared with spec
  `9c55d9086cffafd0b7b343e2aec978fd4f4e2e74251f2fd1ebf02299431ac8ea`.
- Outcome: `ready`.
