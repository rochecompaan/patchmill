# Add assignments and the `patchmill run` runner loop

Issue: [#360](https://github.com/rochecompaan/patchmill/issues/360), part of
[#356](https://github.com/rochecompaan/patchmill/issues/356).

Parent spec:
[Patchmill control-plane prototype design](2026-11-14-issue-356-patchmill-control-plane-prototype-design.md)
(`docs/specs/2026-11-14-issue-356-patchmill-control-plane-prototype-design.md`
on `origin/main`). The parent spec is the approved design. This document does
not change it. It names the parent sections that this slice delivers, and it
records the decisions that the parent spec leaves open.

Earlier slices:
[#358 design](2026-12-04-issue-358-add-the-control-plane-store-issue-copy-and-workf-design.md)
(store, issue copy, status routes, backend) and
[#359 design](2026-12-06-issue-359-add-the-leased-triage-lock-to-the-control-plane-design.md)
(triage lock). The local runner of
[#398](2026-11-21-issue-398-add-a-local-patchmill-run-loop-for-one-runner-pe-design.md)
already gives `patchmill run` a Runner shell with two seams, a Triage gate and a
Work source. This slice adds a control-plane Work source behind that seam. It
does not add a second loop.

## Parent sections delivered

- **Assignment lifecycle:** all of it.
- **Issue selection:** The rule, and Handing back an issue.
- **Control-plane storage:** the `assignments` table, its partial unique index,
  and the capacity check.
- **Control-plane protocol:** Next issue, List assignments, Complete, Abandon,
  and Pause and resume. Also the ownership check on `POST /v1/status/{n}`, which
  #358 decision 7 left to this slice.
- **Runner:** the unattended lane, Loop steps 2 to 6, Starting a run, Ownership
  and failure rules, Cleanup and completion, Restarts and lost responses, and
  Backoff.
- **Commands in control-plane mode:** `run --runner <name>`,
  `serve --max-assignments-per-runner <n>`, and `control-plane list`, `abandon`,
  `pause`, and `resume`.
- **Testing:** the selection and assignment tests under "Control-plane store and
  issue selection", the assignment routes under "Protocol", the Runner tests
  that do not need triage, terminals, or run connections, and "Completion".
- **Smoke test:** steps 1 to 8, 10, and 11.

These parts are **not** in this slice:

- The runner's triage lane, Loop step 1 (#361).
- Claim a named issue, and terminal interactive runs (#362).
- Run connections, run events, liveness in the assignment list, and the `stop`,
  `pause`, and `resume` commands that abandon, pause, and resume send to a live
  run (#363). In this slice, the pause flag only stops the next start.
- Smoke steps 9 and 12 to 14. In smoke step 5, the event resend is #363's part.
  This slice proves that assignments and status changes survive a restart.
- The control-plane Event ledger (#491).
- Conflict resolution for control-plane runners (decision 25). A follow-up issue
  delivers it.

## Analysis

**Domain modeling.** The parent's Terminology section defines **Assignment**,
**Runner capacity**, and **Issue selection**. This slice adds them to
`GLOSSARY.md`. The glossary already has **Runner**, **Work source**, **Pass
result**, and **Lifetime lock** from #398. The glossary's **Selection skill**
and **Selection gate** stay separate from Issue selection. A Selection skill
orders issues in `runOneIssue`'s own selection, which control-plane mode does
not use, because the control plane selects. "Hand-back" is a protocol detail of
Abandon, not a glossary term.

**Codebase design.** This slice adds one deep module, the **control-plane Work
source**. It hides the whole runner pass: the assignment list, completion
checks, own work first, the next issue, the per-issue lock, the ownership check,
hand-back, and the backoff of each assignment. The Runner shell does not change.
The store, API, and client gain assignment operations in the same pattern as the
triage lock in #359. The vocabulary of `.patchmill/skills/codebase-design`
applies.

**Frontend design.** It does not apply. The web page does not change.

## Decisions this slice records

The maintainer answered points 1 and 2 in the planning chat. Points 3 to 26 are
planner decisions that the parent spec leaves open and a builder needs. The
maintainer's approval of this spec covers them.

1. **No Event ledger in control-plane `run`.** Since #519, `patchmill run` opens
   the Event ledger, and the control-plane mode rejects it until #491. In
   control-plane mode, `patchmill run` runs without an Event ledger. Nothing
   appends to the ledger yet, so nothing is lost. The mode's `openEventLedger`
   gives `undefined`, and `run` skips the open and the close.
2. **The smoke test runs in one process.** `createHost` builds only real
   providers. So `npm run smoke:control-plane` is one Node script. It uses the
   real store and API on a real port, the real HTTP client, and two
   control-plane Work sources. Each runner has its own git checkout of one bare
   remote. The repository is the file-backed `FakeHost` in `test-support/`. Runs
   use the real `runOneIssue` with `test-support/fake-pi.mjs`. A runner restart
   makes a new Work source. A control-plane restart closes the API and the store
   and opens them again on the same database file. No production code gains a
   fake provider.
3. **No triage in control-plane `run` yet.** The triage lane is #361. Until
   then, the control-plane mode's Triage gate never grants, and people run
   `patchmill triage`. Each mode now gives its Triage gate. Label and local
   modes keep `localTriageGate`.
4. **The runner name.** `patchmill run` takes `--runner <name>`, or else
   `PATCHMILL_RUNNER`. The flag wins. In control-plane mode a missing name is an
   error. In label and local modes, a runner name from either source is an
   error, because those runners have no name. A name is 1 to 200 characters from
   `A-Z`, `a-z`, `0-9`, `.`, `_`, and `-`.
5. **The Lifetime lock stays in every mode.** One checkout has one runner
   process. The parent's rule "one runner name, one checkout" adds to this.
6. **Capacity.** `serve --max-assignments-per-runner <n>` takes a whole number
   from 1 to 100. The default is 3. It is a control-plane flag, so other modes
   refuse it, as #358 does for `--db`. The store gets the cap when it opens.
7. **Selection eligibility.** Selection takes open issues with status `ready`
   and no active or completed assignment. The issue's dependency state must be
   `read`, and every dependency must be closed and in this repository. A state
   of `unknown` or `unreadable` counts as blocked (#358 decision 6). Older
   issues come first, by `createdAt`, then by number. A new `active` assignment
   appends `inProgress` with the runner's name, in the same transaction.
8. **Abandon by a runner and by an operator.** The abandon body has `requester`,
   `reason`, and an optional `runner`. With `runner`, it is a hand-back: the
   runner must own the assignment, and the control plane first downloads the
   issue again. Without `runner`, it is an operator abandonment, and nothing is
   downloaded. Both append `ready` with the reason as the summary. A hand-back's
   status change records the runner's name. An operator's has no runner. The log
   records the requester.
9. **The hand-back download.** Issue download gains `fetchIssue(n)`. It
   downloads one issue and its dependency links, and stores nothing. The store's
   `handBack` then stores that copy, abandons the assignment, and appends
   `ready`, in one transaction. If the download fails, the answer is 502
   `download-failed`, and nothing changes. `syncIssue(n)` becomes `fetchIssue`
   plus `replaceIssue`, so it behaves as today.
10. **The status ownership check.** A status write with `runner` is a 409
    `ownership-conflict` unless that runner holds the issue's active assignment.
    This covers the parent's case, another runner's assignment, and also an
    issue with no active assignment, for example after an operator abandoned it.
    The parent spec does not name that second case. This slice fails closed
    there, as the parent's goal "Runners fail closed when the control plane
    cannot confirm ownership" asks. The check is in the status write's
    transaction. A write without `runner`, as from triage, is not checked. The
    checks run in this order: `not-found`, then a repeated write ID, then
    ownership, then the revision. An abandonment appends `ready` and so changes
    the revision. So the ownership check must come before the revision check, or
    the old run gets `revision-conflict` and does not stop.
11. **New error codes.** `ownership-conflict` covers a status write or an
    assignment action from a runner that does not hold the active assignment.
    `lifecycle-conflict` covers an action on a completed or abandoned assignment
    that the parent calls a conflict. Both are 409. `at-capacity` and `none` are
    results, not errors. An unknown assignment is 404 `not-found`.
12. **The list route.** `GET /v1/assignments` accepts `runner` and `state`.
    `state` defaults to `active` and accepts only `active` in this slice. Each
    row has the assignment, the issue's title and current status, and the
    issue's `state`. Rows have no `live` field until #363 adds it.
13. **The ownership check before a start** uses the list route with the runner's
    name. The protocol needs no new route. An assignment that is missing from
    the list, or is paused or interactive, does not start.
14. **Pause and resume** take `requester`. They change only the flag and
    `updated`, and log the requester. A paused assignment does not start. A run
    that is in progress continues until #363 sends it `pause`.
15. **One pass of the Work source** is Loop steps 2 to 5. It ends after at most
    one Run attempt. The pass result is `worked` when it ran an attempt or
    completed an assignment. It is `idle` when it did neither, and also after a
    hand-back, so that the idle backoff stops a loop of assign, refuse, and hand
    back. It is `fatal` on `claimed-elsewhere`, and on a `repository-conflict`
    or `ownership-conflict` from any client call of the pass: the list, next,
    complete, hand-back, or a backend (decision 18). A transport error, a 503,
    or a 502 on a run's hand-back throws (a completion check's hand-back waits,
    decision 26), which the shell treats as a failed pass with the error
    backoff. When the stop signal has fired, the pass result is `idle`
    ("stopping"), whatever `runOneIssue` returned. A stop never leads to a
    hand-back.
16. **The backoff of each assignment.** A new setting, `run.waitBackoff`, with
    `initialSeconds` 60 and `maxSeconds` 900 by default, sets the next-check
    time of one assignment. It applies after a completion check of a `done` or
    closed issue that keeps waiting, a `kept` or `skipped` cleanup, a hand-back
    that keeps the assignment, a held per-issue lock, and a run that stops with
    `inProgress`. Each assignment has its own streak, kept in memory. A run that
    makes progress, or a status change, resets that streak. `run.idleBackoff`
    stays the no-work wait, and `run.errorBackoff` stays the wait after a failed
    pass. The reconnect delay is #363's.
17. **No Needs Info streak rule in control-plane mode.** In the local Work
    source, the third Needs Info stop in a row is an error pass. In
    control-plane mode a Needs Info stop keeps its assignment, which holds
    capacity, so Runner capacity limits the runaway that the streak rule stops.
    A publication error is still a failed pass, as in the local Work source.
18. **The run's workflow backend.** Each Run attempt gets its own
    `ControlPlaneWorkflowState`. It uses the outage policy `wait`, with the
    run's signal, and sends the runner's name with each status write. The
    backend gains an optional `runner` input for this. The completion check's
    backend uses `fail` and also sends the runner's name. Other commands keep
    `fail` and send no runner.

    The backend also gains an optional `onConflict(error)` input. It calls it
    with the original `ControlPlaneError` before it wraps a conflict as today.
    `runOneIssue` turns a failed status write into a `needsInfo` stop or a
    publication error string, so the cause is lost on the way out. The Work
    source records each conflict code that the run's backend reports. After the
    run, a recorded `ownership-conflict` or `repository-conflict` makes the pass
    `fatal`, whatever the outcome was. The completion check's backend reports to
    the same record, so these conflicts there make the pass `fatal` too. A
    question comment that the run posted before its refused status write stays
    on the issue. This is the same order as in local state mode.

19. **"Work started" for a hand-back** means the checkout has a local branch, a
    remote-tracking branch, or a worktree on a branch that
    `isIssueBranch(n, branch)` accepts: `agent/issue-<n>` or
    `agent/issue-<n>-<slug>`. This covers implementation and planning branches,
    and `agent/issue-70` does not count for issue 7. The runner fetches `origin`
    first, with `KernelGit`. A hand-back reason is cut to 1000 characters, the
    route's limit.
20. **A closed issue without a merge.** When no work started (decision 19), the
    completion check hands the assignment back, as the parent's hand-back rule
    says, with the reason "Issue #N closed before work started." A stop signal
    skips this hand-back (decision 15). When work started, the assignment stays.
    The runner reports it once per runner start, kept in memory, and backs off
    with `run.waitBackoff`.
21. **`done` without proof.** If the completion check finds status `done`, and
    the facts are neither a merged pull request nor a review wait, the runner
    records `needsInfo` with the review wait's summary: "The pull request no
    longer proves implementation completion for issue #N."
22. **Documentation.** README and the site's "Run unattended" and configuration
    pages document control-plane mode now that it can run work. #358 decision 13
    left this to #360. The refusal texts of `release` and plain `run-once` drop
    "(#360)".
23. **The Retro on a merge.** `runOneIssue`'s sweep runs the unattended Retro
    for each merge it confirms. The completion check usually confirms the merge
    first, so the sweep then finds nothing. So the completion check runs the
    same Retro, `runUnattendedRetro` with `{ kind: "merged", pullRequest }`,
    when its cleanup result has `merged` and the signal has not fired. It does
    this under the per-issue lock, before `completeAssignment`, as the sweep
    does. When the signal has fired, the check does not complete the assignment.
    The next check after a restart gets `cleaned` again, and then runs the Retro
    and completes.
24. **Abandoning a running assignment, until #363.** The parent sends `stop` to
    a live run when an operator abandons its assignment. Run connections are
    #363's. Until then the run continues. Its next status write is refused
    (decision 10), and its runner stops for operator action. The docs and the
    `control-plane abandon` output tell the operator to stop the runner first
    when the issue is running.
25. **No Conflict resolution in control-plane mode yet.** The maintainer chose
    to defer it. Conflict resolution (#416) came after the parent spec.
    `runOneIssue` searches for conflicts only when it selects its own issue, and
    the control-plane runner always names the issue. So a `done` assignment
    whose pull request conflicts with the base waits for review and keeps its
    place under the runner's cap. A follow-up issue adds Conflict resolution to
    the control-plane runner. Until then, the docs say that a person resolves
    such conflicts, or abandons the assignment.
26. **A failed completion check.** When `collectFacts` returns
    `ambiguous-branches`, or the check throws an error that is not a
    `ControlPlaneError` conflict, the runner logs the error, sets that
    assignment's re-check time (decision 16), and goes on with the pass. One
    assignment that needs a person never blocks the runner's other work. A
    failed hand-back from the completion check (decision 20), for example a 502,
    follows the same rule.

    Exception: the backend wraps a conflict as a plain error (decision 18). So
    after each completion check, the Work source looks at the conflict record
    first. A recorded `ownership-conflict` or `repository-conflict` ends the
    pass as `fatal` at once, before step 3, whatever the check returned.

## Modules

```text
src/control-plane/
├── schema.ts               # + migration 3: assignments
├── assignment-store.ts     # new: assignment SQL, called only by the store
├── store.ts                # + assignment operations, ownership check
├── api-assignments.ts      # new: assignment routes
├── api-server.ts           # + routes, + codes
├── issue-download.ts       # + fetchIssue
├── protocol.ts             # + assignment types and codes
└── client.ts               # + assignment methods
src/kernel/runner/
├── control-plane-work-source.ts  # new: the runner pass (deep module)
├── assignment-completion.ts      # new: completion check of one assignment
├── issue-work.ts                 # new: "work started" check for hand-back
└── assignment-schedule.ts        # new: next-check time of each assignment
src/kernel/state-tracking-mode.ts # run answer: work source, triage gate, ledger
src/cli/commands/run/main.ts      # --runner, optional ledger
src/cli/commands/control-plane/   # list, abandon, pause, resume
scripts/smoke-control-plane.ts    # new
```

### Store

Migration 3 adds the parent's table:

```sql
CREATE TABLE assignments (
  id TEXT PRIMARY KEY,          -- randomUUID()
  issue INTEGER NOT NULL,
  runner TEXT NOT NULL,
  state TEXT NOT NULL,          -- active | completed | abandoned
  mode TEXT NOT NULL,           -- unattended | interactive
  paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  abandoned_at TEXT,
  abandoned_by TEXT,
  abandon_reason TEXT
);
CREATE UNIQUE INDEX one_active_assignment
  ON assignments (issue) WHERE state = 'active';
CREATE INDEX assignments_by_runner ON assignments (runner, state, created_at);
```

`ControlPlaneStore.open` takes `maxAssignmentsPerRunner`, default 3. Each
operation below is one `BEGIN IMMEDIATE` transaction. The SQL is in
`assignment-store.ts`, like `triage-lock-store.ts`.

| Operation                                       | Results                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| `nextAssignment({ runner, mode })`              | `assigned` with the assignment and issue; `none`; `at-capacity`     |
| `assignments({ runner? })`                      | active rows, by runner then `created_at`                            |
| `completeAssignment({ id, runner })`            | the record; `ownership-conflict`; `lifecycle-conflict`; `not-found` |
| `abandonAssignment({ id, requester, reason })`  | the record; `lifecycle-conflict`; `not-found`                       |
| `handBack({ id, runner, reason, issue, deps })` | as abandon, plus `ownership-conflict`; stores the fresh copy first  |
| `pauseAssignment` / `resumeAssignment`          | the record; `lifecycle-conflict`; `not-found`                       |
| `assignment(id)`                                | the record in any state, or `undefined`. A read only.               |
| `appendStatus` (existing)                       | + `ownership-conflict` when `runner` is set and does not hold it    |

- **Next** counts the runner's active assignments in every mode and pause state
  first. Then it applies decision 7.
- **Complete** of a record that this runner already completed returns it without
  change.
- **Abandon and hand-back** of an already abandoned record return the stored
  record. The reason does not change. An abandonment of an active record appends
  `ready` (decision 8).
- **Pause and resume** are idempotent on an active record.

### API

`src/control-plane/api-assignments.ts` adds the routes. Every route needs the
token and the repository key, as #358 decision 8 gives.

| Route                                | Body or query                            | 200 answer                                                                                     |
| ------------------------------------ | ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `POST /v1/assignments/next`          | `runner`, `mode`                         | `{ result: "assigned", assignment, issue }`, `{ result: "none" }`, `{ result: "at-capacity" }` |
| `GET /v1/assignments`                | `?repository=&runner=&state=active`      | `{ assignments: AssignmentRow[] }`                                                             |
| `POST /v1/assignments/{id}/complete` | `runner`                                 | `{ assignment }`                                                                               |
| `POST /v1/assignments/{id}/abandon`  | `requester`, `reason`, optional `runner` | `{ assignment }`                                                                               |
| `POST /v1/assignments/{id}/pause`    | `requester`                              | `{ assignment }`                                                                               |
| `POST /v1/assignments/{id}/resume`   | `requester`                              | `{ assignment }`                                                                               |

- `runner` and `requester` follow the existing ID rule. `reason` is non-blank,
  at most 1000 characters. `mode` is `unattended` or `interactive`. An `id` that
  is not a UUID is 400.
- `AssignmentRow` is the assignment plus `title`, `status`, and `issueState`.

### Client

`ControlPlaneClient` gains `nextAssignment`, `assignments`,
`completeAssignment`, `abandonAssignment`, `pauseAssignment`, and
`resumeAssignment`, with typed results and the existing `ControlPlaneError`
kinds. A new type, `AssignmentClient`, picks the methods that the Work source
uses, as `TriageLockClient` does. The in-memory `FakeClient` in `test-support/`
gains them too.

### Control-plane Work source

```ts
controlPlaneWorkSource(input: {
  config: PatchmillConfig;
  deps: RunOnceDeps;              // host, git, runner, repoRoot, output, now
  runOneIssue: typeof runOneIssue;
  client: ControlPlaneClient;     // assignments, and the run backend
  runnerName: string;
  backoff: BackoffDelay;          // run.waitBackoff
  random(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>; // for outage waits
  acquireLock?: typeof acquireLock;                       // tests
  cleanup?: typeof cleanupMergedIssue;                    // tests
  hasIssueWork?: typeof hasIssueWork;                     // tests: git
  retro?: (issue: number, end: RetroEnd) => Promise<void>; // tests
}): WorkSource
```

A pass does Loop steps 2 to 5:

1. **List** the runner's active assignments. A failure throws.
2. **Check for completion.** For each assignment whose status is `done`, or
   whose issue is closed, or that is `inProgress` with no run in this process,
   and whose next-check time has passed: take the per-issue lock without
   waiting, or skip it. Collect facts. A merged pull request leads to
   `cleanupMergedIssue` under that lock, and then the Retro (decision 23). Only
   `cleaned` leads to `completeAssignment`. The warnings of the result go to the
   log. `done` without proof records `needsInfo` (decision 21). A `done` or
   closed issue that is not merged waits (decision 16). An open `inProgress`
   issue that is not merged, of an unpaused unattended assignment, gets no
   re-check time: it goes on to step 3 in the same pass. An interactive or
   paused one waits (decision 16), because step 3 cannot start it. A closed
   issue with no work started is handed back (decision 20). A failed check waits
   (decision 26). An interactive assignment gets the same check.
3. **Own work first.** Take the oldest unpaused unattended assignment whose
   status is `ready` or `inProgress`, whose issue is open, and whose next-check
   time has passed. Start it (below).
4. **Next issue.** Only when step 3 found nothing, ask for the next issue with
   mode `unattended`. `none` and `at-capacity` end the pass as `idle`.
   `assigned` starts the new assignment.

**Starting a run:** take the per-issue lock. A held lock schedules a re-check
and ends the pass as `idle`. Under the lock, list the assignments again and
confirm that the assignment is still active, owned, unattended, and unpaused
(decision 13). On a failed list, release the lock and throw. Then call
`runOneIssue(config, { ...deps, workflow }, { issue, heldLock, signal })` with a
new backend (decision 18). Release the lock after the run.

**Outcomes:**

The rows apply in order. The first row that matches decides.

| `runOneIssue` outcome           | Pass result                                                                |
| ------------------------------- | -------------------------------------------------------------------------- |
| any, after the stop signal      | `idle` ("stopping"); no hand-back, no completion                           |
| any, with a recorded conflict   | `fatal` for `ownership-conflict` or `repository-conflict` (decision 18)    |
| `completed`, `stopped`          | `worked`; a publication error throws; `inProgress` sets a re-check         |
| `refused`, `no-work`, no work   | hand back with the reason, then `idle` (decision 15)                       |
| `refused`, `no-work`, work done | keep; re-check later; `idle`                                               |
| `claimed-elsewhere`             | `fatal`; the assignment stays                                              |
| `paused` without a stop         | `fatal`, as the local Work source                                          |
| a thrown `ControlPlaneError`    | `fatal` for `repository-conflict` and `ownership-conflict`; else it throws |

The shell already stops on `fatal`, waits on `idle`, and applies the error
backoff to a throw. A stop never abandons or completes an assignment. The Work
source keeps no file. A new Work source after a restart finds every assignment
through the list.

### State-tracking mode

The mode's `run` answer becomes:

```ts
run:
  | {
      allowed: true;
      needsRunnerName: boolean;
      createWorkSource(input: WorkSourceInput): WorkSource;
      createTriageGate(input: { intervalMs: number; now: () => Date }): TriageGate;
    }
  | { allowed: false; reason: string };
openEventLedger(input): Promise<EventLedger | undefined>;
```

`WorkSourceInput` adds `runnerName`, `env`, `random`, and `sleep` to today's
`LocalWorkSourceInput`. Label and local modes ignore them. The control-plane
mode builds the client from `env` and makes the control-plane Work source. Its
Triage gate never grants (decision 3), and its ledger is `undefined` (decision
1).

### Commands

- `patchmill run [--runner <name>]`: decision 4. In control-plane mode the start
  line names the runner.
- `patchmill serve --max-assignments-per-runner <n>`: decision 6.
- `patchmill control-plane list`: one line per active assignment, ordered as the
  route gives:
  `<id>  #<issue>  <runner>  <mode>  <status>[  paused]  since <createdAt>`.
  With none, it prints `No active assignments.`
- `patchmill control-plane abandon --assignment <id> --reason <text>`: an
  operator abandonment with the OS user name as `requester`. It prints the issue
  and its new status, and a note that a runner that is still running the issue
  stops at its next status write (decision 24).
- `patchmill control-plane pause --assignment <id>` and `resume`: print the
  assignment and its pause flag.
- A missing or blank `--reason`, or a missing `--assignment`, is an error with
  the usage text. `control-plane --help` lists every subcommand.

## Observability

The API logs each assignment change after the store commits it, through the
existing `ControlPlaneLog`, as it does for the triage lock. The store returns
whether the operation changed anything. Each line has `op` (`assign`,
`complete`, `abandon`, `hand-back`, `pause`, `resume`), the assignment ID,
issue, runner, mode, requester, and result. Next issue logs `none` and
`at-capacity` too. The runner logs each pass step with the `patchmill run:`
prefix: completion results, starts, hand-backs, re-check times, and cleanup
warnings. No line has a token or an event body.

## Testing

All tests pass the Testing Value Gate: they prove coordination, persistence,
error handling, and API contracts.

- **Store** (`assignment-store.test.ts`, on temporary SQLite files): the
  parent's selection and assignment tests that this slice owns. Two store
  instances on one database file each call `next`, and get different issues,
  checked by committed rows. `node:sqlite` is synchronous, so the API test also
  sends two `next` requests at once from a barrier. At-capacity counts both
  modes and paused assignments. Selection is oldest first and skips assigned,
  completed, blocked, cross-repository, `unknown`, and `unreadable` issues, and
  `inProgress` issues. The mode is the requested mode. Abandon appends `ready`
  and frees the issue for another runner. A runner can hand back only its own
  assignment. Hand-back stores the fresh copy in the same transaction. Pause and
  resume are idempotent and keep ownership. A status write from a non-owning
  runner fails without change. All of this survives a close and reopen.
- **API** (`api-assignments.test.ts`): results, input checks, idempotent
  complete, abandon, pause, and resume, required reasons, 409 codes, 404, list
  order, 401 without a token, the error shape, and a 502 hand-back that changes
  nothing.
- **Client** (`client.test.ts`): each method's request and typed result.
- **Work source** (`control-plane-work-source.test.ts`, with `FakeClient`, a
  fake `runOneIssue`, and an injected lock, cleanup, work check, and Retro; the
  completion check itself is the real one): every row of the outcome table. A
  stop during the run never hands back. A conflict that the run's backend
  reports is fatal even when the run returns `stopped`. An open `inProgress`
  assignment with no run is resumed in the same pass as its completion check.
  Completion checks run before the next issue. The next issue is asked only when
  no own assignment is runnable. The lock is taken before the confirm, and a
  held lock skips the issue. Paused and interactive assignments never start.
  `needsInfo`, `done`, paused, and interactive assignments still count toward
  capacity. A merge leads to cleanup and then completion, and `kept` and
  `skipped` keep the assignment. A list failure prevents a start. Conflicts are
  fatal and keep assignments. A new Work source resumes from the list alone.
  Re-check times use the injected random source.
- **Completion** (`assignment-completion.test.ts`): `cleaned` completes, and the
  Retro runs before the completion; `skipped` and `kept` do not; `done` without
  proof records `needsInfo`; a closed issue without a merge is reported once.
- **Work check** (`issue-work.test.ts`, with a git fixture): a local branch, a
  remote branch, and a worktree each count as work started.
- **Mode and CLI:** the mode answers, `--runner` rules, the run without a
  ledger, `serve --max-assignments-per-runner`, and each `control-plane`
  subcommand with a fake client. Existing label and local tests stay unchanged.
- **Smoke:** `npm run smoke:control-plane` with steps 1 to 8, 10, and 11.

## Verification

```sh
devenv shell -- npm test
devenv shell -- npm run lint
devenv shell -- npm run build
devenv shell -- npm run smoke:control-plane
```

`package.json` gains the smoke script only. No dependency changes, so the Nix
build is not required. Run it if the lock file changes.

## Visual explanation

One runner pass, as the control-plane Work source runs it:

```mermaid
flowchart TD
  L[List own active assignments] --> C{Assignment due for a completion check?}
  C -- yes --> K[Per-issue lock, facts]
  K --> M{Merged?}
  M -- yes --> CL[cleanupMergedIssue]
  CL -- cleaned --> DONE[complete]
  CL -- kept / skipped --> W[re-check later]
  M -- no, done without proof --> NI[record needsInfo]
  M -- no, done or closed --> W
  M -- no, open inProgress --> O
  M -- no, closed, no work started --> HB
  K -- check failed --> W
  K -- recorded conflict --> F
  C -- no more --> O{Own ready or inProgress, unpaused, unattended?}
  O -- yes --> S[Start a run]
  O -- no --> N[POST /v1/assignments/next]
  N -- assigned --> S
  N -- none / at-capacity --> I[idle: shell backs off]
  S --> LK{Per-issue lock}
  LK -- held --> LH[re-check later; idle]
  LK -- taken --> CF[Confirm in list] --> R[runOneIssue with held lock]
  R -- refused / no-work, no work started --> HB[hand back: abandon with runner; idle]
  R -- refused / no-work, work started --> KW[keep; re-check later; idle]
  R -- stop signal --> ST[idle: stopping]
  R -- claimed-elsewhere or recorded ownership conflict --> F[fatal]
  R -- completed / stopped --> WK[worked]
```

The assignment lifecycle in the store:

```text
nextAssignment ──► active ──complete (cleaned)──► completed
                    │  ▲
              pause │  │ resume      (flag only)
                    ▼  │
                    active, paused
                    │
     abandon (operator) or hand-back (runner, fresh copy) ──► abandoned + status ready
```

## Companion artifacts

- `GLOSSARY.md`: [Glossary](../../GLOSSARY.md). Adds **Assignment**, **Runner
  capacity**, and **Issue selection**.

## Planning review

### Review 1 (combined: spec and plan)

- Scope: this spec, the plan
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
