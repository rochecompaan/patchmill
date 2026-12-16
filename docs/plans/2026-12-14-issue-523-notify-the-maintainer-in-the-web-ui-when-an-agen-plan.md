# Implementation plan: Notify the maintainer in the web UI when an agent is waiting

Issue: [#523](https://github.com/rochecompaan/patchmill/issues/523)

**Goal:** Record every open wait of an active Interactive Issue run in
`progress.json`, project waiting cards in their phase columns, push wait changes
and delayed browser notifications over `GET /api/events`, track stream-bound
page attendance in `Presence`, and render the top-bar `"N waiting"` indicator
and notification controls on all web pages.

**Architecture:** `runSnapshot` remains the single serialized writer of
`progress.json` and owns open `waits`, with console-side waits flowing through a
`WaitTracker` attached to `HumanChannel`. `Presence` tracks per-stream page
attendance (`isAttending`) with monotonic sequence ordering, and a new
`WaitFeed` module (wired through `serve/source.ts` and `serve/main.ts`) reuses
`readIssueObservation` to scan live waits for eligible issues, sorts them oldest
first, runs the 30-second fresh-read attendance-gated notification timers, and
broadcasts over `GET /api/events` to `web/waiting-indicator.js` and
`web/notifications.js`.

**Execution mode:** Inline execution using the sibling `executing-plans` skill.

## Plan inputs

- Specification:
  `docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  (including its `## Visual explanation`)
- Full-page UI mockup:
  `docs/mockups/2026-12-14-issue-523-waiting-notifications.html`
- Spec explainer:
  `docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design-explainer.html`

## Testing Value Gate

Every automated test in this plan verifies observable behavior through module
interfaces: persistence and parsing of `RunWait`, wait open/close lifecycle in
kernel and console runs (including unattended and post-run exclusions), board
projection rules, per-stream attendance cleanup and reconnect ordering,
30-second fresh-read notification suppression and deduplication with a fake
clock, SSE streaming and `serve/main.ts` composition, mid-fetch board reload
queuing, and browser DOM/Notification behavior (including unsupported/throwing
environments). Formatting, linting, and static allowlist checks use
`npm run lint`, `npm run check:types`, and existing `src/web/assets.test.ts`.

## Visual explanation

Task order and module ownership:

```mermaid
flowchart TD
    T1["Task 1: RunWait model & runSnapshot queue<br/>run-snapshot.ts, run-progress.ts, human-channel.ts, board-fixture.ts"]
    T2["Task 2: Kernel waits at guarded rendezvous<br/>interactive-loop.ts, review-wait.ts, run-once.ts"]
    T3["Task 3: Console waits (question, supervisor, dialog)<br/>controller.ts, extension.ts, web-session-extension.ts, tools.ts"]
    T4["Task 4: Board projection, observations & sample data<br/>api-types.ts, file-run-observations.ts, board-projection.ts, samples/board.ts"]
    T5["Task 5: Per-stream Presence attendance & route<br/>presence.ts, presence-routes.ts, event-stream.ts, request.ts"]
    T6["Task 6: WaitFeed, GET /api/events & serve/main.ts<br/>wait-feed.ts, event-stream.ts, server.ts, serve/source.ts, serve/main.ts"]
    T7["Task 7: Browser indicator, notifications, reconnects & cards<br/>waiting-indicator.js, notifications.js, controller.js, app.js, board.js, assets.ts"]
    T8["Task 8: GLOSSARY.md & full verification"]

    T1 --> T2
    T2 --> T3
    T1 --> T3
    T1 --> T4
    T4 --> T6
    T5 --> T6
    T6 --> T7
    T2 --> T8
    T3 --> T8
    T7 --> T8
```

## Task 1: RunWait model and serialized `runSnapshot` persistence

**Files:**

- Modify: `src/kernel/run-snapshot.ts`
- Modify: `src/kernel/run-progress.ts`
- Modify: `src/kernel/human-channel.ts`
- Modify: `test-support/board-fixture.ts`
- Test: `src/kernel/run-snapshot.test.ts`
- Test: `src/kernel/run-progress.test.ts`

**Steps:**

1. Write failing unit tests in `src/kernel/run-snapshot.test.ts` and
   `src/kernel/run-progress.test.ts` proving:
   - `runSnapshot` exposes `openWait(wait)`, `closeWait(id)`, `clearWaits()`,
     and `flush()`, updates `snapshot.waits`, captures each snapshot per queued
     persistence step so concurrent writes persist in order without clobbering,
     starts the first persistence call synchronously (keeping the existing
     controlled-persistence test passing), resolves `flush()` only after all
     queued writes finish, and clears `waits` when `clearWaits()` or
     `ended(...)` runs.
   - `projectRunProgress` writes `title: snapshot.title ?? null` and
     `waits: snapshot.waits ?? []`.
   - `parseRunProgress` accepts legacy `progress.json` without `title` or
     `waits` (defaulting to `null` and `[]`), accepts valid `waits`, and rejects
     invalid `kind`, empty `id`/`reason`, non-ISO `startedAt`, or non-boolean
     `terminalOnly`.
2. Implement `RunWaitKind`, `RunWait`, `WaitTracker`, snapshot-capturing
   serialized save queue, `openWait`, `closeWait`, `clearWaits`, `flush`, and
   `ended` wait clearing in `src/kernel/run-snapshot.ts`.
3. Add `title` and `waits` to `RunProgress`, `projectRunProgress`, and
   `parseRunProgress` in `src/kernel/run-progress.ts`.
4. Add optional `terminalOnly?: boolean` and
   `setWaitTracker?(tracker: WaitTracker | undefined): void` to `HumanChannel`
   in `src/kernel/human-channel.ts`.
5. Update `boardProgress` (the `RunProgress` constructor) in
   `test-support/board-fixture.ts`. (Leave `boardObservation` for Task 4 when
   `RunObservation` gains `waits`.)
6. Run:
   `npm run check:types && node --test src/kernel/run-snapshot.test.ts src/kernel/run-progress.test.ts`
   Expected: type check and all tests pass.

## Task 2: Kernel wait recording (`gate`, `review`, `guidance`)

**Files:**

- Modify: `src/kernel/interactive-loop.ts`
- Modify: `src/kernel/review-wait.ts`
- Modify: `src/kernel/run-once.ts`
- Test: `src/kernel/interactive-waits.test.ts`
- Test: `src/kernel/interactive-block.test.ts`

**Steps:**

1. Extend `src/kernel/interactive-waits.test.ts` and
   `src/kernel/interactive-block.test.ts` with failing tests proving:
   - `runOneIssue` + `continueGate` opens an attempt-qualified `gate` wait
     (`"Merge the spec PR"` / `"Merge the plan PR"` / `"Merge the planning PR"`,
     `terminalOnly: false`) only when `human` is present, keeps the **same
     persisted wait ID open between unsuccessful rechecks** as the outer loop
     re-derives facts, and closes it only when the gate advances or the run
     exits.
   - `reviewWait` opens an attempt-qualified `review` wait (`"Merge the PR"`,
     `terminalOnly: false`) only after publishing (or restoring an
     already-published PR on restart without republishing) and right before
     `awaitContinue`, retains the same wait ID across an unsuccessful recheck,
     and closes it in `finally`.
   - `workerGuidance` opens an attempt-qualified `guidance` wait
     (`"Needs your guidance"`, `terminalOnly: Boolean(human.terminalOnly)`) only
     when `human` is present and closes it when `awaitGuidance` resolves or
     throws.
   - Unattended runs (`!human`) never record waits.
   - `runOneIssue` attaches an invalidatable `WaitTracker` via
     `human.setWaitTracker(...)` **inside** the lock-protected `try` block, and
     in `finally` (including on a throwing `setWaitTracker` attach, a throwing
     `setWaitTracker(undefined)` detach, or a throwing attempt before
     `snapshot.ended()` with a deferred persistence write) invalidates the
     tracker, guards `human.setWaitTracker(undefined)` in its own `try/catch`,
     calls `await snapshot.clearWaits()`, and awaits `snapshot.flush()`
     **before** releasing the Issue lock — asserting empty persisted `waits` and
     lock release ordering under all three failure paths.
2. Update `src/kernel/interactive-loop.ts`, `src/kernel/review-wait.ts`, and
   `src/kernel/run-once.ts` so `runOneIssue` owns the active gate wait ID and
   lifetime across recheck iterations while `continueGate` opens it at the
   guarded human rendezvous, and `reviewWait` / `workerGuidance` record their
   waits with attempt-qualified monotonic IDs (`${runId}:${kind}:${seq}`).
3. Run:
   `node --test src/kernel/interactive-waits.test.ts src/kernel/interactive-block.test.ts`
   Expected: all tests pass.

## Task 3: Console wait recording (`question`, `supervisor`, `dialog`)

**Files:**

- Create: `src/console/supervisor-requests.ts`
- Modify: `src/console/controller.ts`
- Modify: `src/console/extension.ts`
- Modify: `src/console/web-session-extension.ts`
- Modify: `src/console/tools.ts`
- Test: `src/console/controller.test.ts`
- Test: `src/console/extension.test.ts`

**Steps:**

1. Write failing tests in `src/console/controller.test.ts` and
   `src/console/extension.test.ts` proving:
   - `withDialogWait(reason, fn)` opens an attempt-qualified `dialog` wait with
     `terminalOnly` matching console mode (`true` in terminal, `false` in Web
     session) and closes it in `finally` on resolve, cancel, or throw.
   - In-run dialogs (`choosePullRequestReadiness`,
     `patchmill_submit_planning_result`, `patchmill_ask_spec_explainer`,
     `patchmill_confirm_block_guidance`) open and close a `dialog` wait.
   - Post-run `patchmill_offer_retro` does NOT open a Run wait (no active run or
     tracker).
   - `agent_settled` opens a `question` wait (`"Question"`) only when
     `!event.aborted`, `planning.launch` is still active, the last assistant
     message did not end with `stopReason: "error"` or `"aborted"`, and no other
     wait is open. Accepted `planning.submit` before state advances,
     error/aborted turns, `agent_settled({ aborted: true })` after a normal
     assistant stop, and retries/compactions/queued continuations after
     `agent_end` cause **no `openWait` write**.
   - Supervisor waits: `message_start` for
     `customType: "subagent_supervisor_request"` (`expectsReply !== false`,
     requiring an active tracker and `details.runId === activeWorkerId`) opens a
     `supervisor` wait (`${runId}:supervisor:${requestId}`,
     `"Worker needs a decision"`) as a fast path, ignoring
     `expectsReply === false` and ignoring notices from an old/other worker;
     periodic read-only scanning via `src/console/supervisor-requests.ts` keyed
     by the active `pi-subagents` **worker** `asyncId`
     (`WorkerLauncher.active()?.id`, using `(runId, agent, childIndex)` from
     `resolveSupervisorChannelDir` loaded via `resolvePiSubagentsPackageRoot()`)
     discovers requests appended without `message_start` AND closes expired or
     withdrawn requests **with no tool call** while the worker remains live
     (tested against a temp supervisor directory through the real read-only
     adapter using distinct worker vs attempt IDs); a per-worker
     `repliedSupervisorIds` set + `scanEpoch` guarantees neither a late scan
     from a replaced worker nor a deferred same-worker scan completing after a
     successful `subagent_supervisor` `tool_result` (`!isError`,
     `details.replyTo`) can reopen a closed request, while `isError: true` does
     not close it.
   - `shutdown()` and `setWaitTracker(undefined)` close all console-opened waits
     and stop the reconciliation timer.
2. Create `src/console/supervisor-requests.ts` (read-only adapter resolving the
   pinned `pi-subagents` package root via `resolvePiSubagentsPackageRoot()` from
   `src/pi/pi-subagents-package.ts` to inspect pending supervisor request files
   for an active worker), and implement `terminalOnly`, `setWaitTracker`,
   `withDialogWait`, `onAgentStart`, `onAgentSettled`, `onSupervisorRequest`,
   `onSupervisorToolResult`, periodic worker supervisor reconciliation (via an
   injected `listPendingSupervisorRequests` seam), and shutdown wait cleanup in
   `src/console/controller.ts`.
3. Wire Pi lifecycle hooks (`before_agent_start`, `agent_start`, `agent_end` to
   capture last-turn stopReason, `agent_settled`, `message_start`,
   `tool_result`) and `terminalOnlyConsole` option (`true` by default, `false`
   from `createWebSessionExtension`) in `src/console/extension.ts` and
   `src/console/web-session-extension.ts`.
4. Wrap in-run tool dialogs in `src/console/tools.ts` with
   `current.withDialogWait(...)` (leaving `patchmill_offer_retro` unwrapped).
5. Run:
   `node --test src/console/controller.test.ts src/console/extension.test.ts`
   Expected: all tests pass.

## Task 4: Board projection, observations, and sample data for waiting cards

**Files:**

- Modify: `src/web/api-types.ts`
- Modify: `src/web/file-run-observations.ts`
- Modify: `src/web/board-projection.ts`
- Modify: `src/web/samples/board.ts`
- Modify: `src/web/sample-data.ts`
- Modify: `test-support/board-fixture.ts`
- Test: `src/web/file-run-observations.test.ts`
- Test: `src/web/board-projection.test.ts`
- Test: `src/web/sample-data.test.ts`

**Steps:**

1. Write failing tests proving:
   - `readIssueObservation` returns `waits` from `progress.json` only when
     `live === true`, the lock is not newer than `latest.startedAt`, and
     `state !== "ended"`; returns `[]` for stale progress under a replacement
     lock, a newer `result.json`, or damaged optional files.
   - `projectBoardIssue` sets `status: "waiting"`, `waitingReason` to the newest
     wait's reason, and keeps the issue in its phase column — specifically
     testing:
     - a live `state: "blocked"` guidance wait with `phase: "implementation"`
       projecting to `column: "implementing"`, `phase: "implement"`,
       `status: "waiting"`, `waitingReason: "Needs your guidance"`;
     - warm-cache `gate-wait` (empty cached `pullRequests`, `inProgress` role)
       AND a suspended gate recheck (`state: "deriving"` with an open `gate`
       wait and empty cached `pullRequests`) both projecting to
       `column: "review"`, `phase: "spec-review"` / `"plan-review"`,
       `status: "waiting"`;
     - warm-cache `review-wait` (empty cached `pullRequests`, `inProgress` role)
       projecting to `column: "code"`, `phase: "code-review"`,
       `status: "waiting"`.
   - Non-live `needsInfo`, `incomplete`, or unattended `blocked` runs still map
     to `column: "blocked"`, `status: "blocked"`.
2. Add `RunWait` / `WaitingIssue` / `BoardEvent` types and `waitingReason` +
   `waits` on `IssueSummary` in `src/web/api-types.ts`.
3. Update `src/web/file-run-observations.ts`, `src/web/board-projection.ts`,
   `src/web/samples/board.ts`, `src/web/sample-data.ts`, and `boardObservation`
   in `test-support/board-fixture.ts`.
4. Run:
   `npm run check:types && node --test src/web/file-run-observations.test.ts src/web/board-projection.test.ts src/web/sample-data.test.ts`
   Expected: type check and all tests pass.

## Task 5: Per-stream Presence attendance and route

**Files:**

- Modify: `src/web/presence.ts`
- Modify: `src/web/presence-routes.ts`
- Modify: `src/web/event-stream.ts`
- Modify: `src/web/request.ts`
- Modify: `src/web/server-presence.test.ts`
- Modify: `src/cli/commands/serve/main-modes.test.ts`
- Modify: `src/cli/commands/serve/main.test.ts`
- Test: `src/web/presence.test.ts`
- Test: `src/web/presence-routes.test.ts`

**Steps:**

1. Write failing tests in `src/web/presence.test.ts` and
   `src/web/presence-routes.test.ts` proving:
   - `join(issue, null, send, { clientId, connectionId })` marks
     `hasPendingAttendance(issue)` as `true` for the bounded grace window
     (`ATTENDANCE_GRACE_MS`) until a
     `setAttending(issue, clientId, connectionId, ...)` report matching that
     exact `connectionId` arrives, the grace timer expires, or `leave()` runs;
     `setAttending(issue, clientId, connectionId, true, 1)` clears pending
     attendance and makes `isAttending(issue)` return `true` even without a
     display name, and `leave()` clears it to `false`.
   - Out-of-order updates (`seq` smaller than last applied for that stream) are
     ignored so newer attendance always wins; a delayed `attending: false`
     carrying an old stream's `connectionId` returns `false` (`409`) once the
     old stream has left—and if the old and replacement streams temporarily
     overlap, the exact `(clientId, connectionId)` match isolates it to the old
     record and NEVER clears the replacement stream's grace window.
   - When a reconnect joins a second stream with the same `clientId` and a fresh
     server-issued `connectionId`, calling the old stream's `leave()` does NOT
     clear the replacement stream's attendance.
   - Multiple clients on one issue: `isAttending` stays `true` while any one
     client is attending.
   - `POST /api/issues/:n/attending` validates `clientId`, `connectionId`,
     `attending`, and optional `seq`, returns `202` when present, `409` when no
     matching `(clientId, connectionId)` stream exists, `404` when presence is
     disabled, `400` on invalid input, `405` on non-POST.
2. Extend `Presence` in `src/web/presence.ts` with per-stream attendance keyed
   by `(clientId, connectionId)`, bounded initial-attendance grace, and
   monotonic `seq` tracking.
3. Parse optional `client` query param in `src/web/event-stream.ts`, generate a
   fresh server-issued `connectionId` per HTTP stream, pass
   `{ clientId, connectionId }` to `presence.join`, and emit an initial
   `event: stream` frame carrying `connectionId`.
4. Add `attendingRoute` and `serveAttendingRoute` in
   `src/web/presence-routes.ts`, wire it in `src/web/request.ts`, and update the
   typed `Presence` test doubles in `src/web/server-presence.test.ts` (including
   forwarding `join` options in the spy and adding an HTTP/SSE integration test
   proving `GET /api/issues/:n/events?client=...` emits `connectionId` and
   `POST /api/issues/:n/attending` shares that exact registration),
   `src/cli/commands/serve/main-modes.test.ts`, and
   `src/cli/commands/serve/main.test.ts`.
5. Run:
   `npm run check:types && node --test src/web/presence.test.ts src/web/presence-routes.test.ts src/web/server-presence.test.ts`
   Expected: type check and all tests pass.

## Task 6: Board-wide `WaitFeed`, `GET /api/events`, and `serve/main.ts` wiring

**Files:**

- Create: `src/web/wait-feed.ts`
- Create: `src/web/wait-feed.test.ts`
- Modify: `src/web/file-run-data.ts` (export `createFileBoardState` and add
  shared eligibility resolver used by `snapshot`, `createIssueFeed.project`,
  `documentFile`, and `readActiveWaits`)
- Modify: `src/web/issue-feed.ts` (keep reprojecting from run files for an
  already-retained closed-issue stream after its `review-wait` admission
  exception expires, including when the Web session ends to lift live-session
  transcript filtering)
- Modify: `src/web/event-stream.ts` (add `boardEventsPath` and
  `serveBoardEvents`)
- Modify: `src/web/request.ts`
- Modify: `src/web/server.ts`
- Modify: `src/cli/commands/serve/source.ts`
- Modify: `src/cli/commands/serve/main.ts`
- Test: `src/web/server-events.test.ts`
- Test: `src/cli/commands/serve/main.test.ts`

**Steps:**

1. Write failing fake-clock tests in `src/web/wait-feed.test.ts` proving:
   - Waiting issues are emitted oldest-first (`since` ascending, then `issue`
     ascending) on subscribe and whenever the wait set or newest reason changes.
   - Active-attempt reader prefilters candidate `issue-*` directories by probing
     `lock` first, rejects stale progress under a replacement lock, newer
     `result.json`, and closed/unsuitable issues — EXCEPT keeping a closed issue
     with a live lock and active `review` wait visible (tested
     merge-then-continue) until the wait ends.
   - A new wait schedules a 30-second timer from first observation; if the wait
     ends before 30 seconds (including closing right before the deadline, caught
     by fresh-read), no `notify` event is emitted.
   - Replacement between polls (different wait ID) schedules its own timer and
     cancels the removed wait's timer.
   - After 30 seconds while still open and `!presence.isAttending(issue)`,
     `notify` is emitted once for that `(issue, wait.id)`.
   - After 30 seconds while `presence.isAttending(issue)` is `true`, `notify` is
     suppressed permanently for that wait even if the user later blurs.
   - Retaining handled IDs for the server lifetime: if the same
     `(issue, wait.id)` disappears (e.g. unreadable progress file or temporary
     `unsuitable` label) and reappears after notification OR after attendance
     suppression, it does not notify again.
   - Async failure isolation, deadline retry, omission recovery, zero-subscriber
     handoff, and in-flight cancellation: if `readActiveWaits` rejects on a
     poll, `WaitFeed` reports via `warn` without unhandled rejection and
     recovers on the next poll; if a **deadline** fresh read rejects OR succeeds
     while transiently omitting the wait (e.g. unreadable `progress.json`
     returning `undefined`), the spent token is retired, the wait stays
     unhandled with its `firstObservedAt` preserved, and it emits exactly one
     `notify` when it survives on the next poll; if zero subscribers are
     connected at the deadline (e.g. during a tab's close-before-open stream
     switch), the unattended wait stays due (unhandled) and rechecks when the
     next subscriber connects while the wait survives (without replaying
     already-handled waits); if the reconnecting stream is a matching issue
     stream with a valid `clientId` and `connectionId` whose initial
     `POST /attending` has not yet arrived
     (`presence.hasPendingAttendance(issue)`), `WaitFeed` defers the overdue
     check within the bounded 2-second grace window (tested with a delayed
     old-stream `attending: false` arriving before the overdue check and the
     replacement stream's `attending: true` arriving after it—proving the old
     stream's report cannot clear the replacement's grace window—plus
     background/grace-expiry delivery, while a board stream or explicit
     `attending: false` for the current `connectionId` delivers immediately); if
     a wait is cancelled or `close()` runs while a deferred deadline fresh read
     is in flight, no notification is emitted when that read resolves.
   - Multiplexed issue stream: `serveIssueEvents` also streams `event: waits`
     and `event: notify` on `/api/issues/:n/events` when `waitFeed` is present,
     so an issue tab needs only one SSE connection.
   - Opening the issue does not remove it from `waits`.
   - `close()` cancels all pending timers and invalidates in-flight deadline
     tokens.
2. In `src/web/file-run-data.ts`, export `createFileBoardState` and replace the
   open-only lookups in `snapshot()`, `createIssueFeed.project`, and
   `documentFile` with one shared eligibility resolver that preserves the narrow
   live-`review`-wait exception for merged/closed issues AND lets confirmed
   closure (completed run after merge, no active `review` wait) override a stale
   open entry in the warm 60-second host board cache; in
   `src/web/issue-feed.ts`, keep reprojecting from run files for an
   already-retained closed-issue stream (both Web-session and terminal-run
   viewers) after its `review-wait` admission exception expires (through
   cleanup, `result.json`, final `history.jsonl`, `snapshot.ended()`, and when
   any Web session ends to lift live-session transcript filtering, without
   making the closed issue eligible again for the board, HTTP detail, or fresh
   SSE admission); and implement `readActiveWaits` and `createWaitFeed` in
   `src/web/wait-feed.ts`.
3. Add `boardEventsPath` and `serveBoardEvents` for `GET /api/events` in
   `src/web/event-stream.ts` and multiplex `waits` + `notify` onto
   `serveIssueEvents` (`GET /api/issues/:n/events`), wire `waitFeed` in
   `src/web/request.ts`, accept optional `waitFeed` in `src/web/server.ts`
   (closing it in `close()`), share the single `BoardState` and `Presence`
   instances between `createFileRunDataSource` and `createWaitFeed` in
   `src/cli/commands/serve/source.ts` (including static sample waits in
   `--sample` mode), and forward `waitFeed` in `src/cli/commands/serve/main.ts`
   (omitted in control-plane mode, where `/api/events` streams an empty `waits`
   list).
4. Add integration tests in `src/web/server-events.test.ts` and
   `src/web/file-live-feed.test.ts` covering: `GET /api/events`; multiplexed
   `waits` + `notify` on `GET /api/issues/:n/events`; the four-path closed-issue
   active `review-wait` exception (board snapshot, HTTP detail, `WaitFeed`, and
   a fresh SSE subscriber receiving an issue **`reset`** after host-cache
   refresh with no prior issue-feed state; an existing Web-session stream ticked
   once after clearing the `review` wait **before** writing `result.json` and
   the final `history.jsonl` entry—asserting board exclusion and HTTP/fresh-SSE
   404 both with the host cache **deliberately still warm** and after cache
   refresh—then writing `result.json` + final history entry and releasing the
   Issue lock, ticking once while the Web session is still live to assert the
   completed `header` (`run.outcome: "completed"`, `summary.waits: []`,
   `summary.waitingReason: null`), and then ending the Web session to assert the
   formerly filtered file-backed `thread` entry; plus an already-admitted
   **terminal-run** viewer (no Web session) receiving the final `thread` and
   terminal `header` on the retained stream while fresh navigation returns 404);
   and 3 open multiplexed issue streams + attendance and answer POSTs sharing
   one `node:http.Agent({ maxSockets: 6 })`; plus verify the `waitFeed`
   - local-state composition handoff in `src/cli/commands/serve/main.test.ts`.
5. Run:
   `node --test src/web/wait-feed.test.ts src/web/server-events.test.ts src/web/file-live-feed.test.ts src/cli/commands/serve/main.test.ts`
   Expected: all tests pass.

## Task 7: Browser waiting indicator, notifications, reconnects, and waiting cards

**Files:**

- Create: `web/waiting-indicator.js`
- Create: `web/notifications.js`
- Create: `src/web/browser-waiting-indicator.test.ts`
- Create: `src/web/browser-notifications.test.ts`
- Modify: `web/index.html`
- Modify: `web/board.js`
- Modify: `web/state.js`
- Modify: `web/api.js`
- Modify: `web/controller.js`
- Modify: `web/app.js`
- Modify: `web/styles/base.css`
- Modify: `web/styles/board.css`
- Modify: `src/web/assets.ts`
- Test: `src/web/browser-presentation.test.ts`
- Test: `src/web/browser-client.test.ts`
- Test: `src/web/assets.test.ts`

**Steps:**

1. Write failing browser-module tests proving:
   - `web/waiting-indicator.js` renders `"N waiting"` when waits exist, orders
     the popover list oldest first, shows a `Terminal` tag for `terminalOnly`
     waits, closes on Escape/selection, and exposes `"Turn on notifications"`
     only when `Notification.permission === "default"`.
   - `web/notifications.js` never requests permission on initialization,
     requests permission only on `requestPermission()`, creates `Notification`
     with tag `issue-<N>-wait-<id>`, includes
     `"Answer in the terminal console."` for `terminalOnly` waits, focuses +
     navigates to `#/issue/<N>` on click, and degrades safely when
     `Notification` is unsupported or throws.
   - `web/board.js` and `web/state.js` give waiting cards `is-waiting` (even
     when `issue.live` is true) and show `issue.waitingReason` in `.mk-wait`.
   - `web/controller.js` owns the tab's single `EventSource` slot (closing the
     old stream before opening a replacement): uses `/api/issues/:n/events` on
     live issue views and defaults to `/api/events` on any authenticated page
     without a usable live issue stream — `#/board`, direct `--sample` issue
     links, HTTP 404 (`not-found` from a stale waiting link), `unavailable`
     frames, and terminal issue-stream errors (testing that `waits` and `notify`
     still arrive after `unavailable`, after a stale 404 link, and on a direct
     sample issue link, with no overlapping streams); preserves an already
     rendered final issue view if a terminal-run completion refetch returns HTTP
     `404` while switching the tab's stream slot to `/api/events` (distinct from
     fresh navigation to that closed issue, which shows `not-found`); queues a
     follow-up board reload when `reload()` arrives while a board fetch is busy;
     and parses `connectionId` from each `event: stream` frame to fire
     `onStreamOpen(issue, connectionId)` on both initial open and reconnect so
     attendance is bound to that exact stream registration.
