# Record Pi Usage in the Event Ledger Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans
> to implement this plan task-by-task (inline execution for kernel runs). Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record each Pi usage row of Run attempt, triage, Issue ranking, and
unattended Retro sessions as one idempotent Ledger event, with Usage-data faults
for bad evidence.

**Architecture:** A new `src/usage/` module turns one source directory into
facts and faults (`source.ts`, `evidence.ts`) and appends them through
`EventLedger` (`recorder.ts`), with a fault index read from the ledger and a
marker file per source. Kernel flows call an optional `deps.usage`
(`sourceEnded`, `beforeSelection`). `patchmill run` makes the recorder only when
its mode has a ledger, and catches up at start.

**Tech Stack:** TypeScript on Node 24, `node:test`, `node:sqlite` through the
clone-local Event ledger.

**Spec:**
[`docs/specs/2026-12-14-issue-234-record-pi-usage-in-the-event-ledger-design.md`](../specs/2026-12-14-issue-234-record-pi-usage-in-the-event-ledger-design.md)

Plan inputs: the spec above and its inline visual explanation, the #233 spec
([`docs/specs/2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-design.md`](../specs/2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-design.md)),
and `GLOSSARY.md`. There is no mockup and no spec explainer.

## Global Constraints

- No new npm dependencies.
- The ledger never decides the phase of an issue.
- The cost line, the issue cost report, and the pull request cost report do not
  change. Their existing tests stay green without edits.
- Event types: `usage.recorded`, `usage.faulted`, `usage.fault-cleared`, all at
  version 1. The envelope requires neither `issue` nor `runAttemptId`.
- Fault reasons: `unreadable`, `invalid-usage`, `missing-cost`, `conflict`.
- Phases: `planning`, `implementation`, `triage`, `selection`, `retro`.
- Keys (spec decisions 10 and 16):
  `usage:<source key>:<sha256(file, entry id or line, child index or aggregate)>`,
  `usage-fault:<source key>:<reason>:<file>:<line>:<sha256 of file bytes or ->:<n>`,
  `usage-fault-cleared:<fault key>`.
- Only `*.jsonl` files directly in a session folder count (spec decision 5),
  plus async child files recovered through `subagent-notify` (decision 24).
- Files: marker `usage-recorded.json` (`recorded`, `faulted`, with `stopped`,
  `writtenAt`, and an input inventory); producer file `source.json` (`issue?`,
  `pid`, `host`, `endedAt?`), written with a temp file and `rename`, never
  throwing.
- Quiet period: 1 hour (spec decision 17).
- Stderr lines, exactly:
  `patchmill run: usage-data fault in <source key>: <reason> <file>:<line>`,
  `patchmill run: usage skipped for <source key>/<folder>: no phase recorded`,
  `patchmill run: usage skipped for <source key>/<folder>: planning record missing`,
  `patchmill run: usage skipped for <source key>/async/<asyncId>: subagent usage not found`,
  and
  `patchmill run: usage skipped for <source key>/async/<asyncId>: recorded subagent usage missing`.
- Retention: `recorded`, current ledger, no skips, unchanged inventory, and
  `stopped` or a marker at least 7 days old.
- `sourceEnded`, `beforeSelection`, and `catchUp` never throw.
- Control-plane mode (no ledger): no recorder, `deps.usage` undefined.
- Verification: `npm test`, `npm run lint`, `npm run build`.

## Review Focus

1. A session file whose last line is cut off by a crash: expect `unreadable` for
   that line only, facts for the other rows, and no $0 fact. Test in Task 3.
2. A hook and a catch-up for the same source in one process: expect no new
   events and no conflict. Test in Task 4.
3. An Unpriced child record (`cost: 0` number from pi-subagents) next to a
   priced parent message: expect `unpriced: true` only on the child fact. Test
   in Task 3.
4. A Run attempt folder `sessions/3` without a `history.jsonl` record but with a
   `result.json` entry: expect the phase from `result.json`, not a skip. Test in
   Task 3.
5. A ledger moved aside (new `ledgerId`) after sources were recorded: expect a
   full re-record on the next start, without `conflict` faults, and the open
   faults recorded again in the new ledger. Test in Task 4.

