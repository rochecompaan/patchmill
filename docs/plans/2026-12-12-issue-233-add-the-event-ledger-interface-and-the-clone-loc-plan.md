# Event ledger interface and clone-local backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Add the `EventLedger` interface, its event catalog, the clone-local
SQLite backend, a backend contract test suite, and a fail-closed ledger open in
`patchmill run`.

**Architecture:** `src/ledger/` owns the interface, the catalog, and the
clone-local backend. `StateTrackingMode.openEventLedger` picks the backend.
`patchmill run` opens the ledger after the Lifetime lock and stops with exit 1
when the ledger is corrupt or unsupported. Nothing appends at runtime yet.

**Tech Stack:** TypeScript on Node 24, built-in `node:sqlite` (`DatabaseSync`),
`node:test`.

**Spec:**
[`docs/specs/2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-design.md`](../specs/2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-design.md)

**Plan inputs:** the spec above, with its inline Mermaid diagram and append
sketch. There is no mockup, no linked visualization, and no spec explainer.

## Global Constraints

- No new npm dependencies. `package.json`, `package-lock.json`, and
  `npm-shrinkwrap.json` stay unchanged.
- `npm test`, `npm run lint`, and `npm run build` pass.
- Callers never open the ledger database directly. Only `src/ledger/` runs
  ledger SQL.
- Ledger file: `<realpath of git-common-dir>/patchmill/ledger.sqlite`.
- Default `readAfter` limit: 500.
- Error codes: `corrupt`, `unsupported-ledger`, `unsupported-event`,
  `invalid-event`, `idempotency-conflict`, `closed`.
- Control-plane mode message:
  `The Event ledger does not support control-plane mode yet (#491).`
- `patchmill run` failure line for `corrupt` and every code except
  `unsupported-ledger`:
  `patchmill run: cannot use the Event ledger <path>: <message>. Patchmill does not replace an existing ledger. Move the file aside to start a new ledger.`
- `patchmill run` failure line for `unsupported-ledger`:
  `patchmill run: cannot use the Event ledger <path>: <message>. Use a newer Patchmill.`
- `patchmill run` creation line:
  `patchmill run: created a new Event ledger <path> (ledger <ledgerId>)`
- `patchmill run` appends no events in this slice.

## Review Focus

1. A batch that repeats one idempotency key twice with identical content must
   append one event and return it twice (second `replayed: true`). With
   different content, the batch must fail with `idempotency-conflict` and write
   nothing. Test in Task 3 (`a key repeated inside one batch`).
2. A failed open must never change the file: no WAL switch, no schema, no
   truncation of an empty file. Test in Task 3 compares bytes before and after.
3. A crash during creation must not leave a half-built ledger at the final path.
   Test in Task 3: a leftover temporary file next to a missing ledger does not
   stop creation, and the final file is valid.
4. Two concurrent first opens must agree on one `ledgerId`. Test in Task 3.
5. When the ledger open fails, the Lifetime lock is still released, and when it
   succeeds, the ledger closes before the lock releases. Tests in Task 4.

## File structure

```text
src/ledger/
├── types.ts            # envelope, EventLedger, summary types, EventLedgerError
├── catalog.ts          # EventDefinition, EventCatalog, validate, upcast, fingerprint
├── events.ts           # the four initial types and EVENT_CATALOG
├── clone-local.ts      # openCloneLocalLedger: create, check, append, read, summary
└── clone-local.test.ts # contract suite + clone-local-only tests
test-support/
└── event-ledger-contract.ts  # eventLedgerContract(name, harness)
src/kernel/runner/
├── clone-dir.ts        # patchmillCloneDir (moved out of lifetime-lock.ts)
└── clone-dir.test.ts
src/kernel/state-tracking-mode.ts   # + openEventLedger
src/cli/commands/run/main.ts        # open, fail closed, close
```

If `clone-local.ts` passes about 300 lines, move the create-and-check code to
`src/ledger/clone-local-open.ts`.

---

### Task 1: Ledger types, catalog, and the initial event types

**Files:**