2. Implement `web/waiting-indicator.js` and `web/notifications.js`, and add both
   to `publicFiles` in `src/web/assets.ts`.
3. Update `web/index.html` (`#waiting-root` in `.topbar`), `web/styles/base.css`
   (matching the mockup's `.wait-chip`, `.wait-menu`, mobile clamping, and
   `prefers-reduced-motion`), `web/board.js`, and `web/state.js`.
4. Update `web/api.js`
   (`attending(issue, clientId, connectionId, attending, seq, keepalive)`),
   `web/controller.js` (own the single `EventSource` slot switching between
   `/api/issues/:n/events` and `/api/events` with `onWaits`/`onNotify`
   callbacks, append `client`, read `connectionId` from `event: stream` for
   `onStreamOpen(issue, connectionId)`, retain `pendingReload` when busy), and
   `web/app.js` (consume `onWaits`/`onNotify` from `controller.js`, compare full
   serialized `waits` to catch newest-reason changes at the same count, resend
   attendance bound to the current `connectionId` on every `onStreamOpen` and
   focus/visibility change, wire indicator and notifications).
5. Run:
   `node --test src/web/browser-waiting-indicator.test.ts src/web/browser-notifications.test.ts src/web/browser-presentation.test.ts src/web/browser-client.test.ts src/web/assets.test.ts`
   Expected: all tests pass.