---

## File Structure

```text
src/ledger/
  types.ts            # + usage payload types in LedgerPayloads
  events.ts           # + three usage definitions in EVENT_CATALOG
  usage-events.ts     # new: usage payload parsers
  usage-events.test.ts
src/kernel/
  pi-cost.ts          # + parseSessionRows, readSessionRows; readSessionFiles uses them
  pi-usage-records.ts # + usageCandidates, readUsageAmounts; export childModel
  usage-source-file.ts # new: writeSourceFile, endSourceFile
  run-once.ts         # + RunOnceDeps.usage; beforeSelection, sourceEnded
  triage.ts           # + source.json; sourceEnded in finally
  issue-ranking.ts    # + source.json; sourceEnded in finally
  retro-session.ts    # + source.json; sourceEnded in finally
src/usage/
  source.ts           # new: UsageSource, sourceAt, listSources, isFinished
  evidence.ts         # new: readUsageEvidence
  recorder.ts         # new: createUsageRecorder, isUsageRecorded
  evidence.test.ts
  recorder.test.ts
test-support/fixtures/pi-usage/   # new: cut real session logs + README.md
src/cli/commands/run/main.ts      # + recorder wiring
src/cli/commands/run/main.test.ts
site/src/content/docs/using-patchmill/run.md  # one paragraph on usage
```

### Task 1: Usage event types

**Files:**

- Create: `src/ledger/usage-events.ts`, `src/ledger/usage-events.test.ts`
- Modify: `src/ledger/types.ts`, `src/ledger/events.ts`

**Interfaces:**

- Produces: `UsagePhase`, `UsageFaultReason`, `UsageRecordedPayload`,
  `UsageFaultedPayload`, `UsageFaultClearedPayload` in `types.ts`, exactly as in
  the spec's "Usage events" section. `LedgerPayloads` gains `"usage.recorded"`,
  `"usage.faulted"`, and `"usage.fault-cleared"`. `parseUsageRecorded`,
  `parseUsageFaulted`, and `parseUsageFaultCleared` in `usage-events.ts`.

- [ ] **Step 1: Write failing tests** in `usage-events.test.ts`. Append through
      `openCloneLocalLedger` in a temp dir, like `clone-local.test.ts`:
  - `usage.recorded` with all fields, and without `provider` and `model`,
    appends and reads back equal.
  - Rejected with `invalid-event`: no `cacheReadTokens`; an unknown key `extra`;
    `costUsd: -1`; `inputTokens: NaN`; all four tokens 0;
    `costUsd: 0, unpriced: false`; `costUsd: 0.5, unpriced: true`;
    `phase: "review"`.
  - `usage.faulted` without `file` and `line` appends. `reason: "other"` and
    `line: 0` fail.
  - `usage.fault-cleared` with an empty `faultKey` fails.
- [ ] **Step 2: Run** `node --test src/ledger/usage-events.test.ts`. Expect FAIL
      (unknown event type).
- [ ] **Step 3: Implement** the parsers with `payloadRecord` and
      `nonEmptyString` from `src/ledger/catalog.ts`, and `amount` from
      `src/kernel/pi-usage-records.ts`. Add the three definitions to
      `EVENT_CATALOG` with `envelope: { issue: false, runAttemptId: false }`.
- [ ] **Step 4: Run** `node --test src/ledger/*.test.ts`. Expect PASS.
- [ ] **Step 5: Commit** `feat(ledger): add usage event types`.

### Task 2: Row read and usage candidates

**Files:**

- Modify: `src/kernel/pi-cost.ts`, `src/kernel/pi-usage-records.ts`,
  `src/kernel/pi-cost.test.ts`

**Interfaces:**

- Produces in `pi-cost.ts`:

  ```ts
  type SessionRow =
    | { line: number; value: unknown }
    | { line: number; error: "unreadable" };
  function parseSessionRows(bytes: Buffer): SessionRow[]; // pure
  function readSessionRows(path: string): Promise<SessionRow[]>; // throws on a read error
  ```

  `readSessionRows` reads the file and calls `parseSessionRows`.
  `readSessionFiles` builds on it and keeps its current result: a file with an
  `unreadable` row still goes to `unreadable`. Task 3 does its own stat → read →
  stat and passes the same buffer to `parseSessionRows` and to the SHA-256 (spec
  decision 20).

