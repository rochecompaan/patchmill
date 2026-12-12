# Add the Event ledger interface and the clone-local backend

Issue: [#233](https://github.com/rochecompaan/patchmill/issues/233), part of
[#230](https://github.com/rochecompaan/patchmill/issues/230).

There is no parent spec. The tracker #230 gives the slice decisions. The
resolution of [#149](https://github.com/rochecompaan/patchmill/issues/149) gives
the ledger contract. Where #149 assumes one coordinator, Run recovery state, or
an Issue run ID, #230 and this issue win. This spec also departs from #149 in
two places, on purpose: a missing ledger is created (decision 10), and an
unknown event type fails a read (decision 8).

## Intent

A Runner must record facts that budgets, controls, and status can trust. Later
slices add usage (#234), budget windows (#235), runner events in the loop
(#236), controls and status (#237), and a control-plane backend (#491). They all
need one **Event ledger** with one interface.

This slice adds that interface, its first backend, and a contract test suite
that every backend must pass. The first backend is a SQLite file local to the
clone. The slice also makes `patchmill run` open the ledger before it does work,
so that a corrupt ledger stops the Runner early.

## Goals

- One `EventLedger` interface in `src/ledger/`. Callers never open a database.
- Batch append in one transaction, with idempotency keys and contiguous Ledger
  positions that the backend assigns.
- Cursor reads ("events after this position") and a small summary read.
- A versioned event catalog. Each type validates its payload. Readers upcast
  supported old versions and reject unsupported ones.
- The four initial event types: runner started, runner stopped, Run attempt
  started, and Run attempt finished.
- The clone-local backend: built-in `node:sqlite`, WAL mode, one file in the
  canonical Git common directory.
- `patchmill run` fails closed on a corrupt or unsupported ledger. It never
  replaces an existing ledger.
- One backend contract test suite, run here with real SQLite.

## Non-goals

- Appending events at runtime. `patchmill run` opens the ledger but appends
  nothing. #236 records runner and Run attempt events (maintainer decision).
- Usage events (#234), budgets (#235), controls (#237), and the control-plane
  backend (#491).
- An integrity-check, backup, or reset command. To reset, an operator moves the
  file aside by hand.
- Retention, compaction, or deletion of events. Events are kept permanently.
- Stored (materialized) summaries. This slice computes its summary at read time.
- Notification hooks.

## Constraints

- No new npm dependencies. Node 24 includes `node:sqlite`, and
  `src/control-plane/store.ts` already uses it.
- `npm test`, `npm run lint`, and `npm run build` pass.
- The ledger never decides the phase of an issue (#230). The kernel still
  derives the phase from Git and the host.

## Analysis

**Domain modeling.** `GLOSSARY.md` already defines **Event ledger**, **Ledger
event**, **Ledger position**, **Run attempt**, **Runner**, and **Lifetime
lock**. This design uses those terms without change. The design adds no glossary
term. **Idempotency key**, **event catalog**, and **clone-local backend** are
implementation names, not domain terms, so they stay out of the glossary.

One naming conflict exists in the code. `runOneIssue` calls its per-entry ID
`runId` (`src/kernel/run-once.ts`, `newRunId` in `src/kernel/names.ts`). Each
call makes a new run directory, so that value identifies a **Run attempt**, not
an **Issue run**. #149 used `runId` for the Issue run. The ledger envelope uses
the glossary term: the field is `runAttemptId`, and it holds the value that the
code calls `runId`. The envelope has no Issue run ID, because the issue does not
ask for one. This slice does not rename `runId` in the kernel.

The relationship to other contexts is single-context. The ledger is a new module
inside the one Patchmill context. It reads nothing from `WorkflowState` and
writes nothing to it.

**Codebase design.** The slice adds one deep module, the Event ledger, with an
external seam at the `EventLedger` interface. Two adapters justify the seam: the
clone-local backend now, and the control-plane backend in #491. The backend
contract suite is the test surface for both. See [Modules](#modules).

**Frontend design.** It does not apply. No page or console output changes, apart
from three new stderr lines from `patchmill run`: two failure lines and the
creation notice.

**ADRs.** The repository has no ADR directory. The storage location and the
fail-closed rule come from #149 and this issue, so no new trade-off needs an
ADR.

## Approaches

1. **One async interface with a catalog, and SQLite behind it (chosen).** The
   interface returns promises, so that the HTTP backend of #491 fits behind it
   without a change. The event catalog holds validation and upcasting, so every
   backend applies the same rules.
2. **A synchronous interface over `DatabaseSync`.** This is simpler today. But
   #491 talks to the control plane over HTTP and must be async, so every caller
   would change later.
3. **Append-only JSON lines file.** This needs no SQL. But atomic batches,
   unique idempotency keys, concurrent writers, and corruption detection would
   all be custom code. SQLite gives them already, and #149 chose SQLite.

## Decisions

The maintainer approved decisions 1 and 2, and the announcement in decision 10.
The planner made the other decisions.

1. **No runtime events in this slice.** `patchmill run` opens the ledger after
   it takes the Lifetime lock, and closes it when it stops. It appends nothing.
   #236 adds the appends.
2. **Summary.** `summary()` returns the `ledgerId`, the head position, the
   latest lifecycle of each runner instance, and the open Run attempts. The
   backend computes it at read time. Later slices extend it.
3. **Async interface.** Every method returns a promise. This matches the #491
   backend.
4. **The backend assigns identity and order.** The backend assigns `eventId` (a
   random UUID), `position`, `recordedAt`, `ledgerId`, and `schemaVersion`. The
   caller supplies all other envelope fields and the idempotency key.
5. **What "identical" means for a replay.** Two appends with one idempotency key
   are identical when these fields are equal: `type`, `payload`, `occurredAt`,
   `issue`, `runAttemptId`, `correlationId`, and `causationId`. The comparison
   uses the stored event after it is upcast to the current version. Runner
   identity and `recordedAt` are not compared. A new Runner process can then
   re-append a fact safely, as the #234 catch-up needs.
6. **All-or-nothing batches.** If one event in a batch is invalid or conflicts,
   the backend rejects the whole batch and writes nothing. In a batch, new
   events and identical replays can mix. Each replay returns the earlier event.
7. **Appends use the current version.** The caller does not choose the schema
   version. The catalog's current version of the type is stored.
8. **Unsupported events fail the read.** A read that meets an unknown type, or a
   version that the catalog cannot upcast, fails with `unsupported-event`.
   Startup does not read all events. Later safety-relevant slices can check
   their own types at startup. #149 let an unknown audit-only event stay
   visible. This slice has no audit-only types, so the strict rule is simpler
   and safe. #491 can relax it for mixed Patchmill versions on one shared
   ledger.
9. **Location.** The file is `<git-common-dir>/patchmill/ledger.sqlite`, next to
   the Lifetime lock file `run.lock`. Linked worktrees share it. Separate clones
   do not.
10. **Create only when absent.** The backend creates a ledger only when the path
    does not exist. It builds the new file under a temporary name and then links
    it to the final path. A crash cannot leave a half-built file at the final
    path. Any existing file, also an empty one, must be a valid ledger. #149
    said that a missing ledger stops Patchmill. That rule would block the first
    start, so this slice creates the ledger instead. `patchmill run` announces
    each creation on stderr, so that an operator sees when a ledger starts over
    (maintainer decision).
11. **Mode selection.** `StateTrackingMode` gets `openEventLedger`. Labels and
    local modes open the clone-local backend. Control-plane mode rejects with a
    reference to #491. `patchmill run` already refuses control-plane mode, so
    that branch is not reached yet.
12. **Open Run attempt cases go to #236.** `runOneIssue` can return
    `claimed-elsewhere` after it makes a Run attempt ID, and it can throw.
    `RunOnceOutcome` also does not carry the Run attempt ID. #236 decides how to
    record these cases, and it can change version 1 of `run-attempt.finished`,
    because nothing appends it before #236.

## Modules

### Event ledger interface (`src/ledger/types.ts`)

```ts
type RunnerIdentity = { name: string; instanceId: string };

type NewLedgerEvent = {
  type: LedgerEventType;
  payload: unknown; // validated by the catalog
  idempotencyKey: string;
  occurredAt: string; // ISO 8601, as made by Date.prototype.toISOString
  runner: RunnerIdentity;
  issue?: number;
  runAttemptId?: string;
  correlationId?: string;
  causationId?: string;
};

type LedgerEvent = Omit<NewLedgerEvent, "idempotencyKey"> & {
  eventId: string;
  position: number;
  schemaVersion: number;
  recordedAt: string;
  ledgerId: string;
  idempotencyKey: string;
};

type AppendedEvent = { event: LedgerEvent; replayed: boolean };

type RunnerSummary = {
  name: string;
  instanceId: string;
  startedAt: string; // occurredAt of its latest runner.started
  stopped?: { at: string; result: "stopped" | "fatal" }; // occurredAt, payload
};

type OpenRunAttempt = {
  issue: number;
  runAttemptId: string;
  runner: RunnerIdentity;
  startedAt: string; // occurredAt of run-attempt.started
  position: number;
};

type LedgerSummary = {
  ledgerId: string;
  position: number; // head position; 0 when the ledger is empty
  runners: RunnerSummary[]; // latest lifecycle per runner instance
  openRunAttempts: OpenRunAttempt[]; // started, not finished
};

interface EventLedger {
  readonly ledgerId: string;
  append(events: readonly NewLedgerEvent[]): Promise<AppendedEvent[]>;
  readAfter(
    position: number,
    options?: { limit?: number },
  ): Promise<LedgerEvent[]>;
  summary(): Promise<LedgerSummary>;
  close(): Promise<void>;
}
```

`LedgerEvent` is a discriminated union on `type` in the code, so that a payload
has its exact type. The sketch above shows only the shared envelope.

What callers must know:

- **Ordering.** Positions start at 1 and have no gaps. A later append always has
  higher positions. Timestamps do not define order.
- **Append.** `append` validates every event, then commits all events in one
  transaction, or nothing. It returns one result for each input, in input order.
  An empty batch returns `[]` and writes nothing. All new events in one batch
  share one `recordedAt`.
- **Idempotency.** Each `idempotencyKey` is unique in the ledger. Decision 5
  defines "identical". In one batch, a repeated key works the same way as a
  repeated key across batches.
- **Reads.** `readAfter(p)` returns events with a position greater than `p`, in
  ascending order. The default `limit` is 500. Callers page with the position of
  the last event. Each returned event has the current version of its type.
- **Summary.** `summary()` reads payloads with the same upcast-or-reject rule as
  `readAfter`, so it can also fail with `unsupported-event`. A runner instance
  is stopped only when its latest lifecycle event is `runner.stopped`.
- **Open.** A backend's open function checks its store before it resolves. A
  corrupt or unsupported store makes the open reject, never a later call.
- **Errors.** Every failure that callers handle is an `EventLedgerError` with a
  `code`. An error from a clone-local open also has the ledger `path`:
  - `corrupt`: the file is not a valid ledger, or SQLite reports damage.
  - `unsupported-ledger`: the database schema version is newer than this
    Patchmill knows.
  - `unsupported-event`: a stored event has an unknown type, or a version that
    the catalog cannot upcast.
  - `invalid-event`: an appended event fails envelope or payload validation.
  - `idempotency-conflict`: an idempotency key exists with different content.
  - `closed`: the caller used the ledger after `close()`. A repeated `close()`
    resolves and does nothing.
- **Concurrency.** Many handles can append to one ledger at the same time.
  Positions stay contiguous. Today only the Runner opens the ledger, because the
  Lifetime lock allows one Runner for each clone.

What stays hidden: SQL, tables, the transaction mode, the fingerprint used to
compare replays, the creation protocol, and how the summary is computed.

### Event catalog (`src/ledger/catalog.ts`, `src/ledger/events.ts`)

The catalog maps each event type to its definition:

```ts
type EventDefinition = {
  type: string;
  version: number; // current version, starting at 1
  oldestVersion: number; // oldest stored version that readers accept
  envelope: { issue: boolean; runAttemptId: boolean }; // required fields
  parse(payload: unknown): unknown; // current version; throws on bad input
  upcast: Record<number, (payload: unknown) => unknown>; // n -> n + 1
};
```

The catalog validates appends and upcasts reads. A backend receives the catalog
when it opens. Production code uses `EVENT_CATALOG`. The contract tests also
open a ledger with a second catalog, which has a later version of one test type
and an upcaster. This is the only way to prove that upcasting works while every
production type is at version 1.

Validation is hand-written, like the existing record parsers in
`src/state/records.ts`. The envelope rules are:

- `idempotencyKey`, `runner.name`, and `runner.instanceId` are non-empty
  strings.
- `occurredAt` is a string that `new Date(value).toISOString()` returns
  unchanged.
- `issue` is a positive integer.
- `runAttemptId`, `correlationId`, and `causationId` are non-empty strings.
- The fields that the type requires are present.

Initial types, all at version 1 (`src/ledger/events.ts`):

| Type                   | Requires                | Payload                                                                                            |
| ---------------------- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| `runner.started`       | none                    | `{ pid: number; host: string }`                                                                    |
| `runner.stopped`       | none                    | `{ result: "stopped" }` or `{ result: "fatal"; reason: string }`                                   |
| `run-attempt.started`  | `issue`, `runAttemptId` | `{}`                                                                                               |
| `run-attempt.finished` | `issue`, `runAttemptId` | `{ status: "completed" }`, `{ status: "paused" }`, or `{ status: "stopped"; label: OutcomeLabel }` |

`runner.stopped` mirrors `RunnerShellResult` in `src/kernel/runner/shell.ts`.
`run-attempt.finished` mirrors the `RunOnceOutcome` statuses that end a started
Run attempt (`src/kernel/run-once.ts`) and `OutcomeLabel`
(`src/kernel/verify.ts`). Payload parsers reject unknown keys, so that an
accidental field is an error and not silent data.

### Clone-local backend (`src/ledger/clone-local.ts`)

```ts
function openCloneLocalLedger(input: {
  path: string;
  now: () => Date;
  catalog?: EventCatalog; // EVENT_CATALOG by default
  /** Called once, only by the open that created the file. */
  onCreate?: (created: { path: string; ledgerId: string }) => void;
}): Promise<EventLedger>;
```

Open:

1. If `path` does not exist, create a ledger. Make the directory with mode
   `0700`. Build the database in a temporary file in the same directory, in
   rollback mode, so that the main file holds every commit: the schema, schema
   version 1, and a new `ledgerId`. After the commit, switch it to WAL mode,
   which changes only the header. Close it, then `link` it to `path`. If `link`
   fails with `EEXIST`, another process created the ledger first, so use that
   one. Remove the temporary file in both cases. Call `onCreate` only after a
   successful `link`.
2. Open `path`. Before any write, check in this order: `PRAGMA quick_check`,
   then the schema version, then the tables (every column, the integer primary
   key, and the unique `event_id` and `idempotency_key`), then the `meta` row
   and its `ledgerId`. A newer schema version must give `unsupported-ledger`
   even when its tables differ. Map each failure to `corrupt` or
   `unsupported-ledger`. A non-SQLite file, an empty file, a SQLite file without
   the ledger schema, and a failed check all give `corrupt`. A newer schema
   version gives `unsupported-ledger`. An operational failure, such as a missing
   permission, is a plain error and not `corrupt`, so that nobody moves a valid
   ledger aside. The open never creates a file (SQLite `mode=rw`). The open
   writes nothing before these checks pass. SQLite can still move an existing
   WAL file into the database when the handle closes. That keeps all committed
   data, so it is accepted.
3. Set `busy_timeout` and `synchronous = FULL`, and switch the ledger to WAL
   mode when it is not in WAL mode yet.

Append runs in `BEGIN IMMEDIATE`. It reads the stored events with the batch's
keys, compares each replay (decision 5), and gives new events the positions
after the current maximum. Then it inserts them and commits. On any error it
rolls back.

Storage guidance for the builder: one `meta` table (with `ledger_id`), the
schema version in `PRAGMA user_version`, and one `events` table. The `events`
table has `position INTEGER PRIMARY KEY`, unique `event_id` and
`idempotency_key`, columns for the envelope fields, and the payload as JSON
text. Separate envelope columns let the summary query use SQL without a parse of
every payload.

### Ledger location (`src/kernel/runner/clone-dir.ts`)

`patchmillCloneDir(repoRoot, runner)` returns
`<realpath of git-common-dir>/patchmill`. The code comes from `lifetimeLockPath`
in `src/kernel/runner/lifetime-lock.ts`, which then uses the helper for
`run.lock`. The ledger path is `join(dir, "ledger.sqlite")`.

### State-tracking mode (`src/kernel/state-tracking-mode.ts`)

`StateTrackingMode` gets one member:

```ts
openEventLedger(input: {
  repoRoot: string;
  runner: CommandRunner;
  now: () => Date;
  onCreate?: (created: { path: string; ledgerId: string }) => void;
}): Promise<EventLedger>;
```

Labels and local modes resolve the path and call `openCloneLocalLedger`.
Control-plane mode rejects with
`The Event ledger does not support control-plane mode yet (#491).`

### `patchmill run` (`src/cli/commands/run/main.ts`)

After the Lifetime lock, and before the Runner shell starts, `main` opens the
ledger through `mode.openEventLedger`. A test option `openEventLedger` replaces
it, like the existing `acquireLifetimeLock` option. If the open fails with
`EventLedgerError`, `main` prints one line and returns exit code 1. The advice
at the end depends on the error code:

```text
patchmill run: cannot use the Event ledger <path>: <message>. Patchmill does not replace an existing ledger. Move the file aside to start a new ledger.
patchmill run: cannot use the Event ledger <path>: <message>. Use a newer Patchmill.
```

The first line is for `corrupt` and every other code. The second line is for
`unsupported-ledger`, because a newer Patchmill wrote that file and its history
is still valid.

When the open creates a new ledger, `main` prints:

```text
patchmill run: created a new Event ledger <path> (ledger <ledgerId>)
```

No triage and no work pass run. The Lifetime lock is released. On every exit
after a successful open, `main` closes the ledger before it releases the lock.
Other open errors go to the existing catch path and give exit code 1.

## Visual explanation

The diagram shows who owns what, and the order of `patchmill run` startup.

```mermaid
flowchart TD
  run["patchmill run (main.ts)"] --> lock["Lifetime lock<br/>clone-dir/run.lock"]
  lock --> mode["StateTrackingMode.openEventLedger"]
  mode -->|labels, local| local["openCloneLocalLedger<br/>clone-dir/ledger.sqlite"]
  mode -.->|control-plane| cp["rejects until #491"]
  local -->|file missing| create["create in temp file, link,<br/>announce on stderr"]
  create --> check
  local --> check{"quick_check,<br/>schema version,<br/>ledgerId"}
  check -->|fails| stop["exit 1<br/>no triage, no selection<br/>file unchanged"]
  check -->|ok| shell["Runner shell<br/>(no appends until #236)"]
  subgraph ledger ["src/ledger (one interface)"]
    iface["EventLedger<br/>append / readAfter / summary / close"]
    catalog["Event catalog<br/>validate, upcast"]
    local
  end
  local -.implements.-> iface
  local --> catalog
```

An append with idempotency keys works like this:

```text
append(batch)
  validate every envelope and payload with the catalog   -> invalid-event
  BEGIN IMMEDIATE
    for each event
      key stored?   upcast stored event, compare fields  -> idempotency-conflict
                    identical -> return stored event, replayed = true
      key new       position = head + 1, eventId = uuid
  COMMIT (all new events share recordedAt)
  on any error: ROLLBACK, nothing written
```

## Testing

The backend contract suite lives in `test-support/event-ledger-contract.ts`. It
exports `eventLedgerContract(name, harness)`. The harness gives
`open(catalog?)`, which opens one shared store (again), and `corrupt()`, which
damages that store. The suite closes every handle before it calls `corrupt()`.
`src/ledger/clone-local.test.ts` runs the suite with real SQLite in a temporary
directory. #491 runs the same suite against its backend.

Contract tests:

- **Atomic batch append.** A batch of three gets positions 1, 2, 3 and one
  `recordedAt`. A batch with one invalid event fails with `invalid-event`, and
  `readAfter(0)` shows no event from it.
- **Contiguous positions.** Two handles append batches at the same time.
  Positions are 1 to N without gaps or duplicates.
- **Idempotent replay.** A repeated batch returns the same `eventId` and
  `position` with `replayed: true`, and the head does not move. A replay with
  another runner identity is identical. A replay whose payload keys are in
  another order is identical. A batch of one replay and one new event appends
  only the new event.
- **Conflicting replay.** A key with another payload fails with
  `idempotency-conflict`. A valid new event in the same batch is not written.
- **Cursor reads.** `readAfter(k)` returns only positions greater than `k`, in
  order. `limit` caps the result. A reopened ledger keeps its `ledgerId` and
  events.
- **Upcasting.** An event written with a test catalog at version 1 reads as
  version 2 with a catalog that has an upcaster. A replay of it at version 2 is
  identical.
- **Unsupported events.** A catalog without the stored type, and a catalog whose
  `oldestVersion` is above the stored version, both make `readAfter` fail with
  `unsupported-event`.
- **Fail-closed open.** After `corrupt()`, `open()` fails with `corrupt`.
- **Summary.** It reports the head, each runner's latest start and stop, and
  only the Run attempts without a finished event. It fails with
  `unsupported-event` when a catalog cannot read a stored lifecycle event.
- **Payload validation.** The initial types reject a missing required envelope
  field, an unknown payload key, and a `stopped` finish without a label.

Clone-local tests, also with real SQLite:

- A non-SQLite file, an empty file, and a SQLite file of another schema fail
  with `corrupt`. A newer `user_version` fails with `unsupported-ledger`. The
  bytes of each file are unchanged afterwards. Each error has the file `path`.
- A missing file is created, and two opens at the same time get the same
  `ledgerId`. `onCreate` runs exactly once.
- The path from `patchmillCloneDir` is the same for a linked worktree and its
  main checkout, and different for another clone.
- A call after `close()` fails with `closed`.

`patchmill run` tests in `src/cli/commands/run/main.test.ts`:

- A corrupt ledger exits 1, prints the "Move the file aside" line with the path,
  never calls the Runner shell, and releases the lock.
- An unsupported ledger exits 1 and prints the "Use a newer Patchmill" line.
- A new ledger prints the "created a new Event ledger" line.
- A clean stop closes the ledger before it releases the lock.

Mode test: control-plane `openEventLedger` rejects with the #491 message.

## Verification

- `npm test`, `npm run lint`, and `npm run build`.
- `git diff --stat main -- package.json package-lock.json npm-shrinkwrap.json`
  shows no change, so no Nix build is necessary.

## What is left to the builder

- File splits inside `src/ledger/`, if `clone-local.ts` grows past the
  module-size guidance.
- The exact SQL and the replay fingerprint, inside the rules above.
- The summary query.

## Companion artifacts

None. This slice changes no glossary entry and adds no ADR (see Analysis).

## Planning review

### Review 1 (combined: spec and plan)

- **Scope:** combined pass over this document and the other planning document of
  issue #233 (spec
  `docs/specs/2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-design.md`,
  plan
  `docs/plans/2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-plan.md`).
  No gate applies. The boundary is the start of implementation.
- **Reviewer:** canonical `reviewer` agent, model
  `claude-bridge/claude-opus-5-5`, thinking `high`. Base revision `a6167b5`
  (`main`).
- **Reviewed body SHA-256:** spec
  `da4d5c279cec06f7b6e126e71b2cbc372ed2f7fea123c83fdf4dc38ebe1181d9`, plan
  `3b3035d27fe56eeb16885b0d48992c711d8dff24f3b35442b2b1980ade291ac6`. The plan
  was compared with that spec body.
- **Survey:** the reviewer read `run/main.ts` and its tests,
  `state-tracking-mode.ts`, `lifetime-lock.ts`, `run-once.ts` (`runId` is per
  Run attempt), `shell.ts`, `control-plane/store.ts`, `tsconfig.quality.json`,
  `GLOSSARY.md`, and issues #230, #149, #234, #236, and #491. It found one deep
  module behind a small interface, with a real second adapter in #491.
- **Findings:** no blockers. Eight suggestions:
  - S1 (one failure line gave wrong advice for `unsupported-ledger`): accepted.
    The spec and plan now print "Use a newer Patchmill." for that code, with a
    test.
  - S2 (`EventLedgerError.path` appeared only in Task 4): accepted. Task 1
    declares it, and Task 3 asserts it.
  - S3 (the test-only type did not fit the closed public types): accepted. The
    contract suite uses one cast helper, and the public types stay closed.
  - S4 (validation tests went past the interface): accepted. Validation tests
    moved into the contract suite through `append`. A key-order replay case was
    added. Direct catalog tests were removed.
  - S5 (`corrupt()` timing, and when a backend checks its store): accepted. The
    suite closes handles before `corrupt()`. The spec says that an open checks
    the store before it resolves.
  - S6 (two departures from #149 were not stated): accepted. The spec records
    both. Maintainer answer to the open question: announce a new ledger on
    stderr, and do not refuse creation.
  - S7 (Run attempt cases that #236 must handle): accepted as decision 12.
  - S8 (summary timestamps and summary upcasting): accepted. The shapes use
    `occurredAt`, and `summary()` uses the upcast-or-reject rule.
- **Inspection limits:** documents only. No code ran. SQLite behavior was judged
  from documentation.
- **Confirmation:** a fresh scoped confirmation by the same agent and model
  (spec `7a91e029…`, plan `659c7a99…`) confirmed S1 to S8 and found no blockers.
  It made four suggestions, all accepted:
  - C1: the harness snippet now uses a conditional spread, because
    `exactOptionalPropertyTypes` is on.
  - C2: a repeated `close()` resolves, and it has a test.
  - C3: the open checks run in a fixed order, so a newer schema gives
    `unsupported-ledger`, and it has a test.
  - C4: the frontend sentence now counts three stderr lines.
- **Final body SHA-256:** spec
  `1b31461f2cfcd837ad0f8b7fea4fb3cfb4eb2464e4689dfa4a0d328101a9f8fd`, plan
  `e00dd5d6fd0b62be1b23f709fb66608ef234cd6dca40d3857c77d8beb5145391`. The plan
  was compared with the spec body `1b31461f…`.
- **Outcome:** ready.