## Task 8: Glossary update and full verification

**Files:**

- Modify: `GLOSSARY.md`

**Steps:**

1. Add **Run wait**, **Attendance**, and **Board event stream** to
   `GLOSSARY.md`, and note Attendance under **Presence**.
2. Run the full verification suite in the worktree:
   - `npm run check:types`
   - `npm run lint`
   - `npm test`
   - `npm run test:web` Expected: all checks and tests pass with zero warnings
     or errors.

## Planning review

### Pass 1 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `89e0dc5811904bad18f2e17b74579cada586a8342e79e19e1a4642b336deb590` (spec:
  `4967e79ad4e79fb09f80d1e60ffd6ddf077b7525936c0e9e149844370f0a3f51`)
- **Survey:** Module ownership, interfaces, and test seams fit the codebase; six
  targeted interface/composition gaps remain after the first confirmation pass.
- **Findings and dispositions:**
  - `B1` (blocker): Move gate wait lifetime/ID to the calling `runOneIssue` loop
    so rechecks keep the same wait open. **Accepted** (pending revision + new
    review).
  - `B2` (blocker): Trigger `question` wait on Pi `agent_settled` rather than
    `agent_end` so queued continuations never open a spurious wait. **Accepted**
    (pending revision + new review).
  - `B3`, `B8`, `B9`, `B11`, `S1`, `S2`: **Accepted** — resolved and confirmed.
  - `B4` (blocker): Reconcile supervisor request expiry/withdrawal independently
    of model tool calls. **Accepted** (pending revision + new review).
  - `B5/B6` (blocker): Expose a narrow eligible-issue reader from the shared
    board state (`createFileBoardState`) for `WaitFeed` in `serve/source.ts`.
    **Accepted** (pending revision + new review).
  - `B7` (blocker): Retain handled wait IDs for the server lifetime instead of
    pruning on temporary disappearance. **Accepted** (pending revision + new
    review).
  - `B10` (blocker): Keep `boardProgress` in Task 1, move `boardObservation` to
    Task 4, and update `Presence` test doubles in Task 5. **Accepted** (pending
    revision + new review).
