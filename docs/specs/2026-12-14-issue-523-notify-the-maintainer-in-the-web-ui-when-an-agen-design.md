# Notify the maintainer in the web UI when an agent is waiting

Issue: [#523](https://github.com/rochecompaan/patchmill/issues/523)

## Intent

When an agent waits for the maintainer, the web UI only shows that state if the
maintainer already has that issue's page open. The board refreshes every 15
seconds, `src/web/board-projection.ts` never sets `status: "waiting"`, and no
browser notifications exist. A blocked worker waiting for guidance (#521) shows
up in the Blocked column instead of waiting in its phase column, and waits
inside the console process (questions, supervisor requests, and dialogs) are
invisible to the web UI.

After this change, Patchmill records every open wait of an active Interactive
Issue run in the run's progress snapshot, projects it onto the board card in its
phase column, streams wait changes to every open page, shows a `"N waiting"`
indicator in the top bar on all views, and sends a browser notification once per
wait (per `patchmill serve` process lifetime) unless a client is already looking
at that issue.

## Agreed scope

These decisions come from Issue #523 and the planning discussion with the
maintainer:

- **Option A (progress snapshot only for now):** Record open waits in
  `progress.json` (`RunSnapshot` and `RunProgress`). Do not open the Event
  ledger in interactive runs or `patchmill serve` here. `wait.started` and
  `wait.ended` ledger events follow when interactive runs append Run attempt
  events (#236 or later). (`runOneIssue` also appends each projected snapshot to
  the per-attempt diagnostic `history.jsonl`, which is not the Event ledger.)
- **Six wait kinds:** `question` (settled interactive planning conversation
  awaiting maintainer input), `guidance` (blocked implementation worker waiting
  in `awaitGuidance`), `gate` (planning PR merge wait in `continueGate`),
  `review` (implementation PR merge wait in `reviewWait`), `supervisor` (worker
  asked the supervisor for a decision), and `dialog` (an in-run console UI
  select or confirm dialog). Post-run dialogs such as `patchmill_offer_retro`
  occur after the Run attempt ends and the Issue lock is released, so they are
  not Run waits.
- **Card projection:** A waiting card stays in its phase column with
  `status: "waiting"` and the newest wait's short plain reason. Opening the
  issue page does not clear the waiting state; only ending the wait does.
- **Board-wide stream:** `GET /api/events` (and multiplexed `waits` / `notify`
  frames on `GET /api/issues/:n/events`) pushes wait changes and notification
  triggers to every open board and issue page while keeping at most one SSE
  connection per browser tab.
- **Header indicator:** Both board and issue pages show a `"N waiting"` control
  in the top bar when waits are open. Clicking it lists waiting issues oldest
  first and opens the selected issue.
- **Browser notifications:** The server waits 30 seconds from first observation
  of a wait, fresh-reads active waits, checks whether the wait is still open and
  no client is attending that issue, and emits `notify` at most once per wait
  per `patchmill serve` lifetime. Each tab creates a `Notification` with tag
  `issue-<N>-wait-<id>` to request OS/browser coalescing. Clicking focuses the
  tab and opens `#/issue/<N>`. Permission is requested only from a
  `"Turn on notifications"` control. Terminal-only waits say so in the
  notification body.

## Current behavior

- `src/kernel/run-snapshot.ts` defines `RunState` (`"deriving"`, `"planning"`,
  `"implementation"`, `"gate-wait"`, `"review-wait"`, `"blocked"`, `"ended"`)
  and `runSnapshot(...)`, which persists `progress.json` via
  `projectRunProgress` and `writeRunProgress` (`src/kernel/run-progress.ts`)
  from `src/kernel/run-once.ts`. `RunSnapshot` already holds `title?: string`,
  but `RunProgress` omits `title` and has no `waits` field.
- `src/kernel/interactive-loop.ts` (`continueGate`, `workerGuidance`) and
  `src/kernel/review-wait.ts` (`reviewWait`) own the kernel human rendezvous.
  `src/kernel/comments.ts` explains that a planning PR must be merged to advance
  a planning gate. `reviewWait` publishes before awaiting input and loops when a
  recheck finds the PR still unmerged.
- `src/console/controller.ts` (`ConsoleController`) implements `HumanChannel`
  (`src/kernel/human-channel.ts`), handling `awaitContinue`, `awaitGuidance`,
  and `choosePullRequestReadiness`. `src/console/planning-conversation.ts`
  (`PlanningConversation`) clears its pending `launch` on accepted submission
  before `runSnapshot` necessarily leaves `planning`. `src/console/tools.ts`
  invokes `ctx.ui.select` and `ctx.ui.confirm` for planning submission, spec
  explainer, guidance confirmation, and post-run Retro offers.
- `pi-subagents@0.90.0` delivers worker supervisor requests to the Console
  session as custom messages with `customType: "subagent_supervisor_request"`
  (`SUPERVISOR_REQUEST_MESSAGE_TYPE` in
  `node_modules/pi-subagents/src/intercom/supervisor-ui.js`), with details
  containing `id`/`requestId`, `reason`, and `expectsReply`. The agent replies
  through `subagent_supervisor` (`action: "reply"`), which may omit `replyTo`
  (using `to` or implicit selection) and returns the resolved ID in
  `details.replyTo` with `isError` on failure.
- `src/web/file-run-observations.ts` reads `progress.json` and the Issue lock,
  rejecting stale progress older than the lock and reconciling `result.json` via
  `readIssueRunRecords` (`src/web/file-run-records.ts`).
  `src/web/board-projection.ts` (`projectBoardIssue`) sets `column = "blocked"`
  whenever `run.state === "blocked"` and never returns `status: "waiting"`.
- `src/web/presence.ts` (`createPresence`) tracks open `/api/issues/:n/events`
  streams by optional display `name` and typing timers
  (`POST /api/issues/:n/typing` in `src/web/presence-routes.ts`). It does not
  track whether a page is visible and focused.
- `src/web/server.ts`, `src/web/request.ts`, `src/cli/commands/serve/source.ts`,
  and `src/cli/commands/serve/main.ts` wire `/api/board`, `/api/issues/:n`,
  `/api/issues/:n/events`, session routes, and typing routes. There is no
  board-wide `/api/events` SSE endpoint.
- `web/state.js` defines `statuses.waiting` (`dot-wait`, `is-waiting`,
  `mk-wait`) and makes terminal-owned runs view-only in the web UI.
  `web/styles/board.css` styles `.card.is-waiting` and `.mk-wait`. However,
  `web/board.js` overrides `cardClass` with `"is-live"` whenever `issue.live` is
  true, `web/controller.js` drops a board reload requested while a fetch is
  busy, and `web/index.html` has no waiting indicator or notification control in
  `.topbar`.
- `src/web/assets.ts` serves only files listed in `publicFiles`.

## Goals

- Record every open wait of an active Interactive Issue run in `progress.json`
  and remove it when the wait ends or the run ends.
- Show waiting issues in their phase column on the board with
  `status: "waiting"` and the newest wait's short plain reason.
- Push wait changes to all open pages over `GET /api/events` without waiting for
  the 15-second board poll.
- Display a `"N waiting"` indicator in the top bar on both board and issue
  pages, with a list ordered oldest first that opens the chosen issue.
- Send at most one browser notification per wait (per server lifetime) after a
  30-second delay when no client is attending that issue, requesting OS/browser
  coalescing across tabs via a shared tag.
- Request notification permission only when the maintainer activates the
  `"Turn on notifications"` control.

## Non-goals

- Writing `wait.started` or `wait.ended` to the Event ledger (deferred to #236
  or later).
- Persisting notification receipts across `patchmill serve` restarts.
- Post-run dialogs after the Issue run has ended (`patchmill_offer_retro`).
- Terminal notifications or counting a terminal console as attending an issue.
- Web Push or service workers when no Patchmill tab is open.
- Multi-project notification views.
- Changing how #521 reports guidance waits in `ConsoleController.status()`.

## Domain and architecture analysis

### Domain modeling

This change touches existing domain concepts in `GLOSSARY.md` (`Presence`,
`Issue update`, `Console session`, `Web session`, `Review wait`) and introduces
three new concepts in Patchmill's single-context domain
(`docs/agents/domain.md`; no `docs/adr/` directory exists):

- **Run wait**: One open point in an active Interactive Issue run where progress
  pauses for human input. It has an attempt-qualified ID, a kind, a short fixed
  plain reason, a start time, and whether only the terminal console can answer
  it. It ends when answered or when the Run attempt ends, not when an issue page
  is opened. It is distinct from the console-local `Wait` type passed to
  `awaitContinue`.
- **Attendance**: Whether at least one open browser page on an issue's live
  event stream is currently visible and focused. Tracked in memory by `Presence`
  per open stream instance, independent of display name, and cleared
  automatically when that stream closes.
- **Board event stream**: The server-sent event stream at `GET /api/events` that
  pushes open Run waits and delayed notification triggers to every open web UI
  page. Unlike `Issue update`, it is repository-wide and has no replay log.

The implementation plan updates `GLOSSARY.md` with **Run wait**, **Attendance**,
and **Board event stream**, and notes Attendance under **Presence**.

### Codebase design

- **Deep modules and ownership:**
  - `runSnapshot` (`src/kernel/run-snapshot.ts`) remains the **sole writer** of
    `progress.json`. It owns the serialized persistence queue (capturing each
    snapshot value per queued write) and the open `waits` list (`openWait`,
    `closeWait`, cleared on `ended`). Console-side waits flow into `runSnapshot`
    through a narrow `WaitTracker` interface attached to `HumanChannel` during
    an active run, preventing concurrent writers or clobbered snapshots.
  - `ConsoleController` (`src/console/controller.ts`) owns console-side wait
    lifecycle (`question`, `supervisor`, `dialog`) and exposes one helper
    (`withDialogWait`) so `src/console/tools.ts` and
    `choosePullRequestReadiness` do not duplicate wait tracking.
  - `Presence` (`src/web/presence.ts`) owns both named presence and stream-bound
    attendance (`setAttending`, `isAttending`), keyed per open stream instance
    with monotonic client sequence numbers so stale reconnects or closing old
    streams cannot corrupt newer attendance.
  - `createWaitFeed` (`src/web/wait-feed.ts`) is a deep module that hides active
    attempt scanning (reusing `readIssueObservation` / `runFiles`), oldest-first
    sorting, change diffing, 30-second delay timers, fresh-read attendance
    suppression, and once-per-wait notification deduplication behind a small
    interface (`snapshot`, `subscribe`, `close`).
  - `web/waiting-indicator.js` and `web/notifications.js` isolate top-bar
    indicator/popover rendering and browser `Notification` lifecycle from
    `web/app.js`, matching `web/sync-status.js` and `web/project-identity.js`.
- **Seams and adapters:**
  - `WaitFeedClock` (`every`, `after`, `now`) and `readActiveWaits` are injected
    into `createWaitFeed` (real adapters: Node timers and `runsDir` + board
    eligibility reader; test adapters: deterministic fake clock and in-memory
    wait reader).
  - `Presence` is passed into `createWaitFeed` to query `isAttending(issue)`
    (real adapter: `createServePresence` shared through `serve/main.ts`; test
    adapter: `createPresence` with fake clock).
  - Browser `Notification` and `window.focus` / navigation callbacks are
    injected into `web/notifications.js` (real adapter: browser globals; test
    adapter: stub constructor, unsupported/throwing adapter, and spy callbacks
    in `src/web/browser-notifications.test.ts`).
- **Locality and leverage:** All six wait kinds share one canonical `RunWait`
  schema (with short fixed reason strings—never raw prompts or worker request
  bodies), one persistence path (`runSnapshot`), one active-attempt observation
  rule, one board projection rule, one SSE stream, and one notification timer
  policy.

## Design

### 1. Run wait record in `RunSnapshot` and `RunProgress`

Add `RunWaitKind`, `RunWait`, and `WaitTracker` to `src/kernel/run-snapshot.ts`:

```ts
export type RunWaitKind =
  | "question"
  | "guidance"
  | "gate"
  | "review"
  | "supervisor"
  | "dialog";

export type RunWait = {
  readonly id: string;
  readonly kind: RunWaitKind;
  readonly reason: string;
  readonly startedAt: string;
  readonly terminalOnly: boolean;
};

export type WaitTracker = {
  readonly runId: string;
  open(wait: RunWait): void;
  close(id: string): void;
};
```

- `RunSnapshot` adds `waits?: readonly RunWait[]`.
- `runSnapshot(...)` serializes `save()` calls through an internal promise chain
  while starting the first persistence call synchronously (preserving existing
  controlled-persistence test semantics). Each queued step captures its own
  `RunSnapshot` value so an older write can never overwrite a newer one, and
  `observe` runs after that snapshot's persistence settles.
- `runSnapshot(...)` adds:
  - `openWait(wait: RunWait): Promise<void>` — adds or replaces the entry with
    `wait.id`, persists `progress.json`, and notifies `observe`.
  - `closeWait(id: string): Promise<void>` — removes the entry with `id` (no-op
    if absent), persists `progress.json`, and notifies `observe`.
  - `clearWaits(): Promise<void>` — clears all open waits to `[]` (no-op if
    already empty), persists `progress.json`, and notifies `observe`.
  - `flush(): Promise<void>` — waits for all already-queued persistence writes
    to settle.
  - `ended(...)` clears `waits` to `[]` so ended runs never retain open waits.
- `RunProgress` (`src/kernel/run-progress.ts`) keeps `schemaVersion: 1` and
  adds:
  - `title: string | null` (projected from `snapshot.title ?? null`)
  - `waits: readonly RunWait[]` (projected from `snapshot.waits ?? []`)
- `parseRunProgress` stays backwards-compatible with existing `progress.json`
  files: missing `title` parses as `null`, and missing `waits` parses as `[]`.
  Malformed `title` or malformed `waits` entries fail validation and return
  `undefined`.
- `HumanChannel` (`src/kernel/human-channel.ts`) adds an optional method:
  `setWaitTracker?(tracker: WaitTracker | undefined): void`.
- `src/kernel/run-once.ts` attaches an invalidatable `WaitTracker` (carrying
  `runId` and forwarding `open`/`close` to
  `snapshot.openWait`/`snapshot.closeWait` while active) to `deps.human`
  **inside** the lock-protected `try` block (never before the `try` that guards
  `lock.release()`). In `finally` on **every** exit path (normal or throwing),
  **before** releasing the Issue lock, `runOneIssue` invalidates the tracker,
  detaches it in its own guarded `try/catch` (`human.setWaitTracker(undefined)`,
  which stops console reconciliation), calls `await snapshot.clearWaits()` and
  `await snapshot.flush()` in a guarded `try/finally` so a throwing
  attach/detach or clear failure can never skip `flush()` or `lock.release()`.
- `RunWait.reason` is always a short fixed plain string—never raw prompt text,
  issue summaries, or worker supervisor request bodies—so the repository-wide
  stream cannot leak private session content.

### 2. Recording all six wait kinds

Every wait receives an **attempt-qualified** unique ID
(`${runId}:${kind}:${seq}` or `${runId}:supervisor:${requestId}`, where `seq` is
a monotonic counter per attempt) so waits never collide within one attempt or
across separate attempts.

`terminalOnly` reflects the actual answer path:

- `gate` and `review` waits are answered by merging the pull request on GitHub
  or Forgejo, so `terminalOnly` is always `false`. Merging does not itself
  advance the Run attempt: the maintainer still tells the Console agent to
  continue (`awaitContinue` / `reviewWait`).
- In a **Web session** (`terminalOnlyConsole: false`), chat replies and
  select/confirm dialogs (`LiveQuestion`) are answered in the web UI, so
  `question`, `guidance`, `supervisor`, and `dialog` have `terminalOnly: false`.
- In a **terminal console** (`terminalOnlyConsole: true`), the web UI is
  view-only while the Console session lock is held (`web/state.js`), so
  `question`, `guidance`, `supervisor`, and `dialog` have `terminalOnly: true`.

| Kind         | Owner                                                  | Opened when                                                                                                                                                                                                                                                                      | Closed when                                                                                                                                                                                                                                                                         | Reason                                                                              |
| ------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `gate`       | `run-once.ts` / `continueGate` (`interactive-loop.ts`) | Opened at the guarded `human` rendezvous inside `continueGate`, with the wait ID and lifetime owned by the outer `runOneIssue` loop (`run-once.ts`)                                                                                                                              | Closed by `runOneIssue` only when the gate advances (facts no longer pause at that gate) or the run exits (`finally`), so the persisted wait ID stays open _between_ unsuccessful rechecks                                                                                          | `"Merge the spec PR"`, `"Merge the plan PR"`, or `"Merge the planning PR"`          |
| `review`     | `reviewWait` (`review-wait.ts`)                        | Only after publishing (or restoring an already-published PR on restart without republishing), right before `human.awaitContinue({ kind: "review", ... })`                                                                                                                        | When `reviewWait` exits (`finally`); an unsuccessful merge recheck loop retains the same wait ID                                                                                                                                                                                    | `"Merge the PR"`                                                                    |
| `guidance`   | `workerGuidance` (`interactive-loop.ts`)               | Only when `human` is present, right before `human.awaitGuidance(...)`                                                                                                                                                                                                            | When `awaitGuidance` resolves or throws (`finally`)                                                                                                                                                                                                                                 | `"Needs your guidance"`                                                             |
| `question`   | `ConsoleController` / `extension.ts`                   | Pi `agent_settled` (`!event.aborted`, after retries, compaction, and queued continuations) while `planning.launch` is still active, the last assistant message did not end with `stopReason: "error"` or `"aborted"`, and no other wait is open                                  | `before_agent_start`, `agent_start`, `planning.submit`, or run end/shutdown                                                                                                                                                                                                         | `"Question"`                                                                        |
| `supervisor` | `ConsoleController` / `extension.ts`                   | Fast path: Pi `message_start` for `customType: "subagent_supervisor_request"` with `expectsReply !== false`. Discovery path: periodic read-only scan of the active worker's supervisor channel via `src/console/supervisor-requests.ts` while an implementation worker is active | Successful (`!isError`) `tool_result` for `subagent_supervisor` resolving that request ID (`details.replyTo` or explicit `replyTo`/`to`), periodic read-only reconciliation via `src/console/supervisor-requests.ts` (independent of model turns), worker exit, or run end/shutdown | `"Worker needs a decision"`                                                         |
| `dialog`     | `ConsoleController` & `tools.ts`                       | Before `ctx.ui.select` / `ctx.ui.confirm` via `withDialogWait` during an active run (`choosePullRequestReadiness`, `patchmill_submit_planning_result`, `patchmill_ask_spec_explainer`, `patchmill_confirm_block_guidance`)                                                       | Dialog resolves, cancels, or throws (`finally`)                                                                                                                                                                                                                                     | `"Approve planning"`, `"Mark PR ready?"`, `"Spec explainer?"`, `"Confirm guidance"` |

Notes on wait behavior:

- Unattended runs (`!human`) never open any waits.
- Post-run dialogs (`patchmill_offer_retro`) run only when `!this.active` and no
  tracker is attached, so `withDialogWait` is a no-op outside an active run.
- Because `PlanningConversation.submit` clears `planning.launch` synchronously
  on accepted submission and `question` opens only on `agent_settled` with
  `!event.aborted` (not `agent_end`), neither a late `agent_end`, a post-stop
  abort, nor a queued continuation/retry/compaction can open a spurious
  `question` wait.
- Supervisor request discovery, expiry, and withdrawal are handled through a
  small injected `listPendingSupervisorRequests(workerRunId)` seam (real
  read-only adapter in `src/console/supervisor-requests.ts`, resolving the
  pinned `pi-subagents` package root via `resolvePiSubagentsPackageRoot()` from
  `src/pi/pi-subagents-package.ts` rather than an unexported subpath import, and
  reading the worker's supervisor channel directories matching `workerRunId`
  using the package's `(runId, agent, childIndex)` layout from
  `resolveSupervisorChannelDir`). Both the fast path (`message_start`, checking
  `details.runId === activeWorkerId`) and the periodic discovery path require an
  active tracker and must match the currently bound `pi-subagents` **worker**
  `asyncId` (`WorkerLauncher.active()?.id`), while Patchmill's Run attempt
  `runId` is reserved for persisted wait IDs
  (`${runId}:supervisor:${requestId}`). To prevent a deferred same-worker scan
  from reopening a request that a successful `subagent_supervisor` `tool_result`
  just closed, `ConsoleController` tracks a per-worker `repliedSupervisorIds`
  set and increments a `scanEpoch` on every reply or worker change, discarding
  stale scan results and ignoring already-replied IDs. Polling runs whenever an
  implementation worker is active and stops immediately when the worker ends,
  the tracker is detached, or the console shuts down.
- When `ConsoleController.shutdown()` runs, it closes every console-opened wait
  before clearing the tracker.
- For `guidance`, `run-once.ts` passes `terminalOnly` from `human` (or
  `HumanChannel.terminalOnly?: boolean`, `true` for terminal console and `false`
  for Web session) so `guidance` reflects whether the maintainer must answer in
  the terminal.

### 3. Board projection and card display

- `RunObservation` (`src/web/file-run-observations.ts`) adds
  `waits: readonly RunWait[]` (populated from `latest.progress.waits` only when
  `live && latest.finishedAt === null && p?.state !== "ended"` and the lock is
  not newer than `latest.startedAt`, else `[]`).
- `IssueSummary` (`src/web/api-types.ts`) adds:
  - `readonly waitingReason: string | null`
  - `readonly waits: readonly RunWait[]`
- In `projectBoardIssue` (`src/web/board-projection.ts`):
  - Compute `waiting = run.live && run.waits.length > 0`.
  - When `run.live && run.state === "blocked" && waiting` (a live interactive
    guidance wait), keep the card in its phase column rather than moving it to
    `blocked`: set
    `column = run.phase === "implementation" ? "implementing" : "planning"` and
    `phase = run.phase === "implementation" ? "implement" : phase`. Non-live
    `needsInfo`, `incomplete`, or unattended `blocked` runs still go to
    `column = "blocked"`, `status = "blocked"`.
  - When
    `run.live && (run.state === "gate-wait" || run.waits.some((w) => w.kind === "gate"))`,
    set `column = "review"` and
    `phase = run.stage === "plan" ? "plan-review" : "spec-review"` even if the
    60-second host PR cache has not yet refreshed to include the newly opened
    planning PR or while `runOneIssue` is temporarily in `state: "deriving"`
    during a suspended gate recheck.
  - When `run.live && run.state === "review-wait"`, set `column = "code"` and
    `phase = "code-review"` even if the warm host PR cache does not yet list the
    newly opened implementation PR.
  - When `waiting` is true and `column !== "blocked"`:
    - `status = "waiting"`
    - `waitingReason = run.waits[run.waits.length - 1]!.reason` (the newest open
      wait's reason)
    - `waits = run.waits`
  - Otherwise `waitingReason = null` and `waits = []`.
- Update shared test/sample constructors (`test-support/board-fixture.ts`,
  `src/web/samples/board.ts`, `src/web/sample-data.ts`) so `waitingReason` and
  `waits` are always present and sample waiting cards display their reason.
- In `web/board.js`:
  - `cardClass` checks `issue.status === "blocked"` first, then
    `issue.status === "waiting"` (`"is-waiting"`), then `issue.live`
    (`"is-live"`).
  - `boardMarkers(issue)` in `web/state.js` uses
    `issue.waitingReason || "Waiting for reply"` as the `.mk-wait` pill label
    when `issue.status === "waiting"`.
  - Opening the issue page does not alter `waits` or `status`.

### 4. Presence attendance

- Extend `Presence` (`src/web/presence.ts`):
  - `join(issue, name, send, options?: { clientId?: string; connectionId?: string }): () => void`
  - Each open stream gets its own internal stream record keyed by its
    server-issued `connectionId` (never overwritten by a reconnecting stream
    sharing the same `clientId`). A stream joined with a valid `clientId` and
    `connectionId` starts in a bounded initial-attendance grace state
    (`ATTENDANCE_GRACE_MS = 2000` ms) until its first matching `setAttending`
    report arrives, the grace timer expires, or that stream leaves.
  - `setAttending(issue: number, clientId: string, connectionId: string, attending: boolean, seq?: number): boolean`
    — matches **only** the open stream record whose `clientId` and
    `connectionId` both match, clears that stream's pending-attendance grace
    state, and updates its attending flag only when `seq` is greater than or
    equal to the last applied `seq` for that stream (defaulting `seq = 0` for
    simple callers). A delayed report from a previous stream's `connectionId`
    returns `false` (`409 not_present`) once that old stream has left—and even
    if the old and replacement streams temporarily overlap before teardown, the
    exact `(clientId, connectionId)` match isolates it to the old stream record
    and can never clear the replacement stream's grace window.
  - `isAttending(issue: number): boolean` — returns `true` when at least one
    open stream on `issue` has `attending === true`.
  - `hasPendingAttendance(issue: number): boolean` — returns `true` when at
    least one open stream on `issue` with a valid `clientId` and `connectionId`
    is still awaiting its first matching `setAttending` report within the
    bounded grace window.
  - When an older stream's `leave()` runs after a reconnect opened a new stream
    for the same `clientId`, only the older stream record is removed; the newer
    stream's attendance remains intact.
  - Attendance works even when `name` is `null` (unnamed visitors) and never
    changes the `presence` SSE payload (`PresencePerson[]`).
- Extend `/api/issues/:number/events` (`src/web/event-stream.ts`):
  - Accept optional query parameter `client` (validated opaque token,
    `^[A-Za-z0-9_-]{8,64}$`), generate a fresh server-issued `connectionId`
    (`randomUUID()`) for that HTTP connection, pass `{ clientId, connectionId }`
    to `presence.join(...)`, and immediately send a non-replayed
    `event: stream\ndata: {"kind":"stream","connectionId":"..."}\n\n` frame so
    the browser binds every attendance POST to that exact stream registration.
- Add `POST /api/issues/:number/attending` (`src/web/presence-routes.ts` and
  `src/web/request.ts`):
  - Protected by the same Host, Origin, and auth cookie checks as `/typing`.
  - Accepts JSON
    `{ clientId: string, connectionId: string, attending: boolean, seq?: number }`
    (max body 4096 B).
  - Returns `202 { accepted: true }` when recorded, `409` (`not_present`) when
    no matching open `(clientId, connectionId)` stream exists, `404` when
    presence is disabled (`--sample`), `400` on invalid issue or payload, `405`
    on non-POST.
- Browser client (`web/api.js`, `web/controller.js`, `web/app.js`):
  - Each tab generates one `clientId` at startup via `newRequestId()` and keeps
    a monotonic `attendingSeq` counter.
  - `controller.js` appends `client=<clientId>` to `/api/issues/:n/events`,
    captures `connectionId` from each `event: stream` frame (on initial connect
    AND every automatic `EventSource` reconnect), and invokes
    `onStreamOpen(issue, connectionId)`.
  - `app.js` computes
    `isAttending = () => document.visibilityState === "visible" && document.hasFocus()`.
    It sends `POST /api/issues/:n/attending` with
    `{ clientId, connectionId, attending, seq: ++attendingSeq }` on every
    `onStreamOpen(issue, connectionId)` AND whenever `visibilitychange`,
    `focus`, `blur`, or `pagehide` changes the value for an open live issue page
    with an active `connectionId` (using `keepalive: true` on `pagehide`).

### 5. Board-wide event stream and notification scheduler

Create `src/web/wait-feed.ts` with types in `src/web/api-types.ts`:

```ts
export interface WaitingIssue {
  readonly issue: number;
  readonly title: string | null;
  readonly since: string;
  readonly wait: RunWait;
  readonly waits: readonly RunWait[];
}

export type BoardEvent =
  | { readonly kind: "waits"; readonly issues: readonly WaitingIssue[] }
  | {
      readonly kind: "notify";
      readonly issue: number;
      readonly title: string | null;
      readonly wait: RunWait;
    };
```

- **Active-attempt scanning (`readActiveWaits`):**
  - Prefilters candidate `<runsDir>/issue-*` directories by probing `lock` first
    (`probeIssueLock`) so idle issues do not walk historical `result.json` files
    every second, then delegates active candidates to `readIssueObservation`
    (lock held, `lock.startedAt <= latest.startedAt`, reconciled with
    `result.json`, `state !== "ended"`, `waits.length > 0`) without reading
    transcripts.
  - Filters to eligible open issues through a narrow `readEligibleIssues()`
    reader backed by the **same** `BoardState` (`createFileBoardState` in
    `src/web/file-run-data.ts`, constructed once in
    `src/cli/commands/serve/source.ts` and shared by both
    `createFileRunDataSource` and `createWaitFeed`).
  - **Active Review-wait exception for merged/closed issues:** Merging an
    implementation PR with a closing reference closes the issue on GitHub or
    Forgejo while `reviewWait` still holds the Issue lock waiting for the
    maintainer to tell the Console agent to continue. One shared eligibility
    resolver in `src/web/file-run-data.ts` feeds the board snapshot,
    `/api/issues/:n` HTTP detail, **`createIssueFeed.project` (live issue
    projection)**, `documentFile`, and `readActiveWaits`: while an issue has a
    live lock and an active `review` wait, all paths keep it visible, navigable,
    and streamable (synthesizing minimal issue metadata from `progress.title`
    and `repository.url` if absent from the open-issues list) until the `review`
    wait ends and the lock releases. Closed issues without a live `review` wait
    remain excluded. When the `review-wait` ends and the run confirms closure
    (completed outcome after merge), that confirmed closure takes precedence
    over any stale open entry still in the 60-second host board cache so fresh
    admission (board snapshot, HTTP `/api/issues/:n`, `documentFile`, and fresh
    SSE) immediately returns excluded/404 even while the host cache is warm.
    Expiry of the `review-wait` exception ends **admission**, **not** an
    already-retained stream's ability to reproject: while `createIssueFeed`
    retains an already-open stream (`src/web/issue-feed.ts`)—for either a Web
    session OR an already-admitted terminal-run viewer—through merged-issue
    cleanup, `result.json`, the final `history.jsonl` entry, `snapshot.ended()`,
    and until any Web session ends (lifting `withLiveSession`'s transcript
    filtering), it continues to reproject from run files for that retained
    stream so both final file-backed `thread` entries and the terminal `header`
    (`run.outcome: "completed"`, `summary.waits: []`,
    `summary.waitingReason: null`) deliver cleanly. On a terminal run (no Web
    session), if `web/controller.js`'s completion-triggered refetch returns HTTP
    `404` after receiving that final projection, the browser preserves the
    rendered final issue view on screen (instead of replacing it with
    `not-found`) while switching the tab's single SSE slot to `/api/events`;
    fresh navigation to that closed issue still returns `not-found`.
  - For each waiting issue: `since` is the earliest `startedAt` among its open
    `waits`, `wait` is the newest open wait (`waits[waits.length - 1]`), and
    `title` comes from `progress.title` falling back to the eligible board issue
    title.
  - Sorts `issues` by `Date.parse(since)` ascending (oldest first), then `issue`
    ascending.
- **Polling cadence and failure isolation:** `createWaitFeed` serializes polls
  (at most one poll in flight at a time) every `pollMs` (default `1000` ms)
  while at least one subscriber is connected or a notification timer is pending,
  and scans immediately when the first subscriber connects. Any rejection from
  `readActiveWaits` (such as `BoardState.checkRepository()` or an initial host
  cache error) is caught and reported via `warn`, keeping the previous snapshot
  and recovery on the next poll without crashing `patchmill serve`.
- **30-second notification policy (per server lifetime):**
  - When a wait key `${issue}:${wait.id}` is first observed and not yet handled:
    - Record its `firstObservedAt` timestamp (if not already recorded) and
      schedule a timer with a unique token for
      `Math.max(0, notifyDelayMs - (now() - firstObservedAt))` (default
      `notifyDelayMs = 30_000` ms; starting from first observation prevents
      notification bursts on server restart and gives open tabs time to
      reconnect and report attendance).
  - If the wait disappears before the timer fires, cancel the timer and retire
    its token (the key stays unhandled; `firstObservedAt` is cleared on a normal
    poll absence, or preserved for the deadline omission case below).
  - When the timer fires:
    - Perform a **fresh read** via `readActiveWaits()`. If that fresh read
      rejects, report via `warn`, retire the spent timer token, keep the key
      **unhandled**, and mark the wait due for retry so the next successful poll
      re-runs the deadline check under the same open-wait and attendance checks.
    - After the async fresh read resolves, re-check: `!closed`, this timer's
      token is still active (not cancelled while the read was in flight), and
      the key is not already in `handled`. If the exact `(issue, wait.id)` is
      absent in that fresh read (for example because `runFiles.json` returned
      `undefined` on a transient unreadable file), **retire** the spent timer
      token while keeping the key **unhandled** and preserving its
      `firstObservedAt`; if the same `(issue, wait.id)` reappears on a later
      poll, its elapsed time already meets `notifyDelayMs` so it immediately
      runs the deadline check instead of staying stuck on a spent token.
    - Otherwise (wait still open, token valid, not closed, not handled): check
      `presence?.isAttending(issue)`. If `true`, mark the key as handled (and
      retain it for the server lifetime) and suppress notification permanently
      for this wait. If `false` and **no subscribers are currently connected**
      (for example during a tab's close-before-open stream switch), retire the
      spent timer token **without** marking the key handled and keep it due so
      the next subscriber connection re-runs the deadline check (without
      replaying already-handled waits). If `false`, at least one subscriber is
      connected, and `presence?.hasPendingAttendance(issue)` is `true` (a
      matching issue stream with a valid `clientId` just connected and has not
      yet delivered its initial `POST /attending` within the bounded 2-second
      grace window), defer the overdue check until that report arrives or the
      grace window expires (a board stream or an explicit `attending: false`
      never delays delivery). Otherwise, mark the key as handled (retaining it
      for the server process lifetime, never pruning on temporary disappearance
      caused by an unreadable file or transient `unsuitable` label toggle) and
      broadcast `{ kind: "notify", issue, title, wait }` to all subscribers.
  - `close()` marks the feed closed, cancels all polling and notification
    timers, and invalidates all in-flight timer tokens so a deferred fresh read
    finishing after `close()` never emits a notification.
- **SSE routes (`GET /api/events` + multiplexed `/api/issues/:n/events`) and
  production composition:**
  - Add `boardEventsPath` and `serveBoardEvents` for `GET /api/events` in
    `src/web/event-stream.ts`, wired in `src/web/request.ts` under the same
    Host, Origin, and auth cookie checks as `/api/issues/:n/events`.
  - To respect HTTP/1.x's 6-connection per-origin browser limit (preventing
    multiple issue tabs from starving attendance, chat, and dialog-answer
    POSTs), **`web/controller.js` owns one single SSE stream slot per tab**,
    always closing any previous stream before opening its replacement:
    - On a live issue view (`#/issue/:n` with `source === "live"`), the slot
      holds `GET /api/issues/:n/events` with `event: waits` and `event: notify`
      multiplexed onto it (when `waitFeed` is provided, `serveIssueEvents`
      subscribes to `waitFeed` and unsubscribes on stream close).
    - On any authenticated page without a usable live issue stream — including
      the board view (`#/board`), a direct `--sample` issue link (where no issue
      stream is opened), an HTTP 404 (`not-found` from a stale waiting link), an
      issue stream closing on `unavailable`, or a terminal issue-stream error —
      the slot switches to `GET /api/events` so the header indicator and
      notifications never go stale while the tab remains open.
  - Both endpoints send `event: waits\ndata: ...\n\n` immediately on connect,
    then every subsequent `waits` change and `notify` event, plus
    `: keep-alive\n\n` at `keepAliveMs`. Registered in
    `streams: Set<ServerResponse>` for clean shutdown.
  - `src/cli/commands/serve/source.ts` creates `waitFeed` using the **same**
    `BoardState` and `Presence` instances returned to the server, and
    `src/cli/commands/serve/main.ts` forwards `waitFeed` to `startServeServer`
    (which closes `waitFeed` on `close()`).
  - In `--sample` mode, `createServeSource` provides a static sample `waitFeed`
    emitting the waiting sample issues and never emitting `notify`.
  - In control-plane mode (`readsRunFiles === false`), `waitFeed` is omitted;
    `GET /api/events` still succeeds and streams an empty `waits` list.

### 6. Web UI: indicator, popover, notifications, and live board sync

- **Top bar (`web/index.html`, `web/waiting-indicator.js`,
  `web/styles/base.css`):**
  - Place `#waiting-root` in `.topbar` between `#sync-status` and
    `#theme-switch`, visible on both board and issue pages.
  - When `issues.length > 0`: render a brass pill button (`class="wait-chip"`)
    with `<i class="dot dot-wait"></i><span>${count} waiting</span>`,
    `aria-expanded`, `aria-haspopup="true"`, `aria-controls="waiting-menu"`.
  - Clicking opens `#waiting-menu`, an anchored popover listing each waiting
    issue **oldest first**: `#N`, title (single-line truncated), `wait.reason`,
    relative wait time, and a `Terminal` tag when `wait.terminalOnly` is true.
    Clicking an item closes the popover and navigates to `#/issue/${issue}`.
  - Footer row shows notification status: `"Turn on notifications"` button when
    `permission === "default"`, `"Notifications on"` when `"granted"`,
    `"Notifications blocked in browser"` when `"denied"`, or omitted when
    `Notification` is unsupported.
  - When `issues.length === 0`: show a quiet `"Turn on notifications"` button if
    `Notification` is supported and `permission === "default"`; otherwise render
    nothing in `#waiting-root`.
  - Escape key or outside click closes the popover and returns focus to the
    trigger button.
- **Browser notifications (`web/notifications.js`):**
  - `requestPermission()` calls `Notification.requestPermission()` only when
    invoked from the `"Turn on notifications"` button click handler.
  - `notify(event)` checks `Notification` support and
    `Notification.permission === "granted"`, catching any constructor error so
    an unusable desktop notification environment never breaks the page. Desktop
    notifications require browser support and a secure context (HTTPS or
    localhost); on plain HTTP non-loopback hosts, the header indicator and
    waiting cards continue to work normally even when permission is unavailable.
  - Builds:
    - Title: `#${event.issue} · ${event.wait.reason}`
    - Body:
      `[event.title, event.wait.terminalOnly ? "Answer in the terminal console." : null].filter(Boolean).join(" — ")`
    - Tag: `issue-${event.issue}-wait-${event.wait.id}` (requests OS/browser
      coalescing across open tabs)
  - Sets `notification.onclick` to call `window.focus()`, navigate to
    `#/issue/${event.issue}`, and call `notification.close()`.
- **Board live updates without lost refreshes (`web/controller.js`,
  `web/app.js`):**
  - `web/controller.js` owns the tab's single `EventSource` slot (closing the
    old stream first before switching): it uses `/api/issues/:n/events` on live
    issue views and defaults to `/api/events` on any authenticated page without
    a usable live issue stream (`#/board`, direct `--sample` issue links, HTTP
    404 `not-found` from a stale waiting link, `unavailable` frames, or terminal
    issue-stream errors). Both streams emit `event: waits` and `event: notify`
    to `app.js` via controller callbacks.
  - On `event: waits` (from either stream): updates `#waiting-root` immediately.
    Compares the serialized `issues` payload against the previous `waits`
    payload (capturing count, issue IDs, and newest-reason changes). When on the
    board view and the payload changed, requests a board reload via
    `controller.reload()`.
  - `web/controller.js` retains a `pendingReload` flag when `reload()` is called
    while `busy` is `true`, and immediately executes one follow-up `load()` in
    `finally` so an SSE wait update arriving mid-fetch is never dropped until
    the 15-second poll.
- **Public asset allowlist (`src/web/assets.ts`):**
  - Add `"waiting-indicator.js"` and `"notifications.js"` to `publicFiles`.

### Frontend design

Patchmill's existing design system (`web/styles/base.css`,
`web/styles/board.css`) takes precedence over generic styling:

- **Waiting indicator:** Uses `--brass` and `--brass-soft` with a 1px brass
  border (`color-mix(in srgb, var(--brass) 45%, transparent)`) matching
  `.theme-switch` and `.name-chip`.
- **Popover:** Matches `--panel` surface, `--line` border, `--r-m` radius, right
  aligned to the trigger on desktop, and clamped to both left and right edges on
  mobile viewports (`position: fixed; left: 12px; right: 12px; width: auto;` at
  `<= 520px`).
- **Board card:** Reuses `.card.is-waiting` (2px brass left accent) and
  `.mk.mk-wait` with the short plain reason.
- **Accessibility & motion:** Visible `:focus-visible` brass outline on all
  controls, Escape/outside-click dismissal, polite `role="status"` announcements
  on count changes, and `@media (prefers-reduced-motion: reduce)` disables
  popover transitions.

## Risky choices and edge cases

- **Concurrent writes to `progress.json`:** Solved by keeping `runSnapshot` as
  the single writer with a snapshot-capturing serialized save queue.
- **Crashed runs or replacement locks:** Solved by reusing
  `readIssueObservation` and `readIssueRunRecords` so stale progress older than
  the current lock or superseded by `result.json` is never surfaced.
- **Server restart during an open wait:** At-most-once notification is scoped to
  one `patchmill serve` process lifetime, with a fresh 30-second delay from
  first observation after restart so reconnecting tabs can report attendance.
- **Multiple open tabs:** The server sends `notify` once; each tab passes
  `tag: "issue-<N>-wait-<id>"` to request OS/browser coalescing. If a browser
  blocks or throws on `new Notification(...)`, the error is caught cleanly.
- **Reconnect attendance races:** Every `open` event on `/api/issues/:n/events`
  resends current attendance with a monotonic `seq`, and `Presence` tracks each
  stream instance independently so an old stream closing never clears a new
  stream.
- **Overlap with #521:** #521 modifies `ConsoleController.status()` for guidance
  waits. This design leaves `status()` untouched and hooks into `runSnapshot`
  and `HumanChannel.setWaitTracker`.

## Verification

| Acceptance criterion                                                                          | Verification method                                                                                                                                                               |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Six wait kinds written to `progress.json` and cleared (excluding unattended & post-run Retro) | Unit tests in `run-snapshot.test.ts`, `run-progress.test.ts`, `interactive-waits.test.ts`, `interactive-block.test.ts`, `console/controller.test.ts`, `console/extension.test.ts` |
| Card stays in phase column (`implementing` for guidance) with `waiting` and reason            | Unit tests in `src/web/board-projection.test.ts`, `src/web/file-run-observations.test.ts`, `src/web/browser-presentation.test.ts`                                                 |
| Board-wide `/api/events` streams `waits` and `notify`, wired through `serve/main.ts`          | Unit tests in `src/web/wait-feed.test.ts`, HTTP SSE tests in `src/web/server-events.test.ts`, CLI handoff test in `src/cli/commands/serve/`                                       |
| Presence tracks `attending` per stream with `seq`, survives reconnects, clears on close       | Unit tests in `src/web/presence.test.ts`, `src/web/presence-routes.test.ts`, `src/web/browser-client.test.ts`                                                                     |
| 30s delay, fresh read before notify, no notify when ended early or client attending           | Deterministic fake-clock tests in `src/web/wait-feed.test.ts`                                                                                                                     |
| Header `"N waiting"` indicator, oldest-first list, click, mid-fetch board reload              | Browser tests in `src/web/browser-waiting-indicator.test.ts`, `src/web/browser-client.test.ts`                                                                                    |
| Notification permission on click only, tag, terminal note, throwing/unsupported safety        | Browser tests in `src/web/browser-notifications.test.ts`                                                                                                                          |
| Opening issue does not clear card waiting state                                               | Verified in `src/web/wait-feed.test.ts` and `src/web/board-projection.test.ts`                                                                                                    |
| Static asset allowlist, types, lint, full test suite                                          | `npm run check:types`, `npm run lint`, `npm test`, `npm run test:web`                                                                                                             |

## Visual explanation

How a wait flows from an active Interactive Issue run through `runSnapshot`,
`WaitFeed`, and `Presence` to the header indicator and a delayed browser
notification:

```mermaid
sequenceDiagram
    participant Run as Kernel rendezvous / ConsoleController
    participant Snap as runSnapshot (progress.json)
    participant Feed as WaitFeed (serve/main.ts)
    participant Pres as Presence (issue-stream attending)
    participant Tab as Open Web Tab (1 SSE: /api/events or /api/issues/:n/events)

    Run->>Snap: openWait({ id: runId:kind:seq, kind, reason, startedAt, terminalOnly })
    Tab->>Pres: /api/issues/:n/events?client=...
    Pres-->>Tab: event: stream (connectionId)
    Tab->>Pres: POST /attending (clientId, connectionId, seq)
    Feed->>Snap: lock-first poll progress.json (active lock & eligible/review-wait issue)
    Feed->>Tab: event: waits (oldest-first list, multiplexed on issue SSE)
    Note over Tab: Header updates "N waiting"<br/>Board reloads (queued if busy)
    Note over Feed: Start 30s timer from firstObservedAt
    alt Wait ends before 30s
        Run->>Snap: closeWait(id)
        Feed->>Snap: poll sees wait removed -> retire timer token
        Feed->>Tab: event: waits (updated list)
    else 30s elapses
        Feed->>Snap: fresh-read active waits
        alt Read rejects or transiently omits wait
            Note over Feed: Retire spent token, keep unhandled & retry on next poll
        else Still open, not closed, token valid
            Feed->>Pres: isAttending(issue)?
            alt Client visible & focused on issue
                Note over Feed: Mark handled & suppress permanently
            else No client attending & zero subscribers
                Note over Feed: Retire token, keep unhandled & recheck on next subscribe
            else No client attending & pending initial attendance (grace window)
                Note over Feed: Defer until matching connectionId reports or 2s grace expires
            else No client attending & subscriber connected
                Feed->>Tab: event: notify (once per wait per server lifetime)
                Note over Tab: new Notification(..., tag: issue-N-wait-id)
            end
        end
    end
```

## Companion artifacts

- `docs/mockups/2026-12-14-issue-523-waiting-notifications.html`:
  [Full-page mockup](../mockups/2026-12-14-issue-523-waiting-notifications.html)
- `docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design-explainer.html`:
  [Spec explainer](./2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design-explainer.html)

## Planning review

### Pass 1 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `4967e79ad4e79fb09f80d1e60ffd6ddf077b7525936c0e9e149844370f0a3f51` (plan:
  `89e0dc5811904bad18f2e17b74579cada586a8342e79e19e1a4642b336deb590`)