- Produces in `pi-usage-records.ts`:

  ```ts
  type UsageCandidate = {
    kind: "own" | "child" | "aggregate";
    childIndex?: number; // for "child"
    runId?: string; // for a child of `completions[]`
    raw: unknown; // the usage object, not checked
    model?: string; // raw recorded model id
    provider?: string;
  };
  function usageCandidates(record: unknown): UsageCandidate[];
  type UsageAmounts = {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: number; // the recorded total
  };
  function readUsageAmounts(
    raw: unknown,
  ): UsageAmounts | { fault: "invalid-usage" | "missing-cost" };
  export function childModel(raw: unknown): string; // now exported
  function asyncLaunch(record: unknown): string | undefined; // the asyncId
  function notifiedChildFiles(
    record: unknown,
  ): { runId: string; sessionFile: string }[]; // subagent-notify runs
  ```

  `usageCandidates` lists every `usage` key that is present, valid or not. It
  keeps the existing rule: the aggregate is a candidate only when no child entry
  has a `usage` key. It reads `results[]` and `completions[].results[]`, like
  `childEntries`. `asyncLaunch` returns `details.asyncId` of a `subagent` tool
  result without child usage. An assistant message without `usage` gives one
  `own` candidate with `raw: undefined`. A child's `provider` is the part of its
  model before `/`. `readUsageAmounts` applies spec decision 9 to one object.
  Missing `cacheRead` and `cacheWrite` count as 0, like `parseUsage`.

- [ ] **Step 1: Write failing tests** in `pi-cost.test.ts`:
  - A file with a valid line, a broken line, and a valid line gives three rows,
    the second with `error: "unreadable"` and `line: 2`.
  - `readUsageAmounts({ input: 2, output: 91, cacheRead: 5, cacheWrite: 15604, cost: { total: 0 } })`
    returns those numbers and `cost: 0`.
  - `{ input: 1, output: 1 }` gives `missing-cost`.
    `{ input: "x", output: 1, cost: 1 }` and
    `{ input: 1, output: 1, cost: "x" }` give `invalid-usage`.
  - A `subagent` tool result with two children gives two `child` candidates,
    with `provider: "anthropic"` for `anthropic/claude-opus-5-5:high`. The same
    result with an invalid child usage still gives two candidates. A result
    without child usage and with an aggregate gives one `aggregate` candidate.
  - An assistant message without `usage` gives one `own` candidate with
    `raw: undefined`.
  - A `bg_wait` result with `completions: [{ runId: "r1", results: [child] }]`
    gives one `child` candidate with `runId: "r1"`. A `subagent` result with
    `asyncId: "r1"` and `results: []` gives `asyncLaunch` = `"r1"`. A
    `subagent-notify` entry gives its `runId` and `sessionValue` pairs.
  - `readUsageAmounts({ input: 0, output: 0, cost: { total: 0 } })` returns zero
    amounts, not a fault (the `No reply` row).