- Create: `src/ledger/types.ts`, `src/ledger/catalog.ts`, `src/ledger/events.ts`
- Test: none in this task. The contract suite (Task 2) tests validation, replay,
  and upcasting through the `EventLedger` interface, and Task 3 runs it.

**Interfaces:**

- Produces (`types.ts`): `RunnerIdentity`, `LedgerEventType` (union of the four
  type strings), `NewLedgerEvent`, `LedgerEvent` (discriminated union on `type`
  with typed `payload`), `AppendedEvent`, `RunnerSummary`
  (`{ name; instanceId; startedAt: string; stopped?: { at: string; result: "stopped" | "fatal" } }`,
  both times are `occurredAt`), `OpenRunAttempt`
  (`{ issue: number; runAttemptId: string; startedAt: string; position: number; runner: RunnerIdentity }`),
  `LedgerSummary`, `EventLedger` — exact shapes in the spec's Modules section.
  `class EventLedgerError extends Error { readonly code: EventLedgerErrorCode; readonly path?: string }`.
  The public types stay closed over the four production types. Test-only types
  never widen them.
- Produces (`catalog.ts`):
  - `type EventDefinition` (spec shape) and
    `type EventCatalog = ReadonlyMap<string, EventDefinition>`.
  - `function eventCatalog(definitions: EventDefinition[]): EventCatalog`.
  - `function validateNewEvent(catalog: EventCatalog, event: unknown): { event: NewLedgerEvent; version: number }`.
    It throws `EventLedgerError("invalid-event", ...)` and returns the parsed
    payload at the current version.
  - `function upcastStored(catalog: EventCatalog, type: string, version: number, payload: unknown): { version: number; payload: unknown }`.
    It throws `EventLedgerError("unsupported-event", ...)`.
  - `function replayFingerprint(event: Pick<NewLedgerEvent, "type" | "payload" | "occurredAt" | "issue" | "runAttemptId" | "correlationId" | "causationId">): string`.
    It returns canonical JSON with sorted keys, and absent optional fields are
    left out.
- Produces (`events.ts`): `EVENT_CATALOG: EventCatalog` with `runner.started`,
  `runner.stopped`, `run-attempt.started`, and `run-attempt.finished`, all at
  version 1 with `oldestVersion` 1. Payloads are in the spec table.

- [ ] **Step 1: Implement the three modules.** Write hand-made parsers in the
      style of `src/state/records.ts`, with the envelope rules from the spec.
      `upcastStored` applies `upcast[v]` from the stored version up to the
      current version, then calls `parse`. An unknown type, a version above the
      current one, a version below `oldestVersion`, or a missing step gives
      `unsupported-event`.
- [ ] **Step 2: Type-check.** Run `npm run check:types`. Expected: PASS.
- [ ] **Step 3: Commit.**
      `git commit -m "feat(ledger): add the Event ledger types and event catalog"`

### Task 2: Backend contract suite

**Files:**

- Create: `test-support/event-ledger-contract.ts`

**Interfaces:**

- Consumes: Task 1 types and `EVENT_CATALOG`.
- Produces:

  ```ts
  type EventLedgerHarness = {
    open(catalog?: EventCatalog): Promise<EventLedger>; // same store each time
    corrupt(): Promise<void>; // damages the shared store
  };
  function eventLedgerContract(
    name: string,
    harness: (t: TestContext) => Promise<EventLedgerHarness>,
  ): void;
  ```

  The suite closes every ledger that it opens with `t.after`. Before a test
  calls `corrupt()`, it closes every handle that it opened. Test-only
  `test.noted` events go through one helper,
  `testEvent(fields): NewLedgerEvent`, which holds the only cast. Reads of them
  go through `testPayload(event: LedgerEvent): unknown`. It exports
  `TEST_CATALOG_V1` and `TEST_CATALOG_V2`. Both hold `EVENT_CATALOG` plus a
  `test.noted` type. Version 1 has the payload `{ note: string }`. Version 2 has
  `{ text: string }`, and its upcaster maps `note` to `text`.