- **Survey:** Progress-snapshot approach fits the architecture; `runSnapshot`,
  `Presence`, and `WaitFeed` have sound depth and test seams.
- **Findings and dispositions:**
  - `B1` (blocker): Move kernel waits to guarded rendezvous and align gate merge
    wording. **Accepted** — revised spec §2 and plan Task 2; confirmation noted
    `continueGate` returns to the outer `runOneIssue` loop so gate wait lifetime
    must live in the calling loop.
  - `B2` (blocker): Guard `question` wait against post-submit, error/abort, and
    continuation turns. **Accepted** — revised spec §2 and plan Task 3;
    confirmation noted Pi's `agent_settled` event should be used instead of
    `agent_end`.
  - `B3` (blocker): Exclude post-run Retro dialog and align `terminalOnly` with
    actual answer path. **Accepted** — resolved and confirmed.
  - `B4` (blocker): Match `subagent_supervisor` `details.replyTo` / `!isError`
    and handle expiry/withdrawal. **Accepted** — reply matching confirmed;
    confirmation noted expiry/withdrawal still depended on a model tool call.
  - `B5` (blocker): Reuse active-attempt lock/result rule and board eligibility
    in `WaitFeed`. **Accepted** — active-attempt reuse confirmed; confirmation
    noted eligible-issue reader composition with `createFileBoardState` needs
    explicit wiring.
  - `B6` (blocker): Wire `waitFeed` through `serve/main.ts` with shared
    `Presence` and drop unused `SessionHub` wakeup. **Accepted** — `Presence`
    handoff confirmed; linked with `B5` on eligible-issue reader.
  - `B7` (blocker): Attempt-qualified wait IDs, fresh-read at 30s deadline, and
    per-server-lifetime scope. **Accepted** — attempt-qualified IDs and
    fresh-read confirmed; confirmation noted pruning handled IDs on temporary
    disappearance breaks per-server at-most-once.
  - `B8` (blocker): Resend attendance on reconnect with `seq` and per-stream
    tracking. **Accepted** — resolved and confirmed.
  - `B9` (blocker): Queue board reload when busy, compare full waits, and map
    live blocked guidance wait to `implementing`. **Accepted** — resolved and
    confirmed.
  - `B10` (blocker): Include shared fixtures/sample types and preserve
    synchronous first `runSnapshot` write. **Accepted** — queue semantics
    confirmed; confirmation noted `boardObservation` belongs in Task 4 and
    `Presence` test doubles in Task 5.
  - `B11` (blocker): Mockup owner/targets, Prettier, and Markdownlint.
    **Accepted** — resolved and confirmed (suggestion `S3` noted for mockup
    `#523` label/tag).
  - `S1`, `S2` (suggestions): Tag coalescing, throwing `Notification` safety,
    fixed short reason strings, diagnostic `history.jsonl` note. **Accepted** —
    resolved and confirmed.
