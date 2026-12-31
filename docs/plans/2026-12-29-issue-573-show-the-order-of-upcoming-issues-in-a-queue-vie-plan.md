# Queue view Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A third board view shows the issues in the order in which Patchmill
starts them, with the reasons.

**Architecture:** `src/web/queue-ranker.ts` runs the Selection hook and keeps
its last result. `src/web/board-queue.ts` is pure: it turns issues and a ranking
into a `BoardQueue`. `GET /api/queue` returns the board and the queue together,
and `web/board-queue.js` draws them.

**Tech Stack:** TypeScript on Node.js 24, `node:test`, plain browser modules
with JSDoc types, Chromium for the browser checks.

**Spec:**
`docs/specs/2026-12-29-issue-573-show-the-order-of-upcoming-issues-in-a-queue-vie-design.md`

**Design page:**
`docs/specs/2026-12-29-issue-573-show-the-order-of-upcoming-issues-in-a-queue-vie-design-page.html`

**Mockup:** `docs/mockups/web/run-once-workflow.html`, **Proposed**, **Queue**.
Its source is `docs/mockups/web/src/queue.js` and `board.css` beside it.

## Global Constraints

- No new dependency. Node.js `>=24`.
- Copy the texts, headings and notes from the spec word for word.
- `GET /api/board`, Columns and Rows do not change, and they never run the hook.
- The web server never calls `rankEligibleIssues` or `supervisePi`.
- A hook cause goes only to the server log, never to the browser.
- Limits: 2 seconds for the hook in a request, 5 minutes until a retry after a
  failure, 4 dependency reads at the same time, a repeat after 2 seconds while
  `pending`.
- Hook text enters the page only as text nodes and attributes, through `el`.
- Write documents with the `simple-english` skill.

## Review Focus

- The hook hangs: every request waits for it at most 2 seconds, and one process
  runs (Task 3).
- An issue closes or starts while the hook runs: the answer has no line for an
  issue that is not on the board, and no issue twice (Tasks 2 and 3).
- Two browsers ask at the same time: one hook run (Task 3).
- The reader changes to Queue while a board request runs: the late board answer
  does not replace the queue (Task 5).
- A group or reason with `<b>` or a very long word: plain text, and no sideways
  scroll (Task 6).

---

### Task 1: Kernel and host pieces

**Files:**

- Modify: `src/host/types.ts`, `src/host/milestone.ts`,
  `src/kernel/selection-hook.ts`, `src/kernel/label-workflow.ts`
- Test: `src/host/github-gh.test.ts`, `src/host/forgejo-tea.test.ts`,
  `src/kernel/selection-hook.test.ts`

**Interfaces — produces:**

- `Milestone.closedIssues?: number`
- `runSelectionHook(input: SelectionHookInput): Promise<RankingOutcome>`, the
  present private `runHook`, now exported with its input type
- `hookIssue(issue: TrackedIssue, milestone: Milestone | null)`: one issue of
  the hook input, with exactly `number`, `title`, `status`, `labels`,
  `createdAt` and `milestone: { title, state, dueOn } | null`
- `leadingStatus(statuses: readonly WorkflowStatus[]): WorkflowStatus | "untriaged"`
  in `label-workflow.ts`; `LabelWorkflowState.tracked` uses it

- [ ] **Step 1: Write the failing tests.** In both host tests, the raw milestone
      has `closed_issues: 5`, and the listed issue has `closedIssues: 5`. A raw
      value of `-1` or `"5"` leaves the field out. In the hook test, an eligible
      issue has `closedIssues: 5`, and the `milestone` that the script receives
      is exactly `{ title, state, dueOn }`.
- [ ] **Step 2:** Run
      `node --test src/host/github-gh.test.ts src/host/forgejo-tea.test.ts src/kernel/selection-hook.test.ts`.
      Expected: the new tests fail.
- [ ] **Step 3: Implement.** `listedMilestone` accepts a safe integer of 0 or
      more. `runSelectionHook` builds its input with `hookIssue`.