- **Inspection limits:** Static mockup inspection; no browser/server started;
  baseline checks only.
- **Confirmation result:** `blocked` (6 remaining blockers: `B1`, `B2`, `B4`,
  `B5/B6`, `B7`, `B10`).
- **Final body SHA-256:**
  `d9146ca8a97bd9727cc02dba5715fddc1d4d7c6a924ec3ce8e0c941cfcea410f` (spec:
  `6afa91483912d2933822cce5940bce3089d0ae5387e17df5fd33aac9381078ea`)
- **Outcome:** `blocked`

### Pass 2 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `0f18ad7d404acdae75744473ec97ed1d6fa203d29922db3fe249c3ac3dc538f9` (spec:
  `e991586d1ba57bf06c9fa8011a6818726dddb84fe3d66453a7bd47df72a5ab88`)
- **Survey:** `B2`, `B6`, `S1`, and `S2` confirmed resolved; 4 targeted
  edge-case blockers remain (`B1`, `B3`, `B4`, `B5`).
- **Findings and dispositions:**
  - `B1` (blocker): Key supervisor channel lookup by worker `asyncId` (not
    attempt `runId`) and guard against stale scan from a replaced worker.
    **Accepted** (pending revision + review).
  - `B2`, `B6`, `S1`, `S2`: **Accepted** — resolved and confirmed.
  - `B3` (blocker): Explicitly clear remaining waits on `runSnapshot` before
    `flush()` in `runOneIssue`'s `finally`. **Accepted** (pending revision +
    review).
  - `B4` (blocker): Project `column: "review"` from an active `gate` wait even
    while `runOneIssue` is in `deriving` during a suspended gate recheck.
    **Accepted** (pending revision + review).
  - `B5` (blocker): Keep a wait unhandled on a rejected deadline fresh-read and
    retry the deadline check on recovery. **Accepted** (pending revision +
    review).