- **Inspection limits:** Static mockup inspection; no browser/server started;
  baseline checks only.
- **Confirmation result:** `blocked` (6 remaining blockers: `B1`, `B2`, `B4`,
  `B5/B6`, `B7`, `B10`).
- **Final body SHA-256:**
  `6afa91483912d2933822cce5940bce3089d0ae5387e17df5fd33aac9381078ea`
- **Outcome:** `blocked`

### Pass 2 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `e991586d1ba57bf06c9fa8011a6818726dddb84fe3d66453a7bd47df72a5ab88` (plan:
  `0f18ad7d404acdae75744473ec97ed1d6fa203d29922db3fe249c3ac3dc538f9`)
- **Survey:** Pass 1 gaps were resolved; Pass 2 surfaced 6 edge cases
  (`B1`–`B6`), of which `B2`, `B6`, `S1`, and `S2` were confirmed resolved and 4
  remain.
- **Findings and dispositions:**
  - `B1` (blocker): Key supervisor channel lookup by worker `asyncId` (not
    attempt `runId`) and guard against stale scan from a replaced worker.
    **Accepted** (pending revision + review).
  - `B2` (blocker): Check `!event.aborted` on `agent_settled`. **Accepted** —
    resolved and confirmed.
  - `B3` (blocker): Explicitly clear remaining waits on `runSnapshot` before
    `flush()` in `runOneIssue`'s `finally`. **Accepted** (pending revision +
    review).
  - `B4` (blocker): Project `column: "review"` from an active `gate` wait even
    while `runOneIssue` is in `deriving` during a suspended gate recheck with a
    warm PR cache. **Accepted** (pending revision + review).
  - `B5` (blocker): Keep a wait unhandled on a rejected deadline fresh-read in
    `WaitFeed` and retry the deadline check on recovery. **Accepted** (pending
    revision + review).
  - `B6` (blocker): Update `Presence` doubles in `server-presence.test.ts` and
    add HTTP/SSE attendance round-trip test. **Accepted** — resolved and
    confirmed.
  - `S1`, `S2` (suggestions): **Accepted** — resolved and confirmed.
