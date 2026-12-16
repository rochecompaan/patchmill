# Record Pi usage in the Event ledger

Issue: [#234](https://github.com/rochecompaan/patchmill/issues/234), part of
[#230](https://github.com/rochecompaan/patchmill/issues/230).

There is no parent spec. The tracker #230 gives the slice decisions. The Event
ledger interface and its rules come from the #233 spec
([2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-design.md](2026-12-12-issue-233-add-the-event-ledger-interface-and-the-clone-loc-design.md)).
This spec uses that interface without change. It adds three event types to the
catalog.

## Intent

Budgets (#235) and audit need one total of model usage that they can trust. The
total must include every Run attempt, every session, and every Runner. Today
Patchmill computes usage only for display: the cost line and the pull request
cost report read the Pi session logs each time.

This slice records each Pi usage entry once, as a Ledger event. A Runner records
usage when a session ends, and it catches up on usage that it did not record
before. Bad usage data becomes a fault in the ledger. It never becomes a fact
with zero cost.

## Goals

- One idempotent `usage.recorded` event for each usage entry in a Pi session
  log. The event holds the provider, the model, the input, output, cache-read
  and cache-write tokens, the estimated USD cost, the Unpriced flag, the issue,
  the Run attempt, and the phase.
- Usage from four kinds of **usage source**: Run attempts, triage sessions,
  Issue ranking sessions, and unattended Retros (maintainer decision).
- A recording when each source ends, through `EventLedger.append` only, so that
  every backend works.
- A catch-up when `patchmill run` starts, and before each selection. The
  idempotency keys make a repeated catch-up safe.
- A **Usage-data fault** event for missing, malformed, or conflicting usage
  evidence, and a later event that clears it.
- A rule and a check for retention: a source directory must not be deleted while
  its usage is not recorded.

## Non-goals

- Budget limits and the Selection gate (#235). #235 decides how open faults
  block selection.
- Ledger summary fields for usage totals or open faults. #235 adds them with its
  window rules.
- Changes to the cost line, the issue cost report, or the pull request cost
  report.
- Console sessions (`issue-N/console/`). They are attended and long-lived. A
  later issue can record them (maintainer decision). That issue must leave out
  the entries that a Run attempt already recorded from `console-planning.jsonl`
  (decision 7), and the child session files that a Run attempt recovered
  (decision 24).
- Control-plane mode. It has no Event ledger until #491, so `patchmill run`
  makes no recorder in that mode.
- A retention policy. No code deletes run directories today. This slice only
  gives the check that a later policy must use.
- Runner lifecycle and Run attempt events (#236).

## Anti-goals

- A fact with zero cost for usage whose cost is missing.
- Two facts for one model call.
- A fault that blocks budgets forever because old evidence cannot be repaired.

## Constraints

- No new npm dependencies.
- The ledger never decides the phase of an issue (#230).
- `npm test`, `npm run lint`, and `npm run build` pass.

## Analysis

### Current state

- `parseUsageRecord` (`src/kernel/pi-usage-records.ts`) reads one session log
  line. It reads message usage, top-level usage (compaction, branch summary, and
  Pi `usage` entries), and subagent child usage in `subagent` and `bg_wait` tool
  results. It returns `PiUsage`, which adds cache-read and cache-write tokens
  into `inputTokens`. It does not keep the provider or the line. It silently
  drops a `usage` object that it cannot read. `childModel` is private.
- `readSessionFiles` (`src/kernel/pi-cost.ts`) drops a whole file when one line
  is not JSON. `readSessionUsage` counts a subagent child once: through the
  child session file when that file is in the walk, else through the parent tool
  result. It skips transcript copies of a child session.
- In this clone, 246 of 250 subagent child records name a child session file
  outside the source directory, so the parent tool result is the only evidence
  in the source. The other 4 child session files lie in subfolders of a session
  folder. Transcripts lie in `subagent-artifacts/`. Every top-level `*.jsonl`
  file in a session folder is a Pi session or `console-planning.jsonl`.
- Pi writes `usage` on compaction and branch summary entries, without a model
  (Pi `CompactionEntry`, `BranchSummaryEntry`). In this clone's run directories,
  59 compaction entries have `usage` and one older entry has none.
- An interactive implementation session can be a Pi fork of the issue's Console
  session. A fork writes its new `session` header first. Then it copies the
  earlier entries with their old timestamps, which are earlier than the header
  timestamp. In this clone, Run attempt folders hold 340 extra copies of usage
  entries that an earlier attempt of the same issue also holds. `ownEntries` in
  `src/kernel/unfinished-runs.ts` already uses the header timestamp to find the
  entries that a file wrote itself.
- An interactive planning session is the Console agent. `recordPlanningUsage`
  (`src/console/planning-usage.ts`) writes `sessions/<n>/console-planning.jsonl`
  without a header. It holds only the Console entries of that launch. When the
  agent did not reply at all, the file holds one `usage` row with model
  `No reply`, zero tokens, and no ID or timestamp.
- A background subagent run starts with a `subagent` tool result that has
  `details.asyncId` and no child usage. A later `bg_wait` result usually holds
  its child usage in `completions[]` with the same `runId`. A `subagent-notify`
  custom entry names the child session file in `runs[].sessionValue`, often
  under `issue-N/console/`.
- Real assistant rows with zero tokens exist (306 in this clone). They come from
  provider errors and aborts.
- Pi records usage on each assistant row. A model call that has no assistant row
  has no usage evidence anywhere.
- The run directory layout under `paths.runsDir`:
  - Run attempt: `issue-N/<runId>/`, with `sessions/<n>/`, `history.jsonl`, and
    `result.json` at the end. `history.jsonl` has one `session` record with the
    phase for each session number. `runOneIssue` holds the issue lock
    `issue-N/lock` for the whole attempt, also during an unattended Retro.
  - Triage: `triage/<runId>/sessions/1/`. Nothing in the directory names the
    issue.
  - Issue ranking: `selection/<runId>/sessions/1/`.
  - Unattended Retro: `issue-N/retros/<retroId>/sessions/`, with `retro.json`.
  - Every source directory name comes from `newRunId` (`YYYYMMDD-HHMMSS-xxxx`,
    local time, 16 random bits).
- `supervisePi` starts Pi as a detached child process. A Patchmill process that
  dies can leave Pi running and writing.
- Selection happens inside `runOneIssue`: the merge sweep (which can run a
  Retro), `workflow.sync`, the conflict search, and `selectRunIssue` (which can
  run Issue ranking) run in that order before the issue is chosen.
- `StateTrackingMode.openEventLedger` returns `undefined` in control-plane mode,
  and `patchmill run` then runs without a ledger
  (`src/kernel/state-tracking-mode.ts`, `main.test.ts`).
- `paths.runsDir` is relative to the checkout. Linked worktrees share one
  clone-local ledger (`src/kernel/runner/clone-dir.ts`).
- `EventLedger` has no query by key or type. `readAfter` reads events in
  position order.

### Domain modeling

`GLOSSARY.md` defines **Event ledger**, **Ledger event**, **Run attempt**, **Pi
session log**, and **Unpriced usage**. This design uses them without change.

It adds one term: **Usage-data fault**. #234 and #235 both use it, and #235
blocks selection on it, so it is a domain term. **Usage source** stays an
implementation name.

The ledger stores `runAttemptId`, which holds the value that the kernel calls
`runId` (#233 spec, Domain modeling). Usage events follow that rule.

The context is single. Usage recording is a new module inside the Patchmill
context. It reads Pi session logs and writes only Ledger events and files in the
source directories.

### Codebase design

The slice adds one deep module, `src/usage/`, with a small interface:

- `readUsageEvidence(source)` turns one source directory into facts, faults, and
  skips. It reads files and writes nothing.
- `createUsageRecorder(...)` gives `sourceEnded(dir)` and `catchUp()`. It hides
  the source discovery, the "finished" rules, the marker files, the fault index,
  the idempotency keys, and the batch logic.
- `isUsageRecorded(dir, ledgerId)` is the retention check.

The seam to storage is the existing `EventLedger` interface. The recorder
receives an open ledger. It does not open one. Tests use the real clone-local
backend with SQLite, and a wrapper of it that fails appends. No new adapter is
needed.

The kernel gets one optional dependency, `RunOnceDeps.usage`, with two calls:
`sourceEnded(dir)` and `beforeSelection()`. Only `patchmill run` supplies it,
and only when the mode has a ledger. `patchmill run-once` and `patchmill triage`
record nothing. The next `patchmill run` catches up. The kernel flows only
report "this directory is finished" and "a selection starts now". They do not
see the ledger.

The parser gains a pure row-level step, not a second parser.
`usageCandidates(record)` in `pi-usage-records.ts` lists the usage objects of
one row with their identity. `parseUsageRecord` keeps its output, so the cost
reports do not change. The usage module owns the rules that only the ledger
needs: own entries, which files count, model inheritance for summaries, phases,
and keys.

### Frontend design

It does not apply. The only visible change is stderr lines from `patchmill run`.

### ADRs

The repository has no ADR directory. The marker file is the one real trade-off
(see [Approaches](#approaches)). It is cheap to reverse, because the ledger
stays the source of truth and the idempotency keys make a full re-record safe.
So it needs no ADR.

## Approaches

1. **Recorder module with a marker file per source (chosen by the maintainer).**
   After a source is recorded, the recorder writes `usage-recorded.json` in its
   directory, with the `ledgerId`. Catch-up lists directories and reads markers,
   so it reads only the sources that changed. A new ledger has a new `ledgerId`,
   so every source records again. The marker is also the retention check.
2. **No marker; read the ledger to find recorded sources.** There is no local
   state. But each catch-up reads every usage event, and retention must query
   the ledger.
3. **Record only inside run-once at the end of an attempt.** This puts the
   ledger into `RunOnceDeps` and does not cover triage or Issue ranking well. It
   still needs one of the two ways above to find gaps.

## Decisions

The maintainer made decisions 1, 2, 3, 4, 18, and 24. The planner made the
others. Three Planning reviews led to the current form of decisions 5 to 24.

1. **Sources.** Run attempts, triage, Issue ranking, and unattended Retros.
   Console sessions are out.
2. **Faults are Ledger events.** A source with bad evidence gets a
   `usage.faulted` event. The good entries of that source are still recorded. A
   later clean read of the source records `usage.fault-cleared`.
3. **Unfixable sources are skipped.** A Run attempt session folder without any
   phase evidence is skipped, not faulted. Patchmill reports it once and records
   nothing for that folder. A skip never blocks budgets.
4. **Approach 1**, with the hooks and the catch-up.
5. **Session files.** The session files of a source are the `*.jsonl` files
   directly in its session folder: `sessions/<n>/` for Run attempts, triage, and
   Issue ranking, and `sessions/` for Retros. Files in subfolders are child
   sessions, transcripts, or artifacts. They never count. A subagent's usage
   counts only through the child records of the parent tool result (also
   `completions[].results` of a later `bg_wait` or `subagent` result), or
   through its aggregate when it has no child usage. The parent row alone
   decides this, so the counted form of a child cannot change later. Async
   launches without such records follow decision 24.
6. **Rows.** The evidence reader reads each session file line by line. A line
   that is not JSON is an `unreadable` fault for that line only. The other lines
   of the file still count.
7. **Own entries only.** A file with a `session` header counts only its rows
   that are not copies. A row is a copy when it has a valid timestamp that is
   earlier than the header timestamp. A row without a valid timestamp is not a
   copy, so decision 9 checks it. A file without a header, such as
   `console-planning.jsonl`, counts every row. A Pi fork therefore adds nothing
   for its copied history. A `console-planning.jsonl` counts as the planning
   usage of its Run attempt, because those are the model calls of that planning
   session.
8. **Usage rows.** A usage row is an assistant message, a top-level usage entry
   (compaction, branch summary, Pi `usage`), a subagent child record, or the
   aggregate of a subagent tool result without child usage. A row whose four
   token counts are all 0 is not a fact and not a fault: it records no model
   work. This covers error rows, abort rows, and the `No reply` row. A session
   folder without files, or with files without usage rows, gives nothing: Pi
   recorded no model call there. One exception: an interactive Run attempt
   (`interactive: true` in its `history.jsonl` progress) whose planning session
   folder has no `console-planning.jsonl` lost its projection. That folder is
   skipped and reported, like decision 3.
9. **Strict usage rows.** Decision 8 applies first. A usage row is a fault, and
   gives no fact, when:
   - `input` or `output` is missing, or a token count is not a number, is
     negative, or is not finite (`invalid-usage`). A missing `cacheRead` or
     `cacheWrite` counts as 0, like `parseUsage`. This rule runs before the
     zero-token rule of decision 8, so the `No reply` row, which has `input` and
     `output` but no cache counts, is a zero-token row;
   - the cost is missing (`missing-cost`);
   - the cost is present but is not a finite number that is not negative, and is
     not an object with such a `total` (`invalid-usage`);
   - the row has no valid timestamp. A child record uses the timestamp of its
     tool-result row (`invalid-usage`).

   An assistant message without `usage` is an `invalid-usage` fault. None exists
   in this clone, so this rule catches only new damage.

10. **Entry identity.** A fact's key is `usage:<source key>:<digest>`. The
    source key is the source path relative to `paths.runsDir`, with `/`
    separators, for example `issue-234/20261214-221946-c8f2`. The digest is the
    SHA-256 of the row identity: the file path in the source, then the entry ID,
    or the line number when the row has no ID, then the child index for a child
    record or `aggregate` for an aggregate. Async children use the identity of
    decision 24. The key does not include the model, the tokens, or the cost. A
    changed row therefore replays with other content and gives a `conflict`
    fault. It does not become a second fact.
11. **Model of a summary.** A compaction or branch summary row has no model. It
    gets the provider and model of the latest earlier assistant message or
    `model_change` entry in the same file. Copied entries count for this lookup.
    Without one, the fact has no provider and no model. An aggregate also has no
    model. Pi `usage` entries use their own `provider` and `model`.
12. **Provider of a child record.** pi-subagents records `provider/id[:level]`.
    The provider is the part before `/`. The model is the `childModel` result.
13. **Phase.** A Run attempt session folder `sessions/<n>` takes the phase of
    the `session` record number `n` in `history.jsonl`. If there is none, it
    takes `result.json` `sessions[n-1].phase`. Triage, Issue ranking, and Retro
    sources have the phases `triage`, `selection`, and `retro`.
14. **Time.** A fact's `occurredAt` is the timestamp of its row, normalized with
    `toISOString`. A fault or a clearing has the time when the recorder first
    appends it. The recorder never appends the same fault or clearing twice
    (decision 16), so a later read does not change that time.
15. **Source file.** Triage, Issue ranking, and unattended Retros write
    `source.json` when they create their directory:
    `{ "issue"?: N, "pid": P, "host": H }`. They add `"endedAt"` in a `finally`
    block when the session ends, also after an error. Both writes use a
    temporary file and `rename`, and never throw: a failed write is reported on
    stderr, and the session runs. The recorder reads the issue from `issue-N` in
    the path, or from `source.json`. Without `source.json`, a triage source has
    no issue.
16. **Fault index and fault occurrences.**
    - The recorder keeps an index of the `usage.faulted` and
      `usage.fault-cleared` events in the ledger. It builds the index with
      `readAfter` from position 0 at its first catch-up, and reads only the
      newer events before each source after that. Each read pages with
      `readAfter` until it returns fewer events than its limit. The open faults
      of a source are its faults without a clearing.
    - A fault has a base: `<source key>:<reason>:<file>:<line>:<hash>`. The hash
      is the SHA-256 of the bytes of that file, or `-` for a file or folder that
      cannot be read. A fault key is `usage-fault:<base>:<n>`. The occurrence
      `n` is 1 plus the number of cleared occurrences of that base in the index.
      A fault that comes back after a clearing, even with the same bytes,
      therefore gets a new key.
    - The recorder appends a fault only when the index has no open fault with
      that base. It appends one `usage.fault-cleared`, with the key
      `usage-fault-cleared:<fault key>`, for each open fault of the source that
      the new read does not find.
    - The ledger is the record of faults. A lost or deleted marker loses
      nothing.
17. **When a source is finished.** The hook says that its own source is
    finished. Catch-up decides this itself. A source is finished when:
    - Run attempt: `result.json` exists, or no process holds the issue lock
      (`probeIssueLock`) and no file in it changed in the last hour.
    - Retro: no process holds the issue lock, and `source.json` has `endedAt` or
      no file in it changed in the last hour.
    - Triage or Issue ranking: `source.json` has `endedAt`, or no file in it
      changed in the last hour and the `pid` of `source.json` (when present and
      on this host) is not alive.

    The hour guards against a detached Pi process that still writes after its
    Patchmill process died. The hour alone does not prove that the writer is
    gone, so decision 20 also reads a source again when its files change. A
    source that is not finished is read again at a later catch-up. A source
    whose hook ran stays finished in the recorder's memory until a recording of
    it succeeds, also when `endedAt` was not written.

18. **One run root.** Catch-up reads only the `paths.runsDir` of the checkout
    that runs `patchmill run`. Source keys have no checkout prefix, so a moved
    checkout does not count twice. Two checkouts that share a ledger make the
    same source key only when they start a source in the same second and draw
    the same 16 random bits. This slice accepts that risk. When it happens, rows
    with the same identity give `conflict` faults, but other rows count twice.
19. **Two appends for each source.** The first `append` holds all facts. If it
    fails with `idempotency-conflict`, the recorder appends the facts one at a
    time, and each fact that conflicts becomes a `conflict` fault for its file
    and line. The evidence read gives each fact its line and its file hash for
    this purpose. They stay in memory and are not part of the payload. The
    second `append` holds the new faults and the clearings. They are computed
    after the first append, so a conflict that still exists is never cleared.
    Any other append error leaves the marker unchanged, and the next catch-up
    reads the source again.
20. **Marker and inventory.** `usage-recorded.json` holds `ledgerId`, `status`
    (`recorded` or `faulted`), the fact count, the skipped entries, `stopped`,
    `writtenAt`, and an inventory.
    - The **inventory** lists the path, size, and modification time of every
      input of the source: all files in its session folders (top level),
      `history.jsonl`, `result.json`, `retro.json`, `source.json`, every child
      file that a notice names (with `missing: true` when it does not exist),
      and, while an async launch is unresolved, the Console files that decision
      24 searches. The recorder lists the inventory again at each catch-up and
      stats every listed path, so a new file, a missing file, a restored file,
      or a changed file all differ.
    - **Stable read.** The reader stats each file, reads all its bytes into one
      buffer, and stats it again. It parses rows with the pure
      `parseSessionRows(buffer)` and computes the file hash from that same
      buffer, and stamps the inventory with the first stat. If the two stats
      differ, the read is unstable: the recorder appends nothing, writes no
      marker, and reads the source again at the next catch-up.
    - `stopped` is true when the producer is known to have stopped:
      `result.json` exists, `source.json` has `endedAt`, or `retro.json` has a
      status other than `started`. It is false for a source that is finished
      only by the quiet hour.
    - The recorder writes the marker after both appends, with a temporary file
      and `rename`. Catch-up reads a source when the marker is missing, has
      another `ledgerId`, has the status `faulted`, or has an inventory that
      differs from the inputs now. So a late first log, a late write, a repair,
      a restored child file, or a fault that comes back is read again.
21. **Catch-up times.** `patchmill run` awaits `catchUp` after it opens the
    ledger, before the Runner shell starts. `runOneIssue`, when it has no issue
    number, awaits `usage.beforeSelection()` after the merge sweep and
    `workflow.sync`, before the conflict search. The recorder runs `catchUp`
    there, so the usage of a merge-sweep Retro is in the ledger before the issue
    is chosen. Usage of an Issue ranking session is recorded when that session
    ends, inside the selection. If that append fails, the next selection retries
    it.
22. **Failure handling.** `sourceEnded`, `beforeSelection`, and `catchUp` never
    throw. They report each problem on stderr. A recording problem never stops a
    Run attempt or the Runner.
23. **Runner identity.** The events use `runner.name` = the host name from the
    Lifetime lock record, and the `instanceId` from the same record. A replay
    ignores runner identity (#233 decision 5), so another Runner can re-record a
    source.
24. **Async subagent recovery.** An async launch is a `subagent` tool result
    with `details.asyncId` and no child usage. Its usage counts, in this order:
    - **Completion form:** the child records of the first `completions[]` entry
      with `runId` = `asyncId` in the same source file (decision 5). Their
      `file` is `async/<asyncId>/completion`, and their key uses that name and
      the child index, not the row ID. A repeated wait that returns the same
      completion therefore replays the same keys.
    - **File form:** the child session file that a `subagent-notify` entry names
      in `runs[].sessionValue` for that `runId`, also when that file is outside
      the source. The notice is searched in the source file. For a launch in
      `console-planning.jsonl`, the notice is also searched in the top-level
      files of `issue-N/console/`, reading only `subagent-notify` entries,
      because the projection drops custom entries. Console usage itself never
      counts. Each own usage row of the child file gives a fact with `file`
      `async/<asyncId>/file`, keyed by its entry ID.
    - The evidence read returns both forms when both exist. The recorder chooses
      one form for each launch and keeps it: the form that the ledger already
      holds for that launch, else the completion form, else the file form. When
      the held form is no longer in the evidence, the recorder never falls back
      to the other form. The launch becomes a skip with `held-form-missing`: it
      does not block budgets, and the source is not recorded for retention. The
      recorder learns the held form from the same ledger scan that builds the
      fault index (decision 16), from the `file` of `usage.recorded` events. So
      a lost marker or a wait that arrives after recovery does not count a child
      twice.
    - Without either form, the launch is skipped and reported, like decision 3.
      It does not block budgets, and its source is not recorded for retention.
      The inventory includes the searched files, so a later notice or a restored
      file is read again.

    A bad row in a recovered file is a fault, like a row in the source. In this
    clone, 61 of 82 async launches have completion records, 16 more have a
    notice with an existing child file, and 5 would be skipped.

## Modules

### Usage events (`src/ledger/usage-events.ts`, `src/ledger/types.ts`)

Three new types, all at version 1. None requires `issue` or `runAttemptId` in
the envelope, because triage and Issue ranking have no Run attempt. The recorder
sets `issue` when the source has one, and `runAttemptId` for every Run attempt
source.

```ts
type UsagePhase =
  | "planning"
  | "implementation"
  | "triage"
  | "selection"
  | "retro";

type UsageRecordedPayload = {
  source: string; // source key, relative to paths.runsDir
  file: string; // session file, relative to the source directory
  phase: UsagePhase;
  provider?: string;
  model?: string;
  inputTokens: number; // without cache tokens
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number; // Pi's estimate
  unpriced: boolean;
};

type UsageFaultReason =
  | "unreadable" // a file or folder cannot be read, or a line is not JSON
  | "invalid-usage" // a usage row, its tokens, cost, or time is not valid
  | "missing-cost" // a usage row has tokens but no cost
  | "conflict"; // an idempotency key exists with other content

type UsageFaultedPayload = {
  source: string;
  reason: UsageFaultReason;
  file?: string; // relative to the source directory
  line?: number; // 1-based
  detail: string; // a fixed text for the reason; never log content
};

type UsageFaultClearedPayload = { source: string; faultKey: string };
```

The payload parsers reject unknown keys and check every number: finite and not
negative. Some token count is above 0, because zero-token rows are not facts.
`unpriced` is true exactly when `costUsd` is 0, which is the glossary meaning of
Unpriced usage.

### Usage evidence (`src/usage/evidence.ts`, `src/usage/source.ts`)

```ts
type UsageSource = {
  kind: "run-attempt" | "triage" | "selection" | "retro";
  dir: string; // absolute
  key: string; // relative to paths.runsDir
  issue?: number;
  runAttemptId?: string;
};

type UsageFact = {
  idempotencyKey: string;
  occurredAt: string;
  payload: UsageRecordedPayload;
  line: number; // in memory only, for a conflict fault
  fileHash: string; // in memory only, for a conflict fault
};

type UsageFault = {
  base: string; // decision 16, without the occurrence
  payload: UsageFaultedPayload;
};

type UsageEvidence = {
  facts: UsageFact[];
  faults: UsageFault[];
  skipped: Skip[]; // decisions 3, 8, 24
  inventory: FileStamp[]; // decision 20
  stopped: boolean; // decision 20
  unstable: boolean; // a file changed during the read (decision 20)
  asyncForms: AsyncForms[]; // decision 24; the recorder chooses
};

type Skip = {
  entry: string; // "sessions/2" or "async/<asyncId>"
  why:
    | "no-phase"
    | "planning-record-missing"
    | "async-usage-not-found"
    | "held-form-missing";
};

type AsyncForms = {
  asyncId: string;
  completion?: UsageFact[];
  file?: UsageFact[];
};

type FileStamp =
  | { path: string; size: number; mtimeMs: number }
  | { path: string; missing: true }; // a named child file that is gone

function sourceAt(
  runsDir: string,
  dir: string,
): Promise<UsageSource | undefined>;
function listSources(runsDir: string): Promise<UsageSource[]>;
function isFinished(
  source: UsageSource,
  input: FinishedInput,
): Promise<boolean>;
function readUsageEvidence(source: UsageSource): Promise<UsageEvidence>;
```

`readUsageEvidence` applies decisions 5 to 13. Its result depends only on the
directory content, so a hook and a catch-up give the same events.

The session reader in `src/kernel/pi-cost.ts` gains a row-level read of one
file: each line with its line number and the parsed value or a parse error.
`readSessionFiles` uses it and keeps its current behavior. The record parser
(`src/kernel/pi-usage-records.ts`) gains:

- `usageCandidates(record)`: the usage objects of one row, each with its kind
  (`own`, `child`, or `aggregate`), its child index, its raw model, and its
  provider. It applies the existing rule that an aggregate counts only when no
  child has usage. It does not check the usage objects.
- `readUsageAmounts(raw)`: decision 9 for one usage object.
- `childModel`, now exported.

`parseUsageRecord` and the cost reports keep their output.

### Usage recorder (`src/usage/recorder.ts`)

```ts
type UsageRecorder = {
  /** Records one finished source. Never throws. */
  sourceEnded(dir: string): Promise<void>;
  /** Records every unrecorded finished source. Never throws. */
  catchUp(): Promise<void>;
};

function createUsageRecorder(input: {
  ledger: EventLedger;
  runsDir: string;
  runner: RunnerIdentity;
  host: string;
  now: () => Date;
  log: (line: string) => void;
  probeIssueLock?: (path: string) => Promise<boolean>;
  isProcessAlive?: (pid: number) => boolean;
}): UsageRecorder;

function isUsageRecorded(dir: string, ledgerId: string): Promise<boolean>;
```

What callers must know:

- **Order.** For one source: the fact append, then the fault append, then the
  marker. A crash at any point only causes a replay of facts on the next
  catch-up. The fault index prevents a second fault or clearing.
- **Cost.** The first catch-up of a Runner reads the whole ledger once to build
  the fault index and the async form index. Later catch-ups read only new
  events.
- **Idempotency.** Every fact has a fixed key and fixed content, so any number
  of catch-ups give the same ledger.
- **Reports.** Each new fault prints one stderr line
  `patchmill run: usage-data fault in <source key>: <reason> <file>:<line>`.
  Each skipped entry prints one line when the recorder first sees it: a pair of
  entry and reason that the previous marker of the source does not hold. So a
  skip that appears after recording, such as `held-form-missing`, is reported
  once too:
  `patchmill run: usage skipped for <source key>/<folder>: no phase recorded`,
  `patchmill run: usage skipped for <source key>/<folder>: planning record missing`,
  `patchmill run: usage skipped for <source key>/async/<asyncId>: subagent usage not found`,
  or
  `patchmill run: usage skipped for <source key>/async/<asyncId>: recorded subagent usage missing`.
- **Retention.** `isUsageRecorded(dir, ledgerId)` is true only when the marker
  has that `ledgerId`, the status `recorded`, no skipped entry, an inventory
  equal to the inputs now, and either `stopped` or a `writtenAt` at least 7 days
  old. The marker is written again only when its inputs change, so `writtenAt`
  says how long they have been stable. A later retention policy must keep every
  directory for which it is false.
- **Concurrency.** One Runner owns a clone (Lifetime lock). The recorder runs
  hook calls and catch-ups one at a time. So no other writer appends usage
  faults between an index read and an append. If an append of a fault or a
  clearing still fails with `idempotency-conflict`, the recorder reports it on
  stderr and leaves the marker `faulted`.

What stays hidden: the source discovery, the finished rules, the marker format,
the fault index, the key format, and the batch logic.

### Kernel hooks

`RunOnceDeps` gets:

```ts
usage?: {
  sourceEnded(dir: string): Promise<void>;
  beforeSelection(): Promise<void>;
};
```

The `TriageDeps`, `RankingDeps`, and `RetroSessionDeps` picks include it.

- `runOneIssue`, when it has no issue number, awaits `beforeSelection()` after
  the merge sweep and `workflow.sync`, before the conflict search. It awaits
  `sourceEnded(runDir)` in the outer `finally` of the attempt, after
  `result.json` is written and before the lock is released, also when the
  attempt throws.
- `runTriage`, the Issue ranking session, and `runUnattendedRetro` write
  `source.json` when they create their directory. In a `finally` block they add
  `endedAt` and await `sourceEnded(dir)`.

### `patchmill run` (`src/cli/commands/run/main.ts`)

When `openEventLedger` returns a ledger, `main` makes the recorder, sets
`deps.usage` with `beforeSelection` = `catchUp`, and awaits `catchUp()` before
the Runner shell starts. Without a ledger, `deps.usage` stays undefined. The
shell and the work sources do not change.

### Glossary

`GLOSSARY.md` gets:

> **Usage-data fault**: Pi usage evidence that Patchmill cannot turn into a
> trusted usage fact, because it is missing, malformed, or conflicting.
> Patchmill records it as a Ledger event and never as usage with zero cost.
> _Avoid_: usage error, $0 usage

## Visual explanation

The diagram shows who calls the recorder, and how one source becomes Ledger
events.

```mermaid
flowchart TD
  subgraph kernel ["Kernel flows (deps.usage)"]
    sel["runOneIssue, after the merge sweep<br/>beforeSelection()"]
    ro["runOneIssue finally<br/>sourceEnded(runDir)"]
    tr["triage, Issue ranking, Retro<br/>finally: endedAt, sourceEnded(dir)"]
  end
  main["patchmill run<br/>catchUp() at start<br/>(only with a ledger)"]
  sel & ro & tr --> rec
  main --> rec
  subgraph usage ["src/usage"]
    rec["Usage recorder<br/>finished? marker current?<br/>fault index"]
    ev["readUsageEvidence<br/>session files, rows, own entries,<br/>phases, keys"]
    rec --> ev
  end
  ev --> parser["pi-cost, pi-usage-records<br/>row read, usageCandidates,<br/>readUsageAmounts"]
  rec -->|"1: facts  2: faults, clearings"| ledger[("EventLedger.append<br/>usage.recorded<br/>usage.faulted<br/>usage.fault-cleared")]
  ledger -->|"readAfter: fault index"| rec
  rec -->|"after both appends"| marker["usage-recorded.json<br/>recorded or faulted"]
  marker -.->|"isUsageRecorded"| retention["later retention policy"]
```

One source, step by step:

```text
record(source)
  evidence = readUsageEvidence(source)       # facts, faults, skips, forms
  unstable -> stop; no events, no marker; read again at the next catch-up
  refresh the fault and async form indexes from the ledger
  choose one form per async launch: held, else completion, else file
    held form missing -> skip held-form-missing; never the other form
  append(facts)
    idempotency-conflict -> append one at a time; each conflict -> a fault
    other error          -> stop; the marker does not change
  refresh the fault index from the ledger
  open = open faults of this source in the index
  new = faults whose base is not open, keyed with the next occurrence
  cleared = open faults whose base is not in the faults
  append(new + cleared)
  write marker: faulted if any fault remains, else recorded; with inventory
```

## Testing

The tests use fixtures cut from real Pi session logs in this clone. The fixtures
keep IDs, timestamps, roles, models, providers, `usage`, and the subagent
`details` fields that the parser reads. They replace message text with `"…"`. A
`README.md` in the fixture folder names the source run of each file. They live
in `test-support/fixtures/pi-usage/`. The ledger tests use the real clone-local
backend with SQLite in a temporary directory.

Evidence tests (`src/usage/evidence.test.ts`):

- A parent assistant message gives one fact with provider, model, the four token
  counts, and the cost.
- A subagent tool result with child usage gives one fact for each child. A child
  session file and a transcript in subfolders add nothing.
- A subagent tool result without child usage gives one aggregate fact. This
  fixture is derived from a real tool result, because no real one lacks child
  usage. Its `README.md` entry says so.
- An async launch with two later `bg_wait` rows that return the same completion
  gives completion facts with the same keys from both rows, so they count once.
- An async launch with only a `subagent-notify` entry gives a file form with one
  fact for each own usage row of the named child file, with `file`
  `async/<asyncId>/file`. A launch in `console-planning.jsonl` whose notice is
  only in the issue's raw Console log also gives a file form (the real #367
  shape). An async launch with neither form, or with a missing file, is a skip
  with `async-usage-not-found`.
- An interactive Run attempt whose planning folder has no
  `console-planning.jsonl` has a `planning-record-missing` skip.
- A file that changes during the read makes the source not finished.
- A compaction entry with top-level `usage` gives one fact with the model of the
  latest earlier assistant message.
- A real Pi fork (header first, then copies) counts only its own rows.
- A `console-planning.jsonl` with replies counts all its rows. A
  `console-planning.jsonl` with only the `No reply` row gives nothing.
- A zero-token error row gives nothing. An empty session folder and a file with
  only a header give nothing.
- A row with `cost.total: 0` and tokens gives `unpriced: true`.
- Faults, each without a fact for the bad row: no cost (`missing-cost`); a token
  `"x"` and a cost `"x"` (`invalid-usage`); no timestamp in a file with a header
  (`invalid-usage`); an assistant message without `usage` in a file with a
  header (`invalid-usage`); a broken line next to a valid row in the same file
  (`unreadable` for that line, a fact for the valid row).
- A Run attempt folder without phase evidence is in `skipped`.

Recorder tests (`src/usage/recorder.test.ts`, real SQLite):

- Recording a source, removing its marker, and recording it again adds no events
  (acceptance criterion).
- A fixture with two Run attempts of one issue gives facts with the right issue,
  `runAttemptId`, and phase (acceptance criterion).
- A persistent fault, read twice with a later clock and with the marker deleted
  between the reads, gives one fault event.
- A repaired fault gives one `usage.fault-cleared`. Breaking the file again in
  the same way gives a new fault with occurrence 2.
- A changed row after recording gives a `conflict` fault, and the other new
  facts of the source are recorded. A second catch-up with the row still changed
  gives no clearing and no new fault.
- A Run attempt without `result.json` whose issue lock is held is not read. It
  is read at a later catch-up of the same recorder after the lock is free and
  the hour has passed.
- A triage source with `source.json` without `endedAt` is not read while its pid
  is alive. With a dead pid, it is not read while a file changed in the last
  hour.
- A Retro source without `source.json` is not read while its issue lock is held,
  even after an hour.
- A marker with another `ledgerId` makes the source record again.
- A failed append leaves the marker unchanged, and the next catch-up records the
  source.
- A source with a skipped folder is not `isUsageRecorded`. A source finished
  only by the quiet hour is not `isUsageRecorded` until its marker is 7 days
  old.
- A recorded source whose file grows gets the new facts at the next catch-up. A
  recorded source whose row breaks later gets a new fault. A new first log in a
  recorded source is read at the next catch-up.
- An async launch recorded in the file form, then given a `bg_wait` completion,
  with the marker deleted: no completion facts are added. A launch with both
  forms on its first recording uses the completion form.
- An async skip whose notice appears later is recorded at the next catch-up.
- A notice that names a missing child file gives a skip. Restoring only that
  file, without touching the parent or the notice log, records it at the next
  catch-up.
- An async launch recorded in the file form whose child file is then removed
  while a completion exists: a fresh recorder without a marker adds no
  completion facts and reports `held-form-missing`.
- An unstable read writes no events and no marker, and the next catch-up records
  the source.
- A source whose hook ran but whose `endedAt` write and first append failed is
  recorded at the next `beforeSelection`, within the hour.
- With more than 500 events before a fault, a new recorder still finds the open
  fault and appends no second one.

Other tests:

- Catalog tests for the three payloads: valid, missing field, unknown key, zero
  tokens, `unpriced` that does not match `costUsd`.
- `runOneIssue` calls `beforeSelection` after the merge sweep and before the
  conflict search, and calls `sourceEnded` also when the attempt throws.
- Triage, Issue ranking, and Retro write `source.json` and call `sourceEnded`
  after a failed session. A failed `source.json` write does not stop the
  session.
- `main.test.ts`: `patchmill run` runs a catch-up before the shell starts. The
  existing control-plane test, which runs without a ledger, stays green.
- The cost report tests stay green without edits.

## Companion artifacts

- `GLOSSARY.md`: adds **Usage-data fault** ([GLOSSARY.md](../../GLOSSARY.md)).