- **Inspection limits:** Static mockup inspection; no browser/server started;
  106 targeted baseline tests passed.
- **Confirmation result:** `blocked` (4 remaining blockers: `B1`, `B3`, `B4`,
  `B5`).
- **Final body SHA-256:**
  `082f8fc428ceeef33893a74d9ac74c46c5c4b387673db9e196792d59adcf437b` (spec:
  `96d6c51c7dbc1adfe1e7aa03b009c4a00377677d35ba48309cce2a80a92ce1d9`)
- **Outcome:** `blocked`

### Pass 3 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `ac5a50c367edb5a8a4d1e245a8943da132e49f5a3c246ce31b74454366aa123d` (spec:
  `670de809a8b5b73b83b2fa54071207cadd79e84297ff50914215acbc2a27254c`)
- **Survey:** `P3-B1`, `P3-B2`, `P3-B4`, `P3-S1`, and `P3-S2` confirmed
  resolved; 2 live issue-page gaps remain (`P3-B3`, `P3-B5`).
- **Findings and dispositions:**
  - `P3-B1`, `P3-B2`, `P3-B4`, `P3-S1`, `P3-S2`: **Accepted** — resolved and
    confirmed.
  - `P3-B3` (blocker): Share the active-`review`-wait eligibility resolver with
    `createIssueFeed.project` in `src/web/file-run-data.ts` and test fresh
    subscription after host-cache refresh. **Accepted** (pending revision +
    review).
  - `P3-B5` (blocker): Give `web/controller.js` one stream slot that switches to
    `/api/events` on `unavailable` or sample issue links, and test both paths.
    **Accepted** (pending revision + review).