- [ ] **Step 2: Run** `node --test src/kernel/pi-cost.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.** Do not change the output of `parseUsage` or
      `parseUsageRecord`.
- [ ] **Step 4: Run**
      `node --test src/kernel/pi-cost.test.ts src/kernel/issue-cost.test.ts src/kernel/pr-cost.test.ts src/kernel/run-once-cost.test.ts`.
      Expect PASS, with no edits to the last three.
- [ ] **Step 5: Commit** `feat(kernel): read session rows and usage candidates`.

### Task 3: Fixtures, sources, and usage evidence

**Files:**

- Create: `test-support/fixtures/pi-usage/` (see below), `src/usage/source.ts`,
  `src/usage/evidence.ts`, `src/usage/evidence.test.ts`

**Fixtures.** Cut from this clone's `.patchmill/runs`. Keep IDs, timestamps,
roles, models, providers, `usage`, and the subagent `details` fields that the
parser reads (`results[].usage`, `results[].model`, `sessionFile`,
`transcriptPath`, `artifactPaths`). Replace message text and summaries with
`"…"`. Rewrite paths to the fixture root. `README.md` names the source run of
each file.

- `runs/issue-7/20261201-100000-aaaa/`: `history.jsonl` (session 1 planning,
  session 2 implementation) and `result.json`.
  - `sessions/1/session.jsonl`: a header, three assistant messages, one
    zero-token error row, and one compaction entry with top-level `usage`.
  - `sessions/2/session.jsonl`: a header, one priced assistant message, a
    `subagent` tool result with two child records (one with `cost: 0`), and a
    `subagent` tool result without child usage but with an aggregate. No real
    tool result lacks child usage, so derive this one from a real result by
    removing its child usage, and say so in `README.md`.
  - `sessions/2/session.jsonl` also holds three async launches: `r1` with two
    later `bg_wait` rows that return the same completion, `r2` with only a
    `subagent-notify` entry whose `sessionValue` names `external/child-r2.jsonl`
    in the fixture root (outside the source), and `r3` with neither.
  - A child session file in a subfolder of `sessions/2/`, and a transcript in
    `sessions/2/subagent-artifacts/`.
- `runs/issue-7/20261202-100000-bbbb/`: a second attempt.
  - `sessions/1/console-planning.jsonl`: headerless, with two assistant rows and
    an async launch `r4` without its notice, as `recordPlanningUsage` writes it.
    `runs/issue-7/console/<session>.jsonl` holds the `subagent-notify` entry for
    `r4` and one assistant row, and `external/child-r4.jsonl` is the child file.
  - `sessions/2/<fork>.jsonl`: a real Pi fork: the header first, then copied
    rows with earlier timestamps, then two own assistant rows.
- `runs/issue-7/20261204-100000-ffff/sessions/1/console-planning.jsonl`: only
  the `No reply` row; `history.jsonl` with session 1 planning and
  `interactive: true`.
- `runs/issue-7/20261205-100000-0001/`: `history.jsonl` with `interactive: true`
  and session 1 planning, and an empty `sessions/1/`.
- `runs/triage/20261201-090000-cccc/`, with `source.json`
  `{ "issue": 7, "pid": 1, "host": "fixture", "endedAt": "…" }`.
- `runs/selection/20261201-080000-dddd/`, without `source.json`.
- `runs/issue-7/retros/20261203-100000-eeee/`, with `source.json` and `endedAt`.

Tests copy the fixture tree to a temp dir before use.

**Interfaces:**

- Consumes: Task 1 payload types; Task 2 `parseSessionRows`, `usageCandidates`,
  `readUsageAmounts`, and `childModel`.
- Produces in `source.ts`: `UsageSource` (spec shape);
  `sourceAt(runsDir: string, dir: string): Promise<UsageSource | undefined>`;
  `listSources(runsDir: string): Promise<UsageSource[]>`. Source directory names
  match `^\d{8}-\d{6}-[0-9a-f]{4}$`.
  `isFinished(source: UsageSource, input: { now: Date; host: string; probeIssueLock: (path: string) => Promise<boolean>; isProcessAlive: (pid: number) => boolean }): Promise<boolean>`
  (spec decision 17).
- Produces in `evidence.ts`: `UsageFact`, `UsageFault`, `UsageEvidence` (spec
  shapes), and `readUsageEvidence(source: UsageSource): Promise<UsageEvidence>`.

- [ ] **Step 1: Write failing tests** in `evidence.test.ts`:
  - First attempt: one fact for each nonzero assistant message and for the
    compaction entry, two child facts, and one aggregate fact. The zero-token
    row, the child session file, and the transcript add nothing. Phase is
    `planning` for `sessions/1` and `implementation` for `sessions/2`.
  - Async launches, in `asyncForms`: `r1` has a completion form whose keys are
    the same for both `bg_wait` rows, so its facts appear once; `r2` has a file
    form with one fact for each own usage row of `external/child-r2.jsonl`, with
    `file: "async/r2/file"` and phase `implementation`; `r3` is a skip with
    `async-usage-not-found`. Deleting the external file turns `r2` into such a
    skip. `r4` has a file form found through the Console notice, and the Console
    assistant row gives no fact.
  - The interactive attempt with an empty planning folder has a
    `planning-record-missing` skip for `sessions/1`.
  - Each fact has its line and file hash. `inventory` lists every input,
    including `history.jsonl`, `external/child-r2.jsonl`, and, while `r3` is
    unresolved, nothing outside the source for it. `stopped` is true for the
    first attempt (it has `result.json`) and false for the selection source.
  - A file that changes between the two stats of a read gives `unstable: true`.
    (Inject the stat function to test this.) Task 4 records nothing for an
    unstable read and tries the source again at the next catch-up.
  - The compaction fact has the model and provider of the assistant message
    before it. The aggregate fact has no model.
  - A fact's token fields equal the fixture's raw `input`, `output`,
    `cacheRead`, and `cacheWrite`.
  - Only the `cost: 0` child is `unpriced` (Review Focus 3).
  - Second attempt: two facts from `console-planning.jsonl`, two from the fork,
    none for the copied rows. The `No reply` attempt gives no facts and no
    faults. An empty session folder and a header-only file give nothing.
  - Two calls give the same keys. The keys start with
    `usage:issue-7/20261201-100000-aaaa:`. Changing a row's `output` keeps its
    key.
  - Faults, each without a fact for the bad row, with `base` per spec decision
    16: no cost gives `missing-cost`; a token `"x"` and a cost `"x"` give
    `invalid-usage`; a row without a timestamp in a headered file gives
    `invalid-usage`; an assistant message without `usage` gives `invalid-usage`.
    A cut-off last line gives `unreadable` with its line number, and the other
    rows of that file still give facts (Review Focus 1).
  - Without `history.jsonl`, the phases come from `result.json` (Review Focus
    4). Without both, `skipped` is `["sessions/1", "sessions/2"]` and there are
    no facts.
  - The triage source has `issue: 7` and phase `triage`. The selection source
    has no issue. The Retro source has issue 7 and phase `retro`.
  - `isFinished`, with injected `now`, lock probe, and pid check:
    - an attempt without `result.json`: false with a held lock; false with a
      free lock and a file changed 10 minutes ago; true with a free lock and no
      change for 2 hours;
    - a triage source without `endedAt`: false with a live pid; false with a
      dead pid and a recent change; true with a dead pid and no change for 2
      hours;
    - a Retro without `source.json`: false with a held issue lock, also after 2
      hours;
    - a selection source without `source.json`, changed 2 hours ago: true.
- [ ] **Step 2: Run** `node --test src/usage/evidence.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `source.ts` and `evidence.ts`. Read only the
      top-level `*.jsonl` files of each session folder with stat → read → stat,
      and pass that one buffer to `parseSessionRows` and to the SHA-256. Never
      read a file a second time for its hash. Own entries: spec decision 7.
      Async launches: spec decision 24. `file` in payloads is relative to the
      source dir, with `/`, or `async/<asyncId>/completion` or
      `async/<asyncId>/file`.