- [ ] **Step 1: Write the suite.** It registers these `node:test` tests, each
      prefixed with `name`:
  - `atomic batch append`: three `runner.started` events get positions
    `[1, 2, 3]` and one `recordedAt`. A batch of a valid event and an event with
    `issue: -1` rejects with `invalid-event`, then `readAfter(3)` is `[]`.
  - `contiguous positions across handles`: two handles each append 10 batches of
    2 with `Promise.all`. `readAfter(0)` positions are exactly 1 to 40.
  - `idempotent replay`: a repeated batch returns equal `eventId` and `position`
    with `replayed: true`. The same event with another `runner` replays. The
    same `run-attempt.finished` payload with its keys in another order replays.
    A batch `[replay, new]` gives `replayed` `[true, false]` and the head moves
    by 1.
  - `a key repeated inside one batch`: identical content gives one new event and
    one replay of it. Different content rejects with `idempotency-conflict`, and
    nothing is written.
  - `conflicting replay`: a stored key with another payload, in a batch with a
    valid new event, rejects with `idempotency-conflict`. The head is unchanged.
  - `cursor reads`: after 5 events, `readAfter(2)` gives positions `[3, 4, 5]`.
    `readAfter(0, { limit: 2 })` gives `[1, 2]`. A reopened ledger has the same
    `ledgerId` and the same events.
  - `upcasts older versions`: append `test.noted` v1 `{ note: "a" }` with
    `TEST_CATALOG_V1`. Reopen with `TEST_CATALOG_V2`. The read gives
    `schemaVersion: 2` and `{ text: "a" }`. An append of the same key with
    `{ text: "a" }` is `replayed: true`.
  - `rejects unsupported events`: after the v1 append, `readAfter(0)` with
    `EVENT_CATALOG` (no `test.noted`) rejects with `unsupported-event`. A v2
    catalog with `oldestVersion: 2` rejects in the same way.
  - `summary`: runner A started and stopped (`fatal`), runner B started, attempt
    `r1` on issue 7 started and finished (`stopped`, `needsInfo`), and attempt
    `r2` on issue 8 started. The summary has the head 6, A with `stopped` (its
    `at` is the `occurredAt` of the stop), B without `stopped`, and
    `openRunAttempts` with only `r2`. An empty ledger gives `position: 0` and
    empty lists.
  - `summary rejects unsupported lifecycle events`: a store with a
    `runner.started` read through a catalog without that type makes `summary()`
    reject with `unsupported-event`.
  - `fails closed on a corrupt store`: append one event, close all handles,
    `corrupt()`, then `open()` rejects with `EventLedgerError` code `corrupt`.
  - `validates envelopes`: each of these rejects with `invalid-event` and writes
    nothing: an empty `idempotencyKey`, `occurredAt: "yesterday"`,
    `occurredAt: "2026-12-12T10:00:00Z"` (not the `toISOString` form),
    `issue: 0`, an empty `runner.instanceId`, an unknown `type`, and a
    `run-attempt.started` without `issue` or without `runAttemptId`.
  - `validates payloads`: `runner.started` with an extra key,
    `run-attempt.finished` `{ status: "stopped" }` without a label, and
    `runner.stopped` `{ result: "fatal" }` without a reason each reject with
    `invalid-event`. One valid event of each initial type appends.
- [ ] **Step 2: Type-check.** Run `npm run check:types`. Expected: PASS. The
      suite has no backend yet, so it runs in Task 3.
- [ ] **Step 3: Commit** with Task 3. The suite has no runner until then.

### Task 3: Clone-local backend

**Files:**

- Create: `src/ledger/clone-local.ts`
- Test: `src/ledger/clone-local.test.ts`

**Interfaces:**

- Consumes: Tasks 1 and 2.
- Produces:
  `openCloneLocalLedger(input: { path: string; now: () => Date; catalog?: EventCatalog; onCreate?: (created: { path: string; ledgerId: string }) => void }): Promise<EventLedger>`.