- **Inspection limits:** Static mockup inspection; no browser/server started; 97
  targeted baseline tests passed.
- **Confirmation result:** `blocked` (2 remaining blockers: `P3-B3`, `P3-B5`).
- **Final body SHA-256:**
  `2658cba9dc35bf50bd2e37a7fa5606a33922776ff74a45d26301ec493a5092ad` (spec:
  `9c80e647d7a2049c22cc99b64af6a06c91aac814026746a40625977b6425e69a`)
- **Outcome:** `blocked`

### Pass 4 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `4f7742862e9cc491473105ad6cacaf63a22578ebe15b70f8a9a826bac22f072f` (spec:
  `4a464371bba83b58fc15c3c4c316f85e7fbcbed82eb985865a70e747a19b123e`)
- **Survey:** `P4-B1`, `P4-B2`, `P4-B3`, and `P4-S1`–`P4-S3` confirmed resolved;
  1 remaining blocker (`P4-B4`).
- **Findings and dispositions:**
  - `P4-B1`, `P4-B2`, `P4-B3`, `P4-S1`, `P4-S2`, `P4-S3`: **Accepted** —
    resolved and confirmed.
  - `P4-B4` (blocker): Allow a final file-backed projection for an
    already-retained closed-issue stream when its `review-wait` ends so final
    thread entries and terminal header update cleanly (without re-exposing the
    closed issue on board/HTTP/fresh SSE), and include
    `src/web/file-live-feed.test.ts` in Task 6's test command. **Accepted**
    (pending revision + review or maintainer ruling).
