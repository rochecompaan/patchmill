# Show the order of upcoming issues in a Queue view

Issue: [#573](https://github.com/rochecompaan/patchmill/issues/573). It depends
on the Selection hook of
[#572](https://github.com/rochecompaan/patchmill/issues/572), which is merged.

## Intent

Columns and Rows group issues by stage. Neither shows which issue starts next.
Today a maintainer must run `patchmill run-once --dry-run` to see that, and it
shows only one issue.

After this change, the web board has a third view, **Queue**. It shows one line
for each issue, in the order in which Patchmill starts them, with the reason.

## Scope

In scope: the Queue view, the server data behind it, and the documentation.

Out of scope: a change of the order from the board, a start from the queue, and
a hook for the control plane.

## Terms

- **Queue view**: the board view that shows the Issue ranking. New in
  `GLOSSARY.md`.
- **Eligible issue**: an issue that automatic selection can start now.
- **Started issue**: an issue that is Live, or in the column Planning, Planning
  review, Implementing, Code review or Blocked. These columns exist today
  (`projectBoardIssue` in `src/web/board-projection.ts`).
- **Waiting issue**: an issue that is not started and not eligible.
- **Place**: the position of an eligible issue in the Issue ranking, from 1.

## What the reader sees

The approved mockup shows the layout: `docs/mockups/web/run-once-workflow.html`,
**Proposed**, then **Queue**. This spec changes these details:

- **Reasons.** The mockup has the reason only in a tooltip. A keyboard or a
  touch screen cannot open a tooltip. Each place number is therefore a button.
- **A note** above the queue explains a missing or failed hook.
- **The list of waiting issues** opens with a button, like "Show more" in Rows,
  so an update does not close it.
- **Started issues** can have a place number (see below).

### Sections

1. **In progress**, for the started issues. It is absent when there are none.
2. One section for each group, in the order of the queue.
3. Without groups, one section with the name **Queue**.

Each group section shows its eligible issues first. A button below them, "N not
ready to start", opens the waiting issues of the group. A section without an
eligible issue shows its waiting issues at once, without the button.

A hook can return the same group in two separate parts of the order. Then the
heading shows again, because the place numbers must stay in order. The waiting
issues are in the first of the two sections.

Issues without a group name have the heading **No milestone** when none of them
has an open milestone. Otherwise the heading is **Other issues**. When no issue
at all has a group name, the heading is **Queue**.

In this repository, the headings are therefore "Bugs and retro", then the
milestones, then "No milestone".

### Lines

A line has the parts of a line in Rows: number, title, labels, markers and the
Issue button. Before them is the place:

- **Eligible issue:** a button with the place number. Its accessible name is
  "Place 3: REASON". It has `aria-expanded`, and it shows or hides the reason
  below the title. A tooltip also has the reason.
- **Next issue:** the reason is always visible, as "Starts next: REASON". A
  started issue says "Resumes next: REASON". The place is plain text.
- **Waiting issue:** a dash, which screen readers skip. The line says what the
  issue waits for.
- **Started issue without a place:** a colored dot, which screen readers skip.

A started issue shows its stop reason, or else its step. The step shows only in
the states in which Rows shows it. When the issue also waits for something, that
text shows too, so a general stop reason such as "The run needs attention."
never hides it. With none of these texts, the line says "in progress". When it
is the next issue, the "Resumes next" text shows below them.

| State of the issue              | Text                                              |
| ------------------------------- | ------------------------------------------------- |
| No status label                 | waits for triage                                  |
| Needs Info                      | waits for an answer                               |
| Done                            | waits for the pull request to merge               |
| One open dependency, or more    | waits for another issue, waits for N other issues |
| The dependencies cannot be read | waits: its dependencies cannot be read            |
| Open planning pull request      | waits for planning pull request #N                |

The first row that applies counts. A Live issue does not wait. A waiting issue
that cannot start for any other cause says "cannot start now". An example is a
Ready issue whose Assignment is completed.

### Milestone progress

A section shows milestone progress when its name is the title of an open
milestone. The progress counts closed, in progress, ready and not ready issues.
It counts every issue of the milestone on the board, also a bug that is in "Bugs
and retro". Other sections show only the number of issues.

### Notes

| Situation               | Note                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No hook and no skill    | No selection hook is set, so the oldest issue starts first.                                                                                                  |
| Only `skills.selection` | The runner ranks issues with `skills.selection`. The board does not start an agent session, so it shows the oldest issue first and cannot say which is next. |
| The hook failed         | The selection hook failed, so the oldest issue is first. The server log has the cause.                                                                       |
| Control-plane mode      | The control plane starts the oldest ready issue first.                                                                                                       |
| The hook still runs     | Patchmill is ranking the issues. The order can change.                                                                                                       |
| Only the groups failed  | The selection hook could not name the groups. The server log has the cause.                                                                                  |

With only `skills.selection` and at most one eligible issue, the note ends after
"the oldest issue first", because the board then knows the next issue.

Hook output on stderr can contain private text. The board never shows it.

Two situations have no mark "next", because nobody knows the next issue yet:

- Only `skills.selection` is set, and two or more issues are eligible.
- The hook still runs, and there is no earlier order.

In all other situations the first issue has the mark.

"Next" means the next issue of automatic selection. An unattended run first
looks for a Conflict resolution: a Done issue whose pull request conflicts with
the base branch. That search needs a Git fetch and a trial merge, so the board
does not do it. The documentation says so.

### Frontend design

Frontend design applies: this is a new view. It uses the existing tokens, fonts,
labels and markers. The one new element is the vertical line that connects the
places through all groups, from the mockup. There is no new motion.

- Above 760 px the group heading is beside its lines and stays in view while the
  reader scrolls. At 760 px and below, it is above them.
- The page does not scroll sideways at 320 px, with three view buttons.
- Place buttons are at least 24 by 24 px, with the normal focus ring.

## The order

### Eligibility

The runner decides eligibility in `selectRunIssue`
(`src/kernel/issue-selection.ts`). The board applies the same rules to its own
data, oldest first by creation time. Issues with the same creation time keep the
order that the runner sees: the order of the host list, or the issue number with
local state tracking.

1. The issue is open, and its status is Ready or In Progress. When an issue has
   more than one status label, the board uses the precedence of
   `LabelWorkflowState`.
2. It has no open dependency.
3. It does not wait for an open planning pull request.
4. No other run holds its lock. The board already reports this as Live.

Dependencies: GitHub lists the number of open blockers, and the runner trusts a
0 there too. When the host does not list it, as with Forgejo, the server reads
the dependencies of each Ready or In Progress issue. It keeps each answer for
one minute. Four reads run at the same time.

Planning pull requests: the runner fetches the Git remote and reads the run
facts. That is too slow for a board, so the board uses the open spec or plan
pull request that it already shows on the issue. The two rules can differ in
rare cases: the planning pull request has a closing reference, a later
implementation branch exists beside it, or the runner cannot read the run facts.
Then the runner starts the issue, and the board shows it as waiting.

The runner also reads the dependencies of its winner once more. The board does
not. It normally reads the host once each minute, and it keeps older data when a
read fails, so it can be behind. The board never shows an issue with the
Unsuitable label. If such an issue also has the Ready label, the runner can
start it, but the queue does not show it. Without a hook, the runner checks the
lock only when it claims the issue.

### Ranking

The ranking uses the kernel functions of #572. No second set of rules exists.

- **Hook, two or more eligible issues:** the server runs the hook with exactly
  the input of the runner, and `settleRanking` makes the final order. In
  Progress issues therefore come before Ready issues.
- **Hook, one eligible issue:** no ranking run. The reason is "only eligible
  issue". The groups run below gives its group.
- **Hook failed:** `settleRanking` gives oldest first, with In Progress issues
  first, as the runner does.
- **No hook:** oldest first. The first reason is "oldest eligible issue". The
  others are "oldest first".
- **Control-plane mode:** oldest first. The eligible issues and their order are
  the result of `selectableIssues`, the query that also gives work to runners.
  The stored issues have no milestone, so there is one section, **Queue**.

An In Progress issue can be eligible, for example after a run stopped early. It
stays in the section In progress, as the issue asks, and it keeps its true
place. When it is first, it has the mark "Resumes next", and the queue below
starts at place 2. The other choice, numbers for Ready issues only, would mark
the wrong issue as next.

### The groups run

The ranking run covers only eligible issues, and it does not happen for one
eligible issue. The groups of the other issues therefore need a second use of
the hook, the **groups run**. Its input is every issue that is not started,
oldest first, each with the status `ready`. A started issue is never in it, also
when it is eligible. The server uses only the groups and their order from the
answer, never the order of the issues.

- It runs when a waiting issue exists, or when the only eligible issue is not
  started. Otherwise the server skips it.
- After a ranking run, an eligible issue keeps the group of that run. Without a
  ranking run, it gets its group from the groups run. Its place and its reason
  do not change.
- A group that has only waiting issues gets its place among the headings from
  the groups run.
- If the two answers put the shared groups in a different order, the ranking run
  decides. The other groups follow.
- If the ranking run fails, there is no groups run and no group. The view has
  one section, **Queue**.
- If only the groups run fails, the order and the groups of the ranking run
  stay. The other issues have no group, and a note says so.

Rejected: the milestone title as the group. A waiting bug would then be under
its milestone, but an eligible bug is in "Bugs and retro".

### The number of closed issues

GitHub and Forgejo include `closed_issues` in the milestone of each listed
issue. `Milestone` gets the optional field `closedIssues`. This needs no more
host requests. GitHub also counts closed pull requests that have the milestone.
Without the field, the progress leaves out the closed part.

`runSelectionHook` leaves the new field out of the hook input. The contract of
the hook does not change, and a closed issue does not cause a new ranking.

### When the hook runs

- Only a request for the Queue view runs it. Columns and Rows never do.
- The ranking run and the groups run have separate stored results. Each one runs
  again only when its own input or the modification time of the script file
  changes. A new label on a waiting issue therefore repeats only the groups run.
  A change from one waiting status to another repeats nothing when the labels
  and the other fields of the input stay the same.
- A change in a file that the script imports counts only after the next change
  of the input, or a restart.
- One hook process runs at a time. Many browsers share one result.
- A request waits at most 2 seconds for the hook. The time to read the host
  comes on top, as for `/api/board`. Then it gets the previous order, with new
  issues at the end, and `pending: true`. Without a previous order it gets
  oldest first. The page asks again after 2 seconds.
- After a failure of a run, the server repeats that run when its input changes,
  or after 5 minutes. It logs a cause again only when the cause changes.
- When the server stops, it stops a running hook.

The board never calls `rankEligibleIssues`, the one function that starts an
agent session.

A board request can now start a script of the repository, with the environment
of the server. The server checks the login of the browser first, as for every
route. The script must be trusted, must not change anything, and must be safe to
repeat. The documentation says so.

## Modules and interfaces

| Module                         | Change                                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `src/web/queue-ranker.ts`      | New. `createQueueRanker(…)` runs the hook and hides the cache, the time limit, the retry and the two runs.                    |
| `src/web/board-queue.ts`       | New. `buildBoardQueue(…)` is a pure function from issues and a ranking to a `BoardQueue`. It owns sections, places and texts. |
| `src/kernel/selection-hook.ts` | `runSelectionHook(…)` becomes public. It returns the raw `RankingOutcome`. `rankWithHook` keeps its signature.                |
| `src/host/milestone.ts`        | Reads `closed_issues`.                                                                                                        |
| `src/web/file-run-data.ts`     | `BoardState` gets `selectable()` and `openBlockers(issue)`. The data source gets `queue()` and `close()`.                     |
| `src/control-plane/store.ts`   | `selectable()` gives the existing query to the board.                                                                         |
| `src/kernel/label-workflow.ts` | `leadingStatus(…)` makes the status precedence public.                                                                        |
| `src/web/server.ts`            | Closes the data source, which stops a running hook.                                                                           |
| `src/web/api.ts`               | New route `GET /api/queue`.                                                                                                   |
| `web/board-queue.js`           | New. Draws the view.                                                                                                          |

`BoardState` is the existing seam with two real adapters: files and the control
plane. They differ in who selects issues and in where dependencies come from, so
both facts belong there. In the control plane, a dependency in another
repository counts as open, as in `selectableIssues`.

```ts
/**
 * The issues that the control plane can assign, in its order. Null when a
 * runner on this checkout selects the issues.
 */
selectable(): readonly number[] | null;
/** The number of open dependencies, or null when they cannot be read. */
openBlockers(issue: Issue): Promise<number | null>;
```

### API

`GET /api/queue` returns a board response with one more field, so the issues and
the order always belong together:

```ts
export interface BoardQueue {
  /** Why the order is what it is, or null when the hook made it. */
  readonly note: string | null;
  /** The hook still runs. Ask again soon. */
  readonly pending: boolean;
  /** The issue that starts next, or null when none can or nobody knows. */
  readonly next: number | null;
  readonly started: readonly QueueLine[];
  readonly sections: readonly QueueSection[];
}
export interface QueueLine {
  readonly issue: number;
  /** Null for an issue that cannot start. */
  readonly place: number | null;
  /** The reason for the place, or null. */
  readonly reason: string | null;
  /** What the issue waits for, or null. A started issue can have it too. */
  readonly waitsFor: string | null;
}
export interface QueueSection {
  /** Stable and unique, also when a group shows twice. */
  readonly id: string;
  readonly name: string;
  readonly ready: readonly QueueLine[];
  readonly waiting: readonly QueueLine[];
  readonly progress: {
    /** Null when the host does not report it. */
    readonly closed: number | null;
    readonly started: number;
    readonly ready: number;
    readonly waiting: number;
  } | null;
}
```

`GET /api/board` does not change. A server without a queue answers 404 on the
new route. `patchmill serve --sample` returns a fixed queue.

### Browser

- `BoardView` gets the value `queue`. The browser stores it in the existing key
  `patchmill-board-view`.
- The page controller asks for `/api/queue` instead of `/api/board` while the
  view is Queue. A change to Queue loads at once and shows "Loading the queue…"
  until the answer is there.
- The existing refresh applies: every 15 seconds, and when the page becomes
  visible. Every update draws the view again. `createBoardPosition` keeps the
  scroll position and the focus, as in Rows. When the focused line is gone, the
  focus goes to the line that is now in its place in the same section, or to the
  heading. Opened reasons and opened waiting lists stay open. When a focused
  place button becomes plain text, or its line moves into a closed list, the
  focus goes to the title of the issue, or to the button of that list.
- Hook text is plain text in the page. It is never HTML.

## Acceptance criteria and verification

| Criterion                | Verification                                                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| AC1 third view           | Preference unit test. Browser check: select Queue, reload, one line for each issue.                                                           |
| AC2 same order           | A test compares the first issue with `selectRunIssue`, and the complete order and reasons with `rankWithHook`. Browser check of button names. |
| AC3 groups               | Unit tests of sections, and a test with the hook of this repository.                                                                          |
| AC4 started issues       | Unit test, and browser check of step and stop reason.                                                                                         |
| AC5 cannot start         | Unit test of each row in the table of texts.                                                                                                  |
| AC6 no hook, failed hook | Unit tests of each note. A test shows that only the hook command runs.                                                                        |
| AC7 live updates         | Browser check: change the order, compare scroll position and focus.                                                                           |
| AC8 rest of the board    | Browser check: the Issue button opens the panel, no sideways scroll from 320 px.                                                              |

## Open assumptions

- **Can the board run the hook with issues that are not eligible?** The
  documentation of #572 says that the hook gets the eligible issues. The groups
  run changes that for the board only, and it sends `ready` for issues that are
  not ready. The choice: yes, and the documentation says so. The reason: only
  the hook knows its groups, and the mockup shows a waiting bug in "Bugs and
  retro". A hook that only sorts and names needs no change.

## Decisions on architecture

This changes architecture: a new route, three new modules and a larger
`BoardState`. The repository has one context and no ADRs. No choice here is hard
to reverse, so there is no new ADR.

## Companion artifacts

- `docs/specs/2026-12-29-issue-573-show-the-order-of-upcoming-issues-in-a-queue-vie-design-page.html`:
  [Design page](2026-12-29-issue-573-show-the-order-of-upcoming-issues-in-a-queue-vie-design-page.html)
- `docs/mockups/web/run-once-workflow.html`:
  [Full-page mockup](../mockups/web/run-once-workflow.html), approved before
  this spec. Choose **Proposed**, then **Queue**.
- `GLOSSARY.md`: [Glossary](../../GLOSSARY.md)

## Planning review

### 2026-12-29, combined review

- Scope: the specification and the plan together. Other document:
  `docs/plans/2026-12-29-issue-573-show-the-order-of-upcoming-issues-in-a-queue-vie-plan.md`.
- Reviewer: agent `reviewer`, configured model `openai-codex/gpt-6.3-astra`,
  thinking level medium. Base revision `070b371`.
- First pass at `f2efa1d`: spec body
  `c06d2cfa905575b530cfb8f4e2dceeb4344552640d9605d74c9fc03c4139e52f`, plan body
  `d644805c8178d34b325bf2501cf90835f6f27a0bf4e61d3d9c3dd2dc2146b0b3`.
- Confirmation at `3264fd7`: spec body
  `9facf54532404192ed0fbf40cadfb2234b361c454e0dec84d94af12629044a4b`, plan body
  `51280cbf90234bbeedbc76173cb5da50b6be709fdb29906580881c771c7002a1`.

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