- **Inspection limits:** Static mockup inspection; no browser/server started;
  106 targeted baseline tests passed.
- **Confirmation result:** `blocked` (4 remaining blockers: `B1`, `B3`, `B4`,
  `B5`).
- **Final body SHA-256:**
  `96d6c51c7dbc1adfe1e7aa03b009c4a00377677d35ba48309cce2a80a92ce1d9`
- **Outcome:** `blocked`

### Pass 3 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `670de809a8b5b73b83b2fa54071207cadd79e84297ff50914215acbc2a27254c` (plan:
  `ac5a50c367edb5a8a4d1e245a8943da132e49f5a3c246ce31b74454366aa123d`)
- **Survey:** Pass 2 items (`B1`–`B5`) were addressed; Pass 3 surfaced 5 deeper
  edge cases (`P3-B1`–`P3-B5`), of which `P3-B1`, `P3-B2`, `P3-B4`, `P3-S1`, and
  `P3-S2` were confirmed resolved and 2 remain.
- **Findings and dispositions:**
  - `P3-B1`, `P3-B2`, `P3-B4`, `P3-S1`, `P3-S2`: **Accepted** — resolved and
    confirmed.
  - `P3-B3` (blocker): Share the active-`review`-wait eligibility resolver with
    `createIssueFeed.project` in `src/web/file-run-data.ts` (not only
    `snapshot()`), so a fresh issue-stream subscriber on a merged/closed issue
    retains live updates. **Accepted** (pending revision + review).
  - `P3-B5` (blocker): Give `web/controller.js` one stream slot that falls back
    to `/api/events` whenever the issue stream closes on `unavailable` or is not
    opened (such as a direct sample issue link). **Accepted** (pending revision
    - review).