- **Inspection limits:** Static mockup/diagram inspection; no browser/server
  started; 38 targeted baseline tests passed.
- **Confirmation result:** `blocked` (1 remaining blocker: `P4-B4`).
- **Final body SHA-256:**
  `ea5924c291bdd581cc1b058ed9e2dd4e114b75d12f2bffcded22225f64994523` (spec:
  `73aed637405a0d160f1d9fbc7436e4c77d07e87f20ee70ba7470da76571e10c1`)
- **Outcome:** `blocked`

### Pass 5 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `eb949ecce89e608c0efeae77d10fb054d2dfa8c083d2e0b7757203e241a4a888` (spec:
  `35ed24e523d66150ba984cf4fd3c0e31e730f15598910da7b05e8f5e001dfdd6`)
- **Survey:** `P5-B1` and `P5-S1` confirmed resolved; 1 remaining blocker
  (`P5-B2`).
- **Findings and dispositions:**
  - `P5-B1`, `P5-S1`: **Accepted** — resolved and confirmed.
  - `P5-B2` (blocker): Bind each `POST /attending` report to a server-issued
    per-stream connection nonce so a delayed `attending: false` from an old
    stream cannot clear a replacement stream's grace window. **Accepted**
    (pending revision + review or maintainer ruling).
- **Inspection limits:** Static mockup/diagram inspection; 49 targeted baseline
  tests passed; explainer checked in Chromium via `check-explainer.mjs` (`OK`).