- [ ] **Step 4:** Run the same command, and
      `node --test src/kernel/label-workflow.test.ts`. Expected: pass.
- [ ] **Step 5: Commit**
      `feat(kernel): share the selection hook with the board`.

### Task 2: Build the queue from a ranking

**Files:**

- Create: `src/web/board-queue.ts`
- Modify: `src/web/api-types.ts`
- Test: `src/web/board-queue.test.ts`

**Interfaces:**

- Consumes: `leadingStatus` from Task 1, `RankedIssue` from
  `src/kernel/issue-order.ts`.
- Produces: `BoardQueue`, `QueueLine` and `QueueSection` in `api-types.ts`, as
  in the spec, and
  `QueueResponse = BoardResponse & { readonly queue: BoardQueue }`.
- Produces in `board-queue.ts`:

```ts
export type QueueIssue = {
  issue: TrackedIssue;
  summary: IssueSummary;
  /** Null when the dependencies cannot be read. */
  openBlockers: number | null;
};
/** Eligible by the runner's rules, oldest first. Equal times keep their order. */
export function eligibleIssues(issues: readonly QueueIssue[]): TrackedIssue[];
export function isStarted(summary: IssueSummary): boolean;
export type QueueRanking = {
  /** Every eligible issue once, in final order. */
  ranked: readonly RankedIssue[];
  /** Groups of the groups run, for issues that the ranking run did not cover. */
  groups: ReadonlyMap<number, string>;
  /** The groups of the groups run, in order, without repeats. */
  groupOrder: readonly string[];
  note: string | null;
  pending: boolean;
  nextKnown: boolean;
};
export function buildBoardQueue(
  issues: readonly QueueIssue[],
  ranking: QueueRanking,
): BoardQueue;
```

`buildBoardQueue` ignores a ranked issue that is not in `issues`.

- [ ] **Step 1: Write the failing tests**, with issues from `boardIssue` and
      summaries from a small local helper:
  - `eligibleIssues` keeps Ready and In Progress issues, by creation time. Two
    issues with the same time keep the input order. It leaves out: Live, one
    open blocker, `openBlockers: null`, an open planning pull request, Needs
    Info, Done and untriaged.
  - Every row of the spec's table of waiting texts, "waits for another issue"
    for 1 and "waits for 3 other issues" for 3, and "cannot start now".
  - Combined cases: a started Needs Info issue with the stop reason "The run
    needs attention." has `waitsFor` "waits for an answer". A paused issue with
    an open planning pull request, and a started issue with an open dependency,
    have their `waitsFor` too. A started issue that waits for nothing has null.
  - An eligible In Progress issue that is first: it is in `started` with place
    1, `next` is its number, and the first line of the sections has place 2.
  - Groups A, B, A in the ranked order give the sections A, B, A. A waiting
    issue of A is in the first section.
  - A group with only waiting issues takes its place from `groupOrder`: order
    `[A, W, B]` and ranked groups A, B give A, W, B.
  - A different `groupOrder` `[B, A]` does not change the ranked sections A, B.
  - Headings for issues without a group: "Queue" when no issue has a group, "No
    milestone" when none has an open milestone, otherwise "Other issues".
  - Progress of milestone M with `closedIssues: 5`: a bug of M in "Bugs and
    retro" counts in M. Without `closedIssues`, `closed` is null. A section
    whose name is no open milestone has `progress: null`.
  - A single eligible issue with the reason "only eligible issue" gets its
    section from `groups`. With no eligible issue, the waiting issues have the
    sections of `groupOrder`.
  - A group that shows twice gives two different section `id` values, and the
    same input gives the same values.
  - `nextKnown: false` gives `next: null`, and the places stay.
  - A ranked issue that is not in `issues` gets no line.
- [ ] **Step 2:** Run `node --test src/web/board-queue.test.ts`. Expected:
      fails, the module does not exist.