- **Inspection limits:** Static mockup inspection; no browser/server started; 97
  targeted baseline tests passed.
- **Confirmation result:** `blocked` (2 remaining blockers: `P3-B3`, `P3-B5`).
- **Final body SHA-256:**
  `9c80e647d7a2049c22cc99b64af6a06c91aac814026746a40625977b6425e69a`
- **Outcome:** `blocked`

### Pass 4 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `4a464371bba83b58fc15c3c4c316f85e7fbcbed82eb985865a70e747a19b123e` (plan:
  `4f7742862e9cc491473105ad6cacaf63a22578ebe15b70f8a9a826bac22f072f`)
- **Survey:** `P4-B1`, `P4-B2`, `P4-B3`, and `P4-S1`–`P4-S3` confirmed resolved;
  1 remaining blocker (`P4-B4`).
- **Findings and dispositions:**
  - `P4-B1`, `P4-B2`, `P4-B3`, `P4-S1`, `P4-S2`, `P4-S3`: **Accepted** —
    resolved and confirmed.
  - `P4-B4` (blocker): When a merged/closed issue's active `review-wait` ends
    while `createIssueFeed` retains the stream for an active/ended Web session,
    allow a final file-backed projection for that already-retained stream
    (without making the closed issue eligible again for board, HTTP detail, or
    fresh SSE admission), so the terminal header and final file-backed thread
    entries both update cleanly. **Accepted** (pending revision + review or
    maintainer ruling).