- **Confirmation result:** `blocked` (1 remaining blocker: `P5-B2`).
- **Final body SHA-256:**
  `a686d58de146bbeaf487310d9533d098c2887e88adbab7c6fb11912f8fe755d8` (spec:
  `13a2b95db58d79901bd19f063c8b2c12f04c4529bb29a4663167e5838d527877`)
- **Outcome:** `blocked`

### Pass 6 (combined spec and plan)

- **Scope:** Combined
  (`docs/specs/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-design.md`
  and
  `docs/plans/2026-12-14-issue-523-notify-the-maintainer-in-the-web-ui-when-an-agen-plan.md`)
- **Reviewer:** `reviewer` (default configured model/thinking)
- **Base revision:** `e6ba10b0286b2cacf4bc0fac4aa8044fcc5f484a`
- **Initial body SHA-256:**
  `bf110af40dfe6e3a8dfe4037f3d5d3ba72da7ada5301c52d058a37e9cdc92ac4` (spec:
  `a5530dd6284aab56f3dc904f5ff8ab3c11b79313b22bebf70ff4a9e4b642e7be`)
- **Survey:** `P5-B2`, `P6-B2`, `P6-S1`, and `P6-S2` confirmed resolved; 1
  narrow cache-precedence finding remains (`P6-B1`).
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
  `d26449e2944af264ab1dc2b6d714335c57f701ce05058dc673323e8df993a98b` (spec:
  `abfb5c7f7676e889a187b2fb527c33ed5431faa68556155bd6edd054377421dc`)
- **Outcome:** `ready`