- [ ] **Step 3: Implement** the types and functions. The order of the sections:
      start with the runs of equal groups in `ranked` without the started
      issues. Then insert each other group of `groupOrder` after the nearest
      earlier group of `groupOrder` that already has a section, or at the start.
      When the two runs disagree on the order of the shared groups, add it after
      the ranked groups. Waiting issues without a group go in the last section
      without a group, which is added at the end when it is missing.
- [ ] **Step 4:** Run the test again. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): build the issue queue from a ranking`.

### Task 3: Rank for the board

**Files:**

- Create: `src/web/queue-ranker.ts`
- Test: `src/web/queue-ranker.test.ts`

**Interfaces:**

- Consumes: `runSelectionHook`, `hookIssue`, `settleRanking`, `ONLY_REASON`,
  `OLDEST_REASON`, `QueueRanking`.
- Produces:

```ts
export function createQueueRanker(input: {
  repoRoot: string;
  config: Pick<PatchmillConfig, "selectionHook" | "skills">;
  runner: CommandRunner;
  warn: (message: string) => void;
  now: () => number;
  /** Default 2000. */
  waitMs?: number;
}): {
  rank(input: {
    /** Oldest first. Started issues can be in it. */
    eligible: readonly TrackedIssue[];
    /** Oldest first: every issue that is not started, eligible or not. */
    notStarted: readonly TrackedIssue[];
    /** True when the control plane selects the issues. */
    controlPlane: boolean;
  }): Promise<QueueRanking>;
  /** Stops a running hook. Later calls start none. */
  close(): void;
};
```

- [ ] **Step 1: Write the failing tests.** Use real scripts in a temporary
      directory and `runCommand`, as in `src/kernel/selection-hook.test.ts`. A
      script counts its runs in a file.
  - No hook: reasons "oldest eligible issue" and "oldest first", the note of the
    spec, and no command.
  - Only `skills.selection` and two eligible issues: its note, `nextKnown`
    false, and the injected runner gets no call. One eligible issue: reason
    "only eligible issue", `nextKnown` true, and the short note of the spec.
  - `controlPlane: true` with a hook: the control-plane note and no command.
  - An eligible In Progress issue that is started, an eligible Ready issue, a
    started Ready issue that is not eligible, and a waiting issue: two runs. The
    first input has the two eligible issues with their true status. The second
    has the Ready one and the waiting one, both with the status `ready`.
  - One eligible issue that is not started: one run, for the groups. Its reason
    stays "only eligible issue", and `groups` has its group. No eligible issue
    and one waiting issue: one run. Two eligible issues and no waiting issue:
    one run, for the ranking.
  - The same input again, a changed `closedIssues`, or a waiting issue that
    changes from Needs Info to untriaged with the same labels: no new run. A
    changed label of a waiting issue: only the groups run. A changed label of an
    eligible issue, or a new modification time of the script: both.
  - Two calls at the same time: one process for each run, and never two
    together.
  - A hook that exits with 1 and prints `secret` on stderr: oldest first, the
    note does not contain `secret`, and one warning does. The same input after 4
    minutes: no run. After 5 minutes: a run, and no second warning for the same
    cause.
  - Only the groups run fails: the order and the groups of the eligible issues
    stay, `groups` is empty, `note` is the text for failed groups, and there is
    one warning. After 5 minutes, only the groups run repeats.
  - The ranking run fails: there is no groups run.
  - An issue leaves `eligible` while the hook runs: it is not in the answer.
  - `waitMs: 50` and a slow script: the first answer is oldest first with
    `pending` true and `nextKnown` false. A later call has the hook order.
  - The same with an earlier order and one new issue: the earlier order, then
    the new issue with the reason "not ranked yet", and `nextKnown` true.
  - `close()` ends a script that sleeps, and `rank` then starts no script.
- [ ] **Step 2:** Run `node --test src/web/queue-ranker.test.ts`. Expected:
      fails, the module does not exist.
- [ ] **Step 3: Implement.** Keep one stored result for each of the two runs.
      The key of each is the JSON of its own input, made with `hookIssue`, and
      the `mtimeMs` of the script. One queue runs the processes one after the
      other. Give `runSelectionHook` a `host` whose `listOpenIssues` returns the
      given issues, so that a missing milestone causes no host request. Use
      `settleRanking` for the ranking run only. When the input changes during a
      run, let the run finish, and rank the newest input next.
- [ ] **Step 4:** Run the test again. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): rank the queue with the selection hook`.