- [ ] **Step 4: Run** the test. Expect PASS.
- [ ] **Step 5: Commit**
      `feat(usage): read usage evidence from run directories`.

### Task 4: Usage recorder

**Files:**

- Create: `src/usage/recorder.ts`, `src/usage/recorder.test.ts`

**Interfaces:**

- Consumes: Task 3 `listSources`, `sourceAt`, `isFinished`, and
  `readUsageEvidence`; `EventLedger`, `RunnerIdentity`, and `EventLedgerError`.
- Produces: `UsageRecorder`, `createUsageRecorder(input)`, and
  `isUsageRecorded(dir, ledgerId)`, with the signatures in the spec. The marker:

  ```ts
  type UsageMarker = {
    ledgerId: string;
    status: "recorded" | "faulted";
    facts: number;
    skipped: string[];
    stopped: boolean;
    writtenAt: string;
    inventory: FileStamp[];
  };
  ```

- [ ] **Step 1: Write failing tests** with real SQLite (`openCloneLocalLedger`)
      and the fixture tree copied to a temp dir:
  - `catchUp()`, delete all markers, `catchUp()` again: the event count stays
    equal to the evidence fact count (acceptance criterion).
  - `sourceEnded(attemptDir)` then `catchUp()`: no new events, no conflict
    (Review Focus 2).
  - Multi-attempt: each fact's envelope has `issue: 7` and its attempt's
    `runAttemptId` (acceptance criterion).
  - A `missing-cost` row: the good facts and one `usage.faulted` with key ending
    `:1` are recorded. The stderr line has the exact format, and the marker is
    `faulted`. Delete the marker, advance `now`, catch up again with a new
    recorder on the same ledger: no new event.
  - Repair the row and catch up: one `usage.fault-cleared` with that `faultKey`,
    marker `recorded`. Break the row in the same way again: one new
    `usage.faulted` whose key ends `:2`.
  - Change a recorded row's `output` and add a new row, delete the marker, catch
    up: one `conflict` fault for the changed row, and one new fact. A second
    catch-up adds nothing and clears nothing.
  - A skipped folder prints the skip line once over two catch-ups.
  - A new ledger (another `ledgerId`) records every source again, without
    `conflict` faults, and records the open fault again (Review Focus 5).
  - A ledger wrapper whose `append` rejects with a plain error leaves the marker
    unchanged. The next catch-up with the real ledger records the source.
  - A held issue lock without `result.json`: no events. Free the lock, advance
    `now` by 2 hours, and call `catchUp()` on the same recorder: the facts are
    recorded.
  - `isUsageRecorded` is true only for a `recorded` marker of that ledger
    without skips and with a matching inventory, and only when `stopped` or the
    marker is 7 days old.
  - Record `r2` in the file form, then add a `bg_wait` completion for `r2` and
    delete the marker: the next `catchUp()` adds no completion facts. Then
    remove `external/child-r2.jsonl` and catch up with a fresh recorder and no
    marker: no completion facts, a `held-form-missing` skip, and
    `isUsageRecorded` false. Resolve `r3` first in this test, so the new skip
    alone blocks retention. Repeat with the old marker left in place: the
    `recorded subagent usage missing` line prints once over two catch-ups.
  - A notice for `r5` names a child file that does not exist: skip. Create only
    that file: the next `catchUp()` records its file form.
  - An injected stat that differs between the two stats of one file: no events
    and no marker. The next `catchUp()` with a normal stat records the source.
  - A new first session file in a recorded source is read at the next
    `catchUp()`.
  - Add the `subagent-notify` entry for `r3`: the next `catchUp()` records its
    file form.
  - After recording, append a usage row to a recorded file: the next `catchUp()`
    adds its fact. Then break a row: the next `catchUp()` adds a fault.
  - `sourceEnded(triageDir)` for a triage source without `endedAt`, with a
    failing ledger wrapper: no marker. Restore the ledger and call `catchUp()`
    with `now` 5 minutes later: the source is recorded.
  - Pre-append 600 unrelated events, then a fault. A new recorder finds the open
    fault and appends no second one.