- **Inspection limits:** Static mockup/diagram inspection; no browser/server
  started; 38 targeted baseline tests passed.
- **Confirmation result:** `blocked` (1 remaining blocker: `P4-B4`).
- **Final body SHA-256:**
  `73aed637405a0d160f1d9fbc7436e4c77d07e87f20ee70ba7470da76571e10c1`
- **Outcome:** `blocked`

### Pass 5 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `35ed24e523d66150ba984cf4fd3c0e31e730f15598910da7b05e8f5e001dfdd6` (plan:
  `eb949ecce89e608c0efeae77d10fb054d2dfa8c083d2e0b7757203e241a4a888`)
- **Survey:** `P5-B1` (continued reprojection for retained closed-issue streams)
  and `P5-S1` (`projectCard` simulator alignment) confirmed resolved; 1
  micro-race remains (`P5-B2`).
- **Findings and dispositions:**
  - `P5-B1` (blocker): Distinguish `review-wait` admission expiry from continued
    reprojection on an already-retained stream. **Accepted** — resolved and
    confirmed.
  - `P5-B2` (blocker): Bind each `POST /attending` report to a server-issued
    per-stream connection nonce rather than reusing `clientId` across reconnects
    so a delayed `attending: false` from an old stream cannot clear the grace
    window of a replacement stream. **Accepted** (pending revision + review or
    maintainer ruling).
  - `P5-S1` (suggestion): Align explainer `projectCard` simulator with Spec §3.
    **Accepted** — resolved and confirmed.