### Task 4: Serve the queue

**Files:**

- Modify: `src/web/run-data.ts`, `src/web/file-run-data.ts`,
  `src/web/control-plane-board.ts`, `src/control-plane/store.ts`,
  `src/web/api.ts`, `src/web/server.ts`, `src/web/sample-data.ts`
- Create: `src/web/issue-blockers.ts`
- Test: `src/web/file-queue.test.ts`, `src/web/control-plane-board.test.ts`,
  `src/web/issue-blockers.test.ts`, `src/web/server-api.test.ts`

**Interfaces:**

- Consumes: Tasks 2 and 3.
- Produces on `RunDataSource`:
  `queue?(): Promise<{ snapshot: RunDataSnapshot; queue: BoardQueue }>` and
  `close?(): void`
- Produces on `BoardState`: `selectable(): readonly number[] | null` and
  `openBlockers(issue: Issue): Promise<number | null>`
- Produces on `ControlPlaneStore`: `selectable(): number[]`, from
  `selectableIssues`
- Produces in `issue-blockers.ts`:
  `createIssueBlockers({ host, now, warn }): (issue: Issue) => Promise<number | null>`.
  It returns `openBlockerCount` when the listing has it. Otherwise it reads
  `listIssueDependencies`, at most 4 at the same time, and keeps each answer,
  also a failure, for 60 seconds.

The `host` of `createFileBoardState` and `createFileRunDataSource` also needs
`listIssueDependencies`. Update the test fixtures that the type check names.

- [ ] **Step 1: Write the failing tests.**
  - `issue-blockers.test.ts`: a listed count causes no read. Six issues without
    a count have at most 4 reads open. A second call within 60 seconds causes no
    read. A failed read gives null and one warning.
  - `file-queue.test.ts`, parity: give the same issues, labels and hook script
    to `selectRunIssue` with `rankingInputs`, and to `source.queue()`. The first
    issue and its reason are equal. Do this for a hook, a failed hook and no
    hook. Include an issue with an open blocker, one with an open planning pull
    request, and an In Progress issue. Add a case with equal creation times, a
    host list that is not in number order, and a hook that keeps its input
    order.
  - `file-queue.test.ts`, complete order: with four eligible issues and a hook
    that leaves one out, all places and reasons are equal to the result of
    `rankWithHook`.
  - `file-queue.test.ts`, this repository: with `scripts/roadmap-selection.mjs`,
    a bug, an M1 issue, an M2 issue and an issue without a milestone give the
    headings "Bugs and retro", the two milestone titles and "No milestone". A
    waiting bug is under "Bugs and retro".
  - `file-queue.test.ts`: `snapshot()` starts no hook. A request to `/api/queue`
    without a login answers 401 and starts no hook.
  - `control-plane-board.test.ts`: the places follow `store.selectable()`, with
    the control-plane note. A dependency in another repository gives "waits for
    another issue".
  - `server-api.test.ts`: `/api/queue` has the fields of `/api/board` and
    `queue`. A source without `queue` answers 404. The sample source answers
    200, and each sample issue is on exactly one line.
- [ ] **Step 2:** Run
      `node --test src/web/file-queue.test.ts src/web/issue-blockers.test.ts src/web/control-plane-board.test.ts src/web/server-api.test.ts`.
      Expected: the new tests fail.
