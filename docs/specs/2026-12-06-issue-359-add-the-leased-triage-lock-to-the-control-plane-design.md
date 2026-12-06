# Add the leased triage lock to the control plane

Issue: [#359](https://github.com/rochecompaan/patchmill/issues/359), part of
[#356](https://github.com/rochecompaan/patchmill/issues/356).

Parent spec:
[Patchmill control-plane prototype design](2026-11-14-issue-356-patchmill-control-plane-prototype-design.md)
(`docs/specs/2026-11-14-issue-356-patchmill-control-plane-prototype-design.md`
on `origin/main`). The parent spec is the approved design. This document does
not change it. It names the parent sections that this slice delivers, and it
records the decisions that the parent spec leaves open.

Earlier slice:
[#358 design](2026-12-04-issue-358-add-the-control-plane-store-issue-copy-and-workf-design.md).
This slice builds on its store, API, client, and mode object.

## Parent sections delivered

The parent's Delivery table gives #359 "leased triage lock and
`patchmill triage` in control-plane mode", after #358. This slice delivers:

- **Triage:** all subsections. That is Why one triage at a time, The triage
  lock, When triage runs, Running triage, When a triage lock is lost, and Triage
  by a person.
- **Control-plane storage:** the lock columns of `triage_lock`.
- **Control-plane protocol:** **Triage lock**.
- **Commands in control-plane mode:** `triage`, and
  `patchmill control-plane triage release --reason <text>`.
- **Observability:** a log line for every triage lock change.
- **Testing:** the triage lock tests under "Control-plane store and issue
  selection", and "Triage on the runner", with a person's `patchmill triage` as
  the caller.

These parts are **not** in this slice:

- The runner's triage lane, which asks for the lock after each poll interval
  (#361). This slice makes the lock holder that #361 uses.
- The other `control-plane` commands: `list`, `abandon`, `pause`, and `resume`
  (#360).
- `npm run smoke:control-plane` and its triage steps 12 to 14, which need
  runners (#360, #361).
- README documentation of control-plane mode, which #358 decision 13 defers to
  #360.
- A change to the Runner's `TriageGrant` (`src/kernel/runner/shell.ts`). Its
  `release()` takes no `finished` value and it has no signal. #361 changes that
  seam to use the lock holder.

## Analysis

**Domain modeling.** The parent's Terminology section defines **Triage lock**.
This slice adds it to `GLOSSARY.md`. See Companion artifacts. The existing
**Triage gate** is the part of a Runner that decides when triage may run. In
control-plane mode, #361 makes the Triage gate ask for the Triage lock. The two
terms stay separate: the gate is local to one Runner, and the lock is shared by
all Runners and people. Two other terms in this slice, **lock ID** and
**lease**, are protocol details. They do not go into the glossary.

**Codebase design.** This slice adds one deep module, the **triage lock
holder**. It hides renewal timing and failure rules behind a small interface. It
also adds store, API, and client operations, one mode answer, and one new
command. See Modules. The vocabulary of `.patchmill/skills/codebase-design`
applies.

**Frontend design.** It does not apply. The web page does not change.

## Decisions this slice records

The maintainer answered points 1 to 5 in the planning chat. Points 6 to 16 are
planner decisions that a builder needs and that the parent spec leaves open. The
maintainer's approval of this spec covers them.

1. **`--dry-run` takes no lock.** A dry run writes nothing to the repository or
   to status. So `patchmill triage --dry-run` runs as it does today in every
   mode, without the triage lock.
2. **`--issue N` releases unfinished.** Taking the lock clears the due flag.
   With `--issue N`, triage looks at one issue only, so other due issues could
   wait until the next poll that finds a change. So `patchmill triage --issue N`
   always releases with `finished` false, and the due flag is set again. If no
   other issue was due, the next runner triage finds no candidates and starts no
   Pi session.
3. **A loop skips the issue.** When a proposed `blockedBy` link would close a
   dependency loop, triage writes nothing for that issue: no link, no status,
   and no question. It warns and continues with the next issue. The issue stays
   a candidate for the next triage. Triage checks every new link before the
   first write for that issue. A dropped link with a `ready` status would let
   selection hand out an issue that must wait.
4. **The loop check runs in every mode.** The maintainer chose this so that
   triage behaves the same in label mode, local state mode, and control-plane
   mode. This is the one change to label and local state mode in this slice. The
   parent spec describes the check under control-plane triage only. The parent's
   goal "Label mode and local state mode behave exactly as today" therefore has
   this one exception, by the maintainer's decision.
5. **A refused renewal stops triage at once.** When the control plane refuses a
   periodic renewal, the lock holder aborts its signal. That signal stops the
   current Pi session and ends `runTriage`. The pre-write check also throws, so
   no write follows. The session's answer could not be saved, so its remaining
   cost is waste.
6. **What a loop is.** A link "#X is blocked by #B" closes a loop when #X can be
   reached from #B by following open dependency links in the same repository.
   The check reads #B's links, then the links of each open dependency in the
   same repository, and so on. It reads each issue once. Closed dependencies and
   dependencies in another repository are not followed, because they cannot wait
   for #X. A failed read skips the issue, as an unreadable dependency context
   does today. The check runs in a dry run too, because it only reads. The walk
   starts at #B without reading #B's own state, because that needs one more
   read. So a closed #B that is blocked by #X counts as a loop. This is rare. A
   loop that stays in the repository skips the issue each time triage is due,
   which costs one Pi session each time. That is the parent's risk "A failing
   issue is retried each time triage is due".
7. **The lease is checked when a request arrives.** No timer runs in the control
   plane. Each lock operation first ends an expired lease in the same
   transaction: it removes the holder, sets the due flag, and logs `expired`. A
   lease has ended when its end time is at or before the store's time.
8. **Lease length.** The lease is 10 minutes from the take, the latest renewal,
   or a retried take. `ControlPlaneStore.open` takes an optional `triageLeaseMs`
   for tests and for the later smoke test. `serve` gets no option for it.
9. **A retried take renews.** A take with the lock ID that holds the lock
   returns `held` and extends the lease. A take with that lock ID after its
   lease ended is a new take.
10. **Busy exits with code 1.** When the lock is held, `patchmill triage` prints
    `Triage is running: <holder> holds the triage lock since <time>.` to
    standard error and exits with code 1. Triage did not run.
11. **The caller's name.** `patchmill triage` and
    `patchmill control-plane triage release` use the operator's OS user name, as
    the parent spec gives for `control-plane` commands. When Node cannot read
    it, the name is `operator`.
12. **Renewal errors.** A periodic renewal that gets a transport or
    `unavailable` error keeps the lock and tries again at the next minute. The
    lease covers ten minutes of outage. A pre-write renewal fails closed: any
    error throws, and triage stops before that write. Only a `lock-conflict`
    answer aborts the holder's signal, from a periodic or a pre-write renewal.
    Once `release` has started, the holder ignores the answer of a renewal that
    is still in flight, so a late answer cannot mark a finished run as lost.
13. **Release errors.** When the holder already knows that the lock was lost,
    `release` makes no request, because the answer can only be `lock-conflict`.
    Otherwise, a failed release prints a warning. It does not change the exit
    code of a triage that finished. The lease ends the lock in at most 10
    minutes. A release of a lock ID that no longer holds the lock is
    `lock-conflict`. The holder does not retry a release.
14. **Forced release of a free lock.** `patchmill control-plane triage release`
    when no lock is held prints "No one holds the triage lock." and exits with
    code 0. It does not set the due flag.
15. **Lost-lock exit.** When triage stops because the lock was lost,
    `patchmill triage` prints "Triage stopped: the triage lock was lost." and
    exits with code 1.
16. **Comment kind in triage progress.** `runTriage` today says `posted` when
    the mode is not `"local"`. In control-plane mode triage posts only
    questions, as local state mode does. A new mode answer replaces the string
    comparison in `src/kernel/triage.ts`. See State-tracking mode.

## Modules

### Store

Migration 2 adds four nullable columns to the `triage_lock` row: `lock_id`,
`holder`, `taken_at`, and `lease_ends_at`. The row keeps one holder at most,
because the table has one row.

`ControlPlaneStore` gains these operations. Each one is one `BEGIN IMMEDIATE`
transaction that first ends an expired lease (decision 7). The SQL lives in a
new file, `src/control-plane/triage-lock-store.ts`, with functions that take the
database handle. Only `ControlPlaneStore` calls them, so the store stays the
only owner of the database. `store.ts` is already 636 lines, so this keeps it
from growing.

| Operation                                        | Results                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------- |
| `takeTriageLock({ lockId, holder, requireDue })` | `held` with `since` and `leaseEndsAt`; `busy` with `holder` and `since`; `none` |
| `renewTriageLock({ lockId })`                    | `renewed` with `leaseEndsAt`; `lost`                                            |
| `releaseTriageLock({ lockId, finished })`        | `released`; `lost`                                                              |
| `forceReleaseTriageLock()`                       | `released` with `holder` and `lockId`; `free`                                   |
| `triageLock()`                                   | the holder, `since`, and `leaseEndsAt`, or `undefined`. A read only.            |

- **Take.** The same lock ID as the holder: `held`, and the lease is extended.
  Another holder: `busy`. No holder, `requireDue` true, and the due flag clear:
  `none`. Otherwise the caller becomes the holder, the due flag is cleared, and
  the result is `held`.
- **Renew** sets the lease end to the store's time plus the lease length.
- **Release** with `finished` false sets the due flag. With `finished` true it
  leaves the flag as it is, so a poll during triage still makes triage due.
- **Forced release** sets the due flag when it releases a lock.
- Each result also reports whether an expired lease was ended first (`expired`),
  and whether the operation changed the due flag from clear to set (`dueSet`),
  so the API can log both.

### API

Three routes, as the parent's Triage lock section names. All need the token and
the repository key in the body, as every POST does.

| Route                          | Body                                                       | 200 answer                                                                                             |
| ------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `POST /v1/triage/lock`         | `lockId`, `holder`, optional `requireDue` (default `true`) | `{ result: "held", since, leaseEndsAt }`, `{ result: "busy", holder, since }`, or `{ result: "none" }` |
| `POST /v1/triage/lock/renew`   | `lockId`                                                   | `{ leaseEndsAt }`                                                                                      |
| `POST /v1/triage/lock/release` | `lockId` and `finished`                                    | `{ result: "released" }`                                                                               |
| `POST /v1/triage/lock/release` | `force: true`, `requester`, and `reason`                   | `{ result: "released", holder }` or `{ result: "free" }`                                               |

- `lockId`, `holder`, and `requester` follow the existing ID rule: non-blank
  strings of at most 200 characters. `reason` is a non-blank string of at most
  1000 characters. `finished` and `requireDue` are booleans.
- A release body has either `lockId` and `finished`, or `force: true` with
  `requester` and `reason`. A mix, or neither, is 400.
- A renewal or a release whose lock ID does not hold the lock is 409 with the
  new code `lock-conflict`.
- `busy` and `none` are results, not errors.

### Client

Shared API errors (`ApiError`, `invalid`, and the `id` rule) move from
`api-server.ts` to a new file, `src/control-plane/api-errors.ts`. Both
`api-server.ts` and the new `api-triage-lock.ts` import them, so no import cycle
forms.

`ControlPlaneClient` and `connectControlPlane` gain `takeTriageLock`,
`renewTriageLock`, `releaseTriageLock`, and `forceReleaseTriageLock`, with the
same typed results and the same `ControlPlaneError` kinds. A `lock-conflict`
answer is a `conflict` error with code `lock-conflict`. Every method takes an
optional `signal`.

### Triage lock holder

A new module, `src/control-plane/triage-lock-holder.ts`, owns one caller's hold
of the lock. Both a person's `patchmill triage` (this slice) and the runner's
triage lane (#361) use it.

```ts
holdTriageLock(input: {
  client: TriageLockClient; // take, renew, and release of ControlPlaneClient
  holder: string;
  requireDue: boolean;
  clock: { setInterval; clearInterval }; // injected for tests
  newLockId?: () => string; // default: randomUUID
}): Promise<
  | { kind: "held"; lock: HeldTriageLock }
  | { kind: "busy"; holder: string; since: string }
  | { kind: "none" }
>;

type HeldTriageLock = {
  /** Aborts when the control plane refuses a renewal. */
  readonly signal: AbortSignal;
  /** Renews the lease. Throws on any error. Pass to runTriage as beforeWrite. */
  beforeWrite(): Promise<void>;
  /** Stops renewal and releases. Never throws; returns a warning on failure. */
  release(finished: boolean): Promise<string | undefined>;
};
```

What callers must know:

- The holder makes one lock ID per take and reuses it only when it retries the
  take request after a transport error. It tries a lost take response once more.
  A second failure is an error, and the lease ends any lock that the lost
  request took.
- While held, it renews every 60 s. Decision 12 gives the error rules.
- `signal` aborts with a reason that says the lock was lost. The caller passes
  it to `runTriage`, joined with its own cancel signal.
- `release` stops the timer before it calls the control plane. A second call
  does nothing.

What stays hidden: the lock ID, the timer, the renewal cadence, and the retry.

The `TriageLockClient` seam has two real adapters: the HTTP client, and an
in-memory fake that tests use. The holder does not use the forced release, which
only the operator command calls.

### Dependency loop check

A new module, `src/kernel/dependency-loop.ts`:

```ts
closesDependencyLoop(input: {
  issue: number;
  blocker: number;
  repository: string; // "owner/repo", compared in lowercase
  listDependencies: (n: number) => Promise<IssueDependency[]>;
}): Promise<boolean>;
```

It walks from `blocker` as decision 6 describes and returns `true` when it
reaches `issue`. A read error rejects.

`runTriage` calls it for each new blocker of a parsed result, with
`host.listIssueDependencies`, before the first write for that issue and also in
a dry run. On `true`, it warns "Issue #X: blocker #B would close a dependency
loop; skipping." and continues with the next issue. On a read error, it warns
with the error and skips the issue. This runs in every mode (decision 4).

### State-tracking mode

The mode object gets two answers and changes one:

| Answer                 | Labels  | Local state | Control plane                            |
| ---------------------- | ------- | ----------- | ---------------------------------------- |
| `triage`               | allowed | allowed     | allowed (was refused)                    |
| `triageLockClient`     | none    | none        | a lazy client from `connectControlPlane` |
| `triagePostsComments`  | `true`  | `false`     | `false`                                  |
| `controlPlaneCommands` | refused | refused     | allowed                                  |

`triageLockClient(input: WorkflowStateInput)` returns `undefined` or a
`ControlPlaneClient` (the full client, so the operator command can also force a
release). `triagePostsComments` replaces the `stateTracking !== "local"`
comparison in `runTriage`, which reads it from the mode object.
`controlPlaneCommands` refuses with 'patchmill control-plane requires
workflow.stateTracking "control-plane".'

### `patchmill triage`

In control-plane mode, without `--dry-run`:

1. After the host check, it adds its SIGINT and SIGTERM handlers, then takes the
   lock with the operator's name and `requireDue: false`. A Ctrl-C during the
   take therefore still reaches the release in step 4.
2. On `busy`, it prints decision 10's message and exits with code 1. A `none`
   answer cannot happen with `requireDue: false`, and is an error.
3. It runs `runTriage` with `beforeWrite` from the held lock and a signal that
   joins Ctrl-C and the lock's signal.
4. It always releases. `finished` is true only when `runTriage` returned, the
   joined signal did not abort, and `--issue` was not given. A release warning
   goes to standard error.
5. When the lock's signal aborted, it prints decision 15's message and exits
   with code 1. When `runTriage` threw, it exits with code 1 as today.

Label mode and local state mode take no lock. `--dry-run` takes no lock in any
mode. The help text does not change.

### `patchmill control-plane triage release --reason <text>`

A new command group, `src/cli/commands/control-plane/`, registered as
`control-plane`. This slice adds only `triage release`. #360 adds the other
subcommands to the same group.

- It requires `controlPlaneCommands`. A missing or blank `--reason` is an error.
- It sends a forced release with the operator's name and the reason.
- `released` prints `Released the triage lock held by <holder>. Triage is due.`
  and exits with code 0. `free` prints decision 14's message.
- `--help` prints the usage line. The top-level help of `patchmill` lists
  `control-plane`.

## Observability

The log gets the op `triage-lock`. The API logs one line after each commit that
changes the lock: `taken`, `released` (with `finished`), `expired`, and `forced`
(with `requester` and `reason`). A refused renewal or release is the existing
`warn` line of the `request` op with code `lock-conflict`; the lock route adds
no second line. Lines carry the holder and never the lock ID, because the lock
ID lets a caller act as the holder. Successful renewals are not logged, because
they come every minute. The `due` op logs one line when a store result has
`dueSet`.

## Testing

These tests pass the Testing Value Gate: they cover concurrency, leases, an HTTP
contract, and error handling. They use temporary SQLite files, an injected
clock, fake hosts, a fake Pi, and a fake client.

**Store and protocol** (parent: "Control-plane store and issue selection"):

- Two callers ask at once through the API. One gets `held`, the other `busy`,
  and the stored row names one holder.
- Without the due flag, a caller with `requireDue` gets `none`. A caller without
  it gets `held`. A poll with changes sets the flag, and taking the lock clears
  it.
- A lock whose lease has ended can be taken by another caller, and the due flag
  is set again. Renewal and release with an old lock ID are `lock-conflict`.
  Renewal extends the lease, with the injected clock.
- A retried take with the same lock ID returns `held`.
- Release with `finished` false sets the due flag. With `true`, it keeps the
  flag that a poll set during triage.
- Forced release sets the due flag and is logged with its reason. A forced
  release of a free lock returns `free`.
- The lock survives closing and reopening the database.
- Input validation, the release body rules, 401 without the token, and the
  `lock-conflict` error shape.

**Triage lock holder:** renews every 60 s with a fake clock; a refused renewal
aborts its signal; a refused pre-write renewal throws and aborts its signal; a
transport error in a periodic renewal keeps the lock; a failed pre-write renewal
throws; a renewal answer that arrives after `release` started is ignored; a
retried take reuses its lock ID; release stops the timer and is called once; a
release after a lost lock makes no request.

**Triage on the runner** (parent's list, with `patchmill triage` as the caller):

- A `blockedBy` link that closes a dependency loop is rejected before anything
  is posted, in each of the three modes. A path that goes through a closed
  dependency after #B, or through another repository, is not a loop. A failed
  read skips the issue.
- A stale status write is reported and skipped, against the control-plane
  backend.
- A failed session leaves the issue a candidate for the next triage.
- A refused renewal stops the Pi session and makes no further write.

**`patchmill triage` in control-plane mode:** it takes the lock with the
operator's name and `requireDue: false`; `busy` exits with code 1 and its
message; it releases with `finished` true after a full run, and `false` after
`--issue`, Ctrl-C, a throw, or a lost lock; `--dry-run` takes no lock.

**`patchmill control-plane triage release`:** a forced release with the reason,
the `free` answer, a missing reason, and the refusal in other modes.

**Mode regressions:** label and local state triage take no lock and create no
control-plane client. Existing triage tests stay unchanged except where a fake
host must now answer `listIssueDependencies` for a blocker. The refusal test of
`triage` in control-plane mode is removed.

## Verification

```sh
devenv shell -- npm test
devenv shell -- npm run lint
devenv shell -- npm run build
```

`package.json` does not change, so the Nix build is not required. A manual
check: start `patchmill serve` in control-plane mode, run `patchmill triage` in
a second terminal, and run it again in a third terminal while the first runs.
The second run reports the holder. Stop the first run with `kill -9`, run
`patchmill control-plane triage release --reason test`, and run triage again.

## Visual explanation

The lock's life, with the due flag:

```mermaid
stateDiagram-v2
  [*] --> Free
  Free --> Held: take (due, or requireDue false)<br/>clears due
  Free --> Free: take while not due -> none
  Held --> Held: renew / retried take<br/>lease = now + 10 min
  Held --> Held: other take -> busy
  Held --> Free: release finished=true
  Held --> Free: release finished=false<br/>sets due
  Held --> Free: forced release (reason)<br/>sets due
  Held --> Free: lease ended (seen at next request)<br/>sets due
```

A person's `patchmill triage`, and what stops it:

```text
patchmill triage
  holdTriageLock(holder=os user, requireDue=false)
    busy  -> print holder, exit 1
  every 60 s: renew
    lock-conflict -> abort lock.signal -> Pi session stops
  runTriage(signal = Ctrl-C + lock.signal, beforeWrite = renew)
    for each candidate
      Pi session -> result
      for each new blocker: closesDependencyLoop?  -> yes: warn, skip issue
      beforeWrite (renew, fails closed) -> addIssueDependency
      beforeWrite (renew, fails closed) -> setStatus
  release(finished = returned && !aborted && no --issue)
```

## Companion artifacts

- `GLOSSARY.md`: [Triage lock](../../GLOSSARY.md)

## Planning review

### Review 1 (combined: spec and plan)

- Scope: this document together with the plan
  `docs/plans/2026-12-06-issue-359-add-the-leased-triage-lock-to-the-control-plane-plan.md`.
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

- Scope: this document together with the plan
  `docs/plans/2026-12-06-issue-359-add-the-leased-triage-lock-to-the-control-plane-plan.md`.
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