- **Inspection limits:** Static mockup/diagram inspection; 49 targeted baseline
  tests passed; explainer checked in Chromium via `check-explainer.mjs` (`OK`).
- **Confirmation result:** `blocked` (1 remaining blocker: `P5-B2`).
- **Final body SHA-256:**
  `13a2b95db58d79901bd19f063c8b2c12f04c4529bb29a4663167e5838d527877`
- **Outcome:** `blocked`

### Pass 6 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `a5530dd6284aab56f3dc904f5ff8ab3c11b79313b22bebf70ff4a9e4b642e7be` (plan:
  `bf110af40dfe6e3a8dfe4037f3d5d3ba72da7ada5301c52d058a37e9cdc92ac4`)
- **Survey:** `P5-B2` (per-stream `connectionId` attendance), `P6-B2` (retained
  terminal-run viewer + 404 preservation), `P6-S1`, and `P6-S2` are all
  confirmed resolved; 1 narrow cache-precedence finding remains (`P6-B1`).
- **Findings and dispositions:**
  - `P6-B2`, `P6-S1`, `P6-S2`: **Accepted** — resolved and confirmed.
  - `P6-B1` (blocker): Do not infer host issue closure from
    `outcome.status === "completed"` to override a warm 60-second host board
    cache, since a merged PR can complete while the host issue remains open
    (`merged-cleanup.test.ts`). **Settled by maintainer ruling:** let the normal
    60-second host board cache TTL handle removal of closed issues once
    `review-wait` ends; do not override a warm open cache entry from
    `completed`.
- **Inspection limits:** Static mockup/diagram inspection; 83 targeted baseline
  tests passed; explainer checked in Chromium via `check-explainer.mjs` (`OK`).
- **Confirmation result:** `ready` (settled by maintainer ruling on `P6-B1`).
- **Final body SHA-256:**
  `abfb5c7f7676e889a187b2fb527c33ed5431faa68556155bd6edd054377421dc`
- **Outcome:** `ready`