- [ ] **Step 3: Implement.** Split the board read out of `snapshot`, so that
      `queue()` gets the host issues, the roles and the summaries of one read.
      Keep the order of the host list for `eligibleIssues`, because the board
      sorts by number today. With local state tracking, use the number. Pass
      `notStarted` from `isStarted`. Read blockers only for Ready and In
      Progress issues. In control-plane mode, `selectable()` replaces
      `eligibleIssues`. The `revision` of the queue answer covers the queue.
      `startServeServer` calls `source.close?.()` when it closes. Keep
      `file-run-data.ts` small: put the queue assembly in
      `src/web/board-queue.ts` or `queue-ranker.ts`, not there. The sample queue
      uses `buildBoardQueue` with a fixed order.
- [ ] **Step 4:** Run the same command, then `npm run check:types`. Expected:
      pass.
- [ ] **Step 5: Commit** `feat(web): serve the issue queue`.

### Task 5: Load the queue in the browser

**Files:**

- Modify: `web/api.js`, `web/controller.js`, `web/preferences.js`,
  `web/view-switch.js`, `web/index.html`, `web/app.js`
- Test: `src/web/browser-state.test.ts`, `src/web/browser-preferences.test.ts`

**Interfaces:**

- Produces: `BoardView = 'columns'|'rows'|'queue'`,
  `ApiClient.queue(signal): Promise<QueueResponse>`, the controller option
  `view?: () => BoardView`, the controller method `viewChanged(): void`, and the
  symbol `icon-queue` with the path from `docs/mockups/web/src/build.mjs`

- [ ] **Step 1: Write the failing tests.**
  - `readBoardView` returns `queue` for a stored `queue`, and `columns` for an
    unknown value.
  - With `view: () => "queue"`, the controller calls `api.queue` and not
    `api.board`.
  - `viewChanged()` during a board request aborts it and loads the queue. The
    late board answer changes nothing.
  - `viewChanged()` from Queue to Rows publishes no loading state, so the board
    stays on the page.
  - An answer with `pending: true` sets the next load after 2000 ms, otherwise
    15000 ms.
- [ ] **Step 2:** Run the two test files. Expected: the new tests fail.
- [ ] **Step 3: Implement.** On a change to Queue, `app.js` saves the view,
      renders, and calls `controller.viewChanged()`.