- [ ] **Step 1: Write the failing tests** in `src/ledger/clone-local.test.ts`:
  - `eventLedgerContract("clone-local", ...)`: the harness makes a temporary
    directory. `open` calls `openCloneLocalLedger` on `<dir>/ledger.sqlite`.
    `corrupt` overwrites the first 100 bytes of the file with `0xff`.
  - `fails closed on files that are not ledgers`: a text file, an empty file,
    and a SQLite file with one unrelated table each reject with `corrupt`. A
    ledger with `PRAGMA user_version = 99` rejects with `unsupported-ledger`.
    For each, the file bytes are equal before and after, no `-wal` file appears
    for the text and empty files, and `error.path` equals the path.
  - `creates a missing ledger once`: two `openCloneLocalLedger` calls with
    `Promise.all` on a missing path give equal `ledgerId`. `onCreate` runs
    exactly once, with that `ledgerId`. No temporary file remains in the
    directory.
  - `ignores a leftover temporary file`: a stray `ledger.sqlite.<uuid>.tmp` file
    next to a missing ledger does not stop creation.
  - `rejects calls after close`: `append`, `readAfter`, and `summary` reject
    with `closed`, and a second `close()` resolves.
  - `a newer schema wins over missing tables`: a SQLite file with
    `PRAGMA user_version = 99` and no `meta` table rejects with
    `unsupported-ledger`.
- [ ] **Step 2: Run the tests and see them fail.** Run:
      `node --test src/ledger/clone-local.test.ts` Expected: FAIL,
      `openCloneLocalLedger` does not exist.
- [ ] **Step 3: Implement `openCloneLocalLedger`.** Follow the spec's open steps
      1 to 3 and the append rules. The temporary name is
      `${path}.${randomUUID()}.tmp`. Make it with mode `0600`. Close it before
      `fs.link`. Call `onCreate` only after a successful `link`. On `EEXIST`,
      use the existing file. Remove the temporary file in a `finally`. Every
      `EventLedgerError` from the open carries `path`. Check in the spec's
      order: `quick_check`, then `user_version` (above 1 gives
      `unsupported-ledger`), then `meta` and `ledger_id` (missing gives
      `corrupt`). Map SQLite errors in the check phase (for example
      `file is not a database`) to `corrupt`. The `meta` table must exist and
      hold a `ledger_id`. `append` reads stored rows with
      `WHERE idempotency_key IN (...)`, upcasts them, and compares
      `replayFingerprint`. The new positions start at
      `COALESCE(MAX(position), 0) + 1`. It uses `BEGIN IMMEDIATE`, with
      `ROLLBACK` on any throw. Each method wraps the synchronous `DatabaseSync`
      calls in an `async` function.
- [ ] **Step 4: Run the tests and see them pass.** Run:
      `node --test src/ledger/clone-local.test.ts` Expected: PASS.
- [ ] **Step 5: Commit.**
      `git commit -m "feat(ledger): add the clone-local Event ledger backend"`
      Include `test-support/event-ledger-contract.ts`.

### Task 4: Ledger location, mode selection, and fail-closed `patchmill run`

**Files:**

- Create: `src/kernel/runner/clone-dir.ts`,
  `src/kernel/runner/clone-dir.test.ts`
- Modify: `src/kernel/runner/lifetime-lock.ts` (`lifetimeLockPath` uses the
  helper), `src/kernel/state-tracking-mode.ts`,
  `src/kernel/state-tracking-mode.test.ts`, `src/cli/commands/run/main.ts`,
  `src/cli/commands/run/main.test.ts`

**Interfaces:**

- Consumes: `openCloneLocalLedger`, `EventLedgerError`, `EventLedger`.
- Produces:
  - `patchmillCloneDir(repoRoot: string, runner: CommandRunner): Promise<string>`,
    with the error text unchanged from `lifetimeLockPath`.
  - `EVENT_LEDGER_FILE = "ledger.sqlite"`.
  - `StateTrackingMode.openEventLedger(input: { repoRoot: string; runner: CommandRunner; now: () => Date; onCreate?: (created: { path: string; ledgerId: string }) => void }): Promise<EventLedger>`.
  - In `run/main.ts`:
    `Options.openEventLedger?: StateTrackingMode["openEventLedger"]`.

