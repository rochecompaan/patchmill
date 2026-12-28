# Let clone-local appends wait for the write lock on slow storage

Issue: [#536](https://github.com/rochecompaan/patchmill/issues/536)

## Intent

Two writers can append to one clone-local Event ledger at the same time. On slow
storage, such as a CI runner or a Kubernetes PVC, every commit waits for a slow
fsync. Then one writer can wait more than 5 s for the write lock, and `append`
fails with `database is locked`. This breaks `nix build .#patchmill`, because
the build runs the concurrency test. Real concurrent writers on a slow volume
fail in the same way.

This change lets `append` wait for the write lock for a much longer time,
without a block of the Node event loop. The concurrency test then checks
correctness, and it fails only when a writer waits more than 60 s for the lock.

## Current behavior

- `CloneLocalLedger.append` (`src/ledger/clone-local.ts`) runs
  `db.exec("BEGIN IMMEDIATE")` synchronously on a `DatabaseSync` handle.
- The handle has `PRAGMA busy_timeout = 5000` (`BUSY_TIMEOUT_MS` in
  `src/ledger/clone-local-open.ts`). SQLite's busy handler does all of the wait.
  After 5 s, `BEGIN IMMEDIATE` fails with `SQLITE_BUSY` (errcode 5).
- The busy handler blocks the thread. In the Runner, a contended append stops
  the event loop for up to 5 s.
- The busy handler is not fair. It sleeps for up to 100 ms at a time. A writer
  that commits in a tight loop can get the lock again during each sleep, so the
  other writer can wait for a long time.
- In WAL mode, the open (`quick_check`) and the reads almost never wait for a
  lock. `COMMIT` after `BEGIN IMMEDIATE` already holds the write lock. Thus only
  `BEGIN IMMEDIATE` needs a longer wait.

## Goals

- `append` waits for the write lock for up to 60 s in total before it fails.
- While `append` waits, the event loop stays free. Timers and other I/O run.
- The wait uses jittered backoff. This makes lock-step starvation of one writer
  unlikely. It does not guarantee fairness.
- Appends on one handle keep their call order, also when they wait.
- The existing concurrency test passes on slow storage without a change to its
  assertions, unless one writer waits more than 60 s.
- A test holds the write lock for longer than the old 5 s busy timeout and shows
  that the append succeeds.

## Non-goals

- No change to `synchronous = FULL` or to WAL mode.
- No change to the open, `quick_check`, or the reads. They keep the 5 s busy
  timeout.
- No configuration option for the wait. Nobody needs a different value today.
- No new `EventLedgerError` code.
- No fix for the separate `pi-rpc.test.ts` timing flake that the issue mentions.

## Anti-goals

- A test-only `synchronous` mode or other test-only switch in the ledger. The
  test must check the production write path.
- A wait that blocks the event loop for a long time, for example a 60 s
  `busy_timeout`.
- An `await` inside the write transaction. Then other code on the same handle
  could run inside the transaction.

## Approaches

1. **Async retry of `BEGIN IMMEDIATE` (chosen).** Try `BEGIN IMMEDIATE` with
   `busy_timeout = 0`. On `SQLITE_BUSY`, wait with `await` and jittered backoff,
   then try again until a 60 s deadline. The event loop stays free, and the
   jitter breaks lock-step starvation.
2. **Raise `busy_timeout` to 60 s.** This is a one-line change. But the event
   loop can stop for up to 60 s, and the unfair handover stays.
3. **Make the busy timeout configurable.** This adds an option that nobody sets.
   With its default, it is the same as approach 2.

The maintainer chose approach 1 and the 60 s deadline.

## Design

### The write-transaction helper

A new module `src/ledger/clone-local-write-lock.ts` owns the wait for the write
lock and the transaction around the work. It exports:

```ts
/** The total time that an append tries to get the write lock. */
export const WRITE_LOCK_DEADLINE_MS = 60_000;

/**
 * Runs `work` in one `BEGIN IMMEDIATE` transaction on `db`. While another
 * connection holds the write lock, waits with jittered backoff and tries
 * again until `deadlineMs` has passed. `work` is synchronous. It runs in the
 * same turn as the successful `BEGIN IMMEDIATE`, then the helper commits.
 */
export async function inWriteTransaction<T>(
  db: DatabaseSync,
  input: {
    path: string;
    /** Throws when the caller can no longer use `db`, for example after close. */
    checkOpen: () => void;
    deadlineMs?: number; // WRITE_LOCK_DEADLINE_MS by default
  },
  work: () => T,
): Promise<T>;
```

Behavior:

1. Record the start time with `performance.now()`, so a change of the wall clock
   does not change the wait.
2. Call `checkOpen()`. Set `PRAGMA busy_timeout = 0`. Run `BEGIN IMMEDIATE`.
   Restore `PRAGMA busy_timeout = BUSY_TIMEOUT_MS` directly after the attempt,
   also when it fails, so reads and later opens keep the 5 s timeout.
   `BUSY_TIMEOUT_MS` and `isBusy` become exports of `clone-local-open.ts`.
3. If `BEGIN IMMEDIATE` succeeds, run `work()`, then `COMMIT`, in the same
   synchronous turn. If `work` or `COMMIT` throws, run `ROLLBACK` when
   `db.isTransaction` is true, and throw the error. Otherwise resolve with the
   result of `work`. There is no `await` between `BEGIN IMMEDIATE` and `COMMIT`,
   so `close()`, reads, and other appends on the same handle cannot run inside
   the transaction. The first try has no delay, so an append without contention
   is as fast as today.
4. If `BEGIN IMMEDIATE` fails with `SQLITE_BUSY` (`errcode & 0xff === 5`), keep
   the error as the last busy error. Then wait. The wait starts at 5 ms and
   doubles up to a cap of 100 ms. Each wait is a random value between half of
   its step and the full step. The requested wait is capped at the time that is
   left before the deadline. A timer can still wake late. When the wait ends,
   first call `checkOpen()`, so a close during the wait always gives its own
   error. Then check the deadline. If the deadline has passed, do not try again.
   Otherwise go to step 2.
5. When the deadline has passed, reject with a plain `Error`:
   `The Event ledger <path> stayed locked by another writer for <N> s.` The last
   busy error is the `cause`. `<N>` is `deadlineMs / 1000` as a plain number,
   for example `60` or `0.3`.
6. Any other error from `BEGIN IMMEDIATE` passes through unchanged.

The deadline limits when a new try can start. It does not limit timer delays,
the synchronous SQLite work of a try, or `work`. The time that an append waits
behind earlier appends on the same handle is not part of its deadline.

### Changes in `CloneLocalLedger.append`

- `append` validates and copies the events as soon as it is called, before it
  waits for earlier appends or for the lock. The caller can then reuse its
  objects while the append waits. A validation error is reported when the turn
  of the append comes.
- Then it calls
  `inWriteTransaction(this.#db, { path, checkOpen }, () => this.#appendInTransaction(valid))`.
  `checkOpen` throws `EventLedgerError("closed")` when `close()` ran during the
  wait. The helper owns `BEGIN IMMEDIATE`, `COMMIT`, and `ROLLBACK`.
- Appends on one handle run one at a time, in call order. The ledger keeps a
  private promise chain. A new append starts after the previous append on the
  same handle settles, also when the previous append failed. Without this, a
  later call could get the lock first while an earlier call waits.
- The damage mapping of `#guard` stays. An async variant wraps the append, so a
  damage error from the wait or the transaction still becomes `corrupt`.
- The lock-timeout error is not damage and passes through as a plain error. An
  `EventLedgerError` is a typed failure that a caller can act on, such as
  `idempotency-conflict`. A lock timeout is an operational failure, as in the
  open. Today a raw `SQLITE_BUSY` error also passes through as a plain error.
  The Usage recorder already logs plain append errors on its general failure
  path (`src/usage/recorder.ts`). The comment on `EventLedger` in
  `src/ledger/types.ts` stays unchanged.

### What stays hidden

The busy-timeout switch, the backoff steps, the jitter, the transaction
statements, and the per-handle queue stay inside the ledger module. Callers of
`EventLedger` see no new interface. Only the ledger and its tests import
`inWriteTransaction`.

## Domain and architecture

This is not an architecture change. It changes how one backend waits for a
SQLite lock. It adds no domain term, and the `GLOSSARY.md` entry **Event
ledger** stays correct. No ADR applies. The new module is a small internal
helper of the clone-local backend. Its only seam is `deadlineMs`, and the ledger
uses the default. The tests use a short deadline to prove the give-up path in
less than one second. `checkOpen` is a real production need, not a test seam.

## Frontend design

Frontend design does not apply. This is backend work with no visible UI.

## Proof

New tests in `src/ledger/clone-local.test.ts`, through the public ledger
interface:

- **Waits past the old busy timeout.** A second `DatabaseSync` connection in the
  test thread runs `BEGIN IMMEDIATE` and holds the lock. A timer commits it
  after 5500 ms, which is longer than the old 5 s busy timeout. `append`
  resolves after the commit, with the next position. The timer could fire only
  because the wait did not block the event loop. The old code fails this test.
- **Call order on one handle.** While the lock is held, the test starts an
  append and lets it reach its backoff. Then it starts an invalid append on the
  same handle. In one synchronous turn, it releases the lock and starts a valid
  append. The first append cannot run in that turn, so without the queue the
  last append would get the lock first. With the queue, the first append has
  position 1, the invalid append rejects with `invalid-event`, and the last
  append has position 2.
- **Close during the wait.** While the lock is held, the test starts an append
  and lets it reach its backoff. Then it closes the ledger and releases the
  lock. The append rejects with `closed`. A new handle shows no new event.

New tests in `src/ledger/clone-local-write-lock.test.ts`, through
`inWriteTransaction`:

- **Gives up at the deadline.** With the lock held and `deadlineMs: 300`,
  `inWriteTransaction` rejects after at least 300 ms and does not call `work`.
  The error is not an `EventLedgerError`. Its message contains the path. Its
  `cause` has errcode 5. `db.isTransaction` is false.
- **Close wins over the deadline.** With the lock held and a short deadline,
  `checkOpen` starts to throw `closed` during the last wait, and that wait ends
  past the deadline. `inWriteTransaction` rejects with the `checkOpen` error,
  not with the lock-timeout error.
- **Rolls back a failed work.** When `work` throws, the error passes through,
  `db.isTransaction` is false, and nothing is stored.
- **Restores the busy timeout.** After a successful and after a failed call,
  `PRAGMA busy_timeout` is `BUSY_TIMEOUT_MS`.

The damage mapping in the append path has no new test. A damaged file is hard to
produce between the open and an append. The reviewer checks by direct inspection
that the async guard uses the same mapping as `#guard`.

The existing test "concurrent writers keep positions and summaries consistent"
stays unchanged. With a 60 s deadline, its writers wait for the lock instead of
failing after 5 s. The test still depends on disk speed if one writer waits more
than 60 s, but that is far from the 6 s that the CI runner needed. To show this,
run it under heavy disk or CPU load and with `nix build .#patchmill`.
`npm test`, `npm run lint`, and the Nix build must pass.

## Companion artifacts

None. This spec has no mockup and no domain document changes.

## Visual explanation

One append, when another writer holds the write lock:

```mermaid
sequenceDiagram
    participant Caller
    participant Ledger as CloneLocalLedger.append
    participant Lock as inWriteTransaction
    participant SQLite
    Caller->>Ledger: append(events)
    Ledger->>Ledger: validate and copy the events
    Ledger->>Ledger: wait for earlier appends on this handle
    Ledger->>Lock: inWriteTransaction(db, {path, checkOpen}, work)
    loop each try
        Lock->>Lock: checkOpen() (close gives its own error)
        Lock->>SQLite: busy_timeout = 0, BEGIN IMMEDIATE
        SQLite-->>Lock: ok, or SQLITE_BUSY (busy_timeout back to 5000)
        opt SQLITE_BUSY
            Lock->>Lock: await 5..100 ms with jitter, capped at time left
            Lock->>Lock: checkOpen(), then deadline passed? reject with timeout
        end
    end
    Note over Lock,SQLite: same synchronous turn, no await
    Lock->>SQLite: work(): insert events
    Lock->>SQLite: COMMIT (ROLLBACK on error)
    Lock-->>Ledger: work result
    Ledger-->>Caller: appended events
```

The change in the append, as a diff of its control flow:

```diff
 append(events)
   validate events
+  copy the events            # the caller can reuse its objects
+  wait for earlier appends on this handle
-  BEGIN IMMEDIATE            # blocks up to 5 s, then SQLITE_BUSY
-  insert events
-  COMMIT
+  await inWriteTransaction(db, ..., work)
+    retry BEGIN IMMEDIATE with backoff, up to 60 s (awaits only here)
+    work(): insert events    # same turn as BEGIN
+    COMMIT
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