- [ ] **Step 4:** Run the tests again. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): load the queue for the third view`.

### Task 6: Draw the Queue view

**Files:**

- Create: `web/board-queue.js`, `web/styles/queue.css`
- Modify: `web/board.js`, `web/board-rows.js`, `web/board-parts.js`,
  `web/board-position.js`, `web/app.js`, `web/index.html`,
  `web/styles/base.css`, `src/web/assets.ts`
- Test: `scripts/check-web-queue.mjs`, added to `test:web` in `package.json`,
  and `scripts/check-web-board.mjs`

**Interfaces:**

- Consumes: `QueueResponse`, `issueButton`, `renderLabel`, `runMarkers`,
  `stateClass`, `presentationFor`.
- Produces: `renderQueue(doc, data, { reasons, waiting })`, with the issue
  numbers and the section `id` values that the reader opened. `BoardOptions`
  gets the same two sets. The actions are `toggle-place` and `toggle-waiting`.
- Produces: `issueLine(doc, issue, { lead, notes })` in `board-parts.js`, which
  Rows and Queue share.

- [ ] **Step 1: Write the failing browser check.** Copy the structure of
      `scripts/check-web-board.mjs`: a source with a `queue()` that the test can
      replace. Check:
  - Select Queue, then reload: the view is still Queue, and each issue has one
    line.
  - The first line has "Starts next: " and its reason. The place button of line
    3 has the name "Place 3: …". Enter opens its reason, and `aria-expanded` is
    `true`. It stays open after an update.
  - A started issue shows its step, and a blocked one shows its stop reason,
    both above the first group. A started first issue shows "Resumes next: ".
  - The headings have the order of the sections. "N not ready to start" opens
    the waiting lines.
  - Each note shows its text. A server answer that takes one second shows
    "Loading the queue…" meanwhile.
  - Scroll down and focus the title of an issue, then change the order: the
    scroll position and the focused issue are the same. Remove the focused
    issue: the focus is on the line in its place. Focus a place button, then
    make that issue the next one: the focus is on its title. Move the focused
    issue into a closed waiting list: the focus is on the button of the list.
  - A stopped Needs Info issue shows its stop reason and "waits for an answer".
  - The Issue button opens the panel, and closing it gives the focus back.
  - At 320, 390, 760 and 1280 px, `scrollWidth` is not more than `clientWidth`,
    also with a long word as the group, the reason and the title. A group
    `<b>x</b>` shows as that text.
- [ ] **Step 2:** In `scripts/check-web-board.mjs`, the two checks of
      `aria-pressed` expect `"false,true"`. Change both to `"false,true,false"`.
      Run `node scripts/check-web-queue.mjs`. Expected: fails, there is no queue
      on the page.
- [ ] **Step 3: Implement**, from `docs/mockups/web/src/queue.js` and the queue
      part of `docs/mockups/web/src/board.css`. Use class `place` buttons of at
      least 24 by 24 px. In `board-position.js`, add `data-place` and
      `data-waiting` to `KEEP_FOCUS` before `data-action`, and let `standIn`
      find a queue section as it finds a stage. Add `board-queue.js` and
      `styles/queue.css` to the public files in `assets.ts`.
- [ ] **Step 4:** Run `npm run test:web`. Expected: all checks pass, Rows
      included.
- [ ] **Step 5:** Look at the view with
      `node bin/patchmill.ts serve --sample --port 4299` at 390 and 1280 px,
      dark and light, and compare it with the mockup.
- [ ] **Step 6: Commit** `feat(web): show the issue queue on the board`.

### Task 7: Documentation, mockup and full verification

**Files:**

- Modify: `site/src/content/docs/getting-started/configuration.md` (Selection
  hook), `site/src/content/docs/using-patchmill/run.md`, `README.md` (web
  board), `docs/mockups/web/run-once-workflow.md`,
  `docs/mockups/web/src/build.mjs`, `docs/mockups/web/src/data.mjs`,
  `docs/mockups/web/src/server.js`, `docs/mockups/web/src/board.css`,
  `docs/mockups/web/run-once-workflow.html`
- Delete: `docs/mockups/web/src/board.js`, `docs/mockups/web/src/queue.js`

- [ ] **Step 1: Selection hook documentation.** Say that the web board also runs
      the script. The ranking run gets the eligible issues, as in a run. The
      groups run gets all issues that are not started, each with the status
      `ready`, and the board uses only its groups. The script must be trusted,
      must change nothing, and must be safe to repeat.
- [ ] **Step 2: Board documentation.** Describe Queue, its places, its notes and
      the limits that the spec names: data that can be behind the host, the rare
      planning pull request cases, and a Conflict resolution, which an
      unattended run does before the first issue of the queue.
- [ ] **Step 3: Mockup.** The client now has the third view, so the `swap` calls
      for `MOCK_VIEWS` and `icon-queue` in `build.mjs` fail or add it twice.
      Remove what the client has. Delete `board.js` and `queue.js` of the
      mockup, the `board.js` entry in the wrapper list of `build.mjs`, and the
      queue rules in the `board.css` of the mockup, so that both modes use the
      real renderer. Add `queue` to the style list in `build.mjs`. In
      `data.mjs`, make the queue with `buildBoardQueue` from the present
      ranking, and give it to the page. In `server.js`, answer `/api/queue` with
      the board and that queue. Move Queue to "Now in the client" in the
      Markdown file, and run `node docs/mockups/web/src/build.mjs`. Open the
      page in **Current** and **Proposed**: both show Queue, and a place button
      opens its reason.
- [ ] **Step 4: Real data.** Run `node bin/patchmill.ts serve --port 4299` in
      this checkout and `node bin/patchmill.ts run-once --dry-run`. Expected:
      the dry run names the issue that the board marks as next, with the same
      reason. If the dry run names a Conflict resolution or one of the rare
      planning cases of the spec, that is correct. Say so in the result.
- [ ] **Step 5:** Run `npm run lint`, `npm test`, `npm run test:web`,
      `npm run build` and `npm run site:build`. Expected: all pass. Report a
      failure with its output.
- [ ] **Step 6: Commit** `docs(web): describe the queue view`.

## Planning notes

- No test covers documentation or CSS text. The browser checks cover what a
  reader can see.
- No npm dependency changes, so no Nix build is necessary. `skills/` does not
  change, so no skill sync is necessary.

## Planning review

### 2026-12-29, combined review

- Scope: the specification and the plan together. Other document:
  `docs/specs/2026-12-29-issue-573-show-the-order-of-upcoming-issues-in-a-queue-vie-design.md`.
- Reviewer: agent `reviewer`, configured model `openai-codex/gpt-6.3-astra`,
  thinking level medium. Base revision `070b371`.
- First pass at `f2efa1d`: spec body
  `c06d2cfa905575b530cfb8f4e2dceeb4344552640d9605d74c9fc03c4139e52f`, plan body
  `d644805c8178d34b325bf2501cf90835f6f27a0bf4e61d3d9c3dd2dc2146b0b3`.
- Confirmation at `3264fd7`: spec body
  `9facf54532404192ed0fbf40cadfb2234b361c454e0dec84d94af12629044a4b`, plan body
  `51280cbf90234bbeedbc76173cb5da50b6be709fdb29906580881c771c7002a1`.
- Design page object hash: first pass
  `33480f4fb05545c0693cb91e1a8e39604ff64724`, confirmation
  `027653a10cbbc2fd43a601e31dfc8d52eecdc877`, final
  `02b858479d10f6f00fb97bfb189e0aa47ad5cdf8`.
- The specification was in scope, not only an input.

Survey: the reviewer read the selection, ranking, hook, board, control-plane,
browser and mockup code. It found the split between the ranker, the pure queue
builder and the view sound, and `BoardState` a real seam with two adapters.

Findings, all **accepted**:

- B1, started issues in the groups run: the ranker gets `notStarted`.
- B2, no group for one eligible issue: the groups run supplies it.
- B3, one cache key for two runs: each run has its own stored result.
- B4, existing browser checks expect two buttons: Task 6 changes them.
- B5, a stop reason hides the wait: the line shows both.
- B6, too strong a claim about the dry run: Conflict resolution, unreadable run
  facts and equal creation times are in the documents.
- B7, wrong or missing entries on the Design page: corrected.
- B8, incomplete mockup migration: Task 7 names each file.
- S1 to S5: complete order test, focus cases, limits of the time and data
  claims, trust in the script, and the glossary. HEAD stays as for each GET
  route.
- S6 and S7, from the confirmation: the cache example and the short note for one
  eligible issue.

Confirmation: B1 to B6 and B8 are resolved, and the corrections caused no new
blocker. B7 was not resolved: one sentence of the Design page said that each
place is a button, but the next issue has a plain place and a visible reason.
The planner corrected this sentence, S6 and S7 after the confirmation. No
reviewer read these last corrections.

Limits: the reviewer read documents and code. It did not run the planned code, a
browser or a live host.

- Final bodies: spec
  `aef4d52a236eb965e9c7e5c9c8aa93bc5e4bb2dc6b9b465f3300c5cd9edcc243`, plan
  `713f8dbc521bb159cf20eddc8cb94468bd53d8260a7b95690db9579bbf4dea41`.
- Outcome: `blocked`, because a blocker remained after the one permitted
  confirmation. A maintainer ruling on B7 can make it `ready`.