- [ ] **Step 2: Run** `node --test src/usage/recorder.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** spec decisions 16, 17, 19, and 20. Run all work on
      one promise chain. Keep the fault index, the async form index (spec
      decision 24), the last read position, and the set of hook-confirmed
      sources in memory. Page `readAfter` until a page is shorter than its
      limit. Write markers with a temp file and `rename`.
- [ ] **Step 4: Run** the test. Expect PASS.
- [ ] **Step 5: Commit** `feat(usage): record usage in the Event ledger`.

### Task 5: Kernel hooks

**Files:**

- Create: `src/kernel/usage-source-file.ts`
- Modify: `src/kernel/run-once.ts`, `src/kernel/triage.ts`,
  `src/kernel/issue-ranking.ts`, `src/kernel/retro-session.ts`
- Test: the existing test files of these four modules, and
  `src/kernel/usage-source-file.test.ts`

**Interfaces:**

- Produces:
  `RunOnceDeps.usage?: { sourceEnded(dir: string): Promise<void>; beforeSelection(): Promise<void> }`,
  in the `TriageDeps`, `RankingDeps`, and `RetroSessionDeps` picks.
  `writeSourceFile(dir: string, input: { issue?: number; warn: (text: string) => void }): Promise<void>`
  and
  `endSourceFile(dir: string, input: { now: () => Date; warn: (text: string) => void }): Promise<void>`
  in `usage-source-file.ts`. Both write with a temp file and `rename`, and never
  throw.

- [ ] **Step 1: Write failing tests** with a fake `usage` that records calls:
  - `writeSourceFile` into a read-only folder warns and resolves.
  - `runOneIssue` without an issue number calls `beforeSelection` after the
    merge sweep and before the conflict search. With `--issue` it does not.
  - `runOneIssue` calls `sourceEnded(runDir)` once after `result.json` exists,
    and once when the attempt throws after the claim.
  - `runTriage` writes `source.json` with the issue, and on a failed session
    adds `endedAt` and calls `sourceEnded` with the triage dir.
  - The Issue ranking session and `runUnattendedRetro` do the same, for success
    and failure.
  - When `source.json` cannot be written, triage still starts Pi.
- [ ] **Step 2: Run** those tests. Expect FAIL.
- [ ] **Step 3: Implement** the calls. In `runOneIssue`, call `beforeSelection`
      right after `workflow.sync`, and put `sourceEnded` in the outer `finally`,
      before the lock release.
- [ ] **Step 4: Run** `npm test`. Expect PASS.
- [ ] **Step 5: Commit** `feat(kernel): report usage sources to the recorder`.

### Task 6: `patchmill run` wiring

**Files:**

- Modify: `src/cli/commands/run/main.ts`, `src/cli/commands/run/main.test.ts`,
  `site/src/content/docs/using-patchmill/run.md`

**Interfaces:**

- Consumes: Task 4 `createUsageRecorder`; Task 5 `RunOnceDeps.usage`.
- Produces: `Options.createUsageRecorder?: typeof createUsageRecorder`, for
  tests.

- [ ] **Step 1: Write failing tests** in `main.test.ts` with a fake recorder:
  - With a ledger, `catchUp` runs once before the Runner shell starts, and
    `deps.usage` reaches `runOneIssue` and triage.
  - `deps.usage.beforeSelection` calls `catchUp`.
  - The runner identity and `host` come from the Lifetime lock record.
  - Without a ledger (the existing control-plane test), no recorder is made and
    `deps.usage` is undefined.
- [ ] **Step 2: Run** `node --test src/cli/commands/run/main.test.ts`. Expect
      FAIL.
- [ ] **Step 3: Implement** with
      `runsDir = resolve(repoRoot, config.paths.runsDir)`. Add one paragraph to
      `run.md`: what is recorded, when, the fault line, and that a run directory
      must be kept unless its marker has the status `recorded` for the current
      ledger, no skipped entries, an unchanged inventory, and a producer that
      stopped or a marker at least 7 days old.
- [ ] **Step 4: Run** `npm test`, `npm run lint`, and `npm run build`. Expect
      all to pass.
- [ ] **Step 5: Commit** `feat(run): record Pi usage in the Event ledger`.

## Verification

Automated tests cover rows, usage candidates, strict usage, the event payloads,
idempotency with real SQLite, attribution, fault occurrences and clearings,
finished rules, and the runner wiring. `npm run lint` checks the docs paragraph.
No npm dependency changes, so no Nix build.

## Visual explanation

Task order and ownership:

```mermaid
flowchart LR
  T1["1 Usage event types<br/>src/ledger"] --> T3
  T2["2 Row read, usage candidates<br/>pi-cost, pi-usage-records"] --> T3
  T3["3 Fixtures, sources, evidence<br/>src/usage"] --> T4["4 Recorder<br/>src/usage"]
  T4 --> T6["6 patchmill run wiring"]
  T5["5 Kernel hooks<br/>run-once, triage, ranking, retro"] --> T6
```