- [ ] **Step 1: Write the failing tests.**
  - `clone-dir.test.ts`,
    `a linked worktree shares the clone dir and another clone does not`: use the
    repository setup from `lifetime-lock.test.ts`, then `git worktree add`, then
    `git clone`. Assert that the main checkout and the worktree give equal paths
    ending in `/patchmill`, and that the clone gives another path.
  - `state-tracking-mode.test.ts`,
    `control-plane openEventLedger rejects until #491`: it rejects with the
    exact message from Global Constraints and runs no command.
  - `state-tracking-mode.test.ts`,
    `local mode opens the clone-local ledger in the clone dir`: in a real
    temporary Git repository, `openEventLedger` creates
    `<clone dir>/ledger.sqlite`.
  - `main.test.ts`: the harness gets
    `openEventLedger: (input) => openCloneLocalLedger({ path: join(root, "ledger.sqlite"), now: input.now, ...(input.onCreate ? { onCreate: input.onCreate } : {}) })`
    and records `close` and `release` order. New tests:
    - `a corrupt ledger exits 1 before the shell and releases the lock`: write
      garbage to the ledger path. Expect exit code 1, a stderr line that matches
      `cannot use the Event ledger .*ledger\.sqlite: .*Move the file aside`, no
      shell call, and `releases() === 1`.
    - `an unsupported ledger asks for a newer Patchmill`: make a valid ledger,
      set `PRAGMA user_version = 99`, then run. Expect exit code 1 and a stderr
      line that matches
      `cannot use the Event ledger .*ledger\.sqlite: .*Use a newer Patchmill\.$`.
    - `a new ledger is announced`: on a missing path, stderr has one line that
      matches
      `^patchmill run: created a new Event ledger .*ledger\.sqlite \(ledger [0-9a-f-]+\)$`.
      A second run prints no such line.
    - `a clean stop closes the ledger before the lock is released`: the order is
      `["close", "release"]`.
- [ ] **Step 2: Run the tests and see them fail.** Run:
      `node --test src/kernel/runner/clone-dir.test.ts src/kernel/state-tracking-mode.test.ts src/cli/commands/run/main.test.ts`
      Expected: FAIL.
- [ ] **Step 3: Implement.** Move the `rev-parse --git-common-dir` and
      `realpath` code to `patchmillCloneDir`. Pass optional fields with a
      conditional spread, as `main.ts` already does, because
      `exactOptionalPropertyTypes` is on. Then `lifetimeLockPath` returns
      `join(await patchmillCloneDir(...), "run.lock")`. Add `openEventLedger` to
      the three mode objects. In `main`, open the ledger right after the lock,
      inside the existing `try`/`finally` that releases the lock. Close the
      ledger in an inner `finally` before `lock.release()`. Catch only
      `EventLedgerError` to print a failure line from Global Constraints. Pick
      the line by `error.code`, and take the path from `error.path`. Pass an
      `onCreate` that prints the creation line.
- [ ] **Step 4: Run the tests and see them pass.** Use the same command.
      Expected: PASS. Also run
      `node --test src/kernel/runner/lifetime-lock.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit.**
      `git commit -m "feat(run): open the Event ledger and fail closed at start"`

### Task 5: Full verification

- [ ] Run `npm test`. Expected: all tests pass.
- [ ] Run `npm run lint`. Expected: no errors and no warnings.
- [ ] Run `npm run build`. Expected: exit 0.
- [ ] Run
      `git diff --stat main -- package.json package-lock.json npm-shrinkwrap.json`.
      Expected: empty output, so no Nix build is necessary.

## Visual explanation

The diagram shows the task order and what each task gives to the next.

```mermaid
flowchart LR
  t1["Task 1<br/>types, catalog,<br/>initial events"] --> t2["Task 2<br/>contract suite"]
  t1 --> t3["Task 3<br/>clone-local backend"]
  t2 --> t3
  t3 --> t4["Task 4<br/>clone dir, mode,<br/>patchmill run"]
  t4 --> t5["Task 5<br/>full verification"]
```

Tasks 2 and 3 commit together, because the suite has no backend to run against
before Task 3.

## Testing Value Gate

Every planned test checks behavior: append atomicity, ordering, idempotency,
cursor reads, upcasting, validation errors, fail-closed open, file location, and
the startup exit path. No test checks document text, static configuration, or
dependency versions. Lint, the type check, and the build cover the rest.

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
