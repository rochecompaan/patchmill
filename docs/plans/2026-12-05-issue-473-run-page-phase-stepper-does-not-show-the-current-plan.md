# Stopped-run rail and reason implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The live issue page of a stopped, incomplete or paused Issue run marks
its reached phase in the workflow rail, and shows the stop reason in the header.

**Architecture:** One mapping in `src/web/file-run-records.ts` gives the step
label and the rail phase. `readIssueDetail` uses that phase when the board gives
none and the run is stopped, incomplete or paused, and adds `run.reason`. A pure
`railSteps` function in `web/state.js` decides the segment states, and
`web/issue.js` renders them and the reason block.

**Tech Stack:** TypeScript on Node (`node --test`), browser ES modules with
JSDoc types, plain CSS.

**Spec:**
[`docs/specs/2026-12-05-issue-473-run-page-phase-stepper-does-not-show-the-current-design.md`](../specs/2026-12-05-issue-473-run-page-phase-stepper-does-not-show-the-current-design.md)

**Inputs:**

- The spec above, with its `## Visual explanation` section.
- Mockup
  [`docs/mockups/2026-12-05-issue-473-stopped-run-rail.html`](../mockups/2026-12-05-issue-473-stopped-run-rail.html).

## Global Constraints

- Live and completed runs keep their current rail. The board, its columns and
  `summary.blockedReason` do not change.
- The `implement` rail label is `Implementation`. A stopped segment shows only
  its phase name in red, with no visible `Stopped` tag, and a visually hidden
  `, stopped` for screen readers.
- The step labels stay `Implementation`, `Spec`, `Plan`, `Planning` or `null`.
- Red stopped style only for run outcome `stopped` or `incomplete`, or for
  `summary.status === "blocked"`. Never on a pull-request review segment
  (`pr: true`) unless `summary.status === "blocked"`.
- Incomplete reason: `outcome.summary`, then `progress.summary`, then
  `Run ended before recording a result.` (the thread error precedence).
- Past-review rule: when the latest record's `progress.facts.pullRequest` is a
  planning pull request (`parsePlanningBranch`) of the record phase's stage, its
  recorded state is not `closed`, and `summary.pullRequests` has no `open` pull
  request with its number, a record phase `spec` or `plan` becomes `spec-review`
  or `plan-review`. No host request.
- Reason label text: `Why it stopped`. Toggle labels: `Show more`, `Show less`.
- Reason is long when it has more than three lines or more than 240 characters.
  Only long text is clamped and gets the toggle. Short text always shows in
  full.
- No new colors, fonts or motion. Use `--stop`, `--stop-text`, `--dim` and the
  existing `.visually-hidden` class.
- No kernel or run-record format change.

## Review Focus

- A stopped run with an open plan pull request: the rail shows `Plan review` as
  `current`, not `stopped`. Task 2 and Task 3 tests pin it.
- A planning session at stage `implementation` with a recorded spec path: the
  rail shows `plan`, the label `Planning`. Task 1 test pins it.
- A stopped record with no progress facts (older runs, such as #350): the phase
  comes from the session phase only. `implementation` gives `implement`;
  `planning` gives `null`. Task 1 test pins it.
- A paused run: reached segment `current`, no reason. Task 2 and Task 3 tests
  pin it.
- A gate wait whose planning pull request merged before the next attempt (the
  record still says `open`, the host no longer lists it): the rail shows
  `Spec review` or `Plan review` as `current`, not red `Spec`. Task 2 test pins
  it through the recorded `facts.pullRequest`, not through `read`.
- A short reason that wraps on a 390 px screen: shown in full, no toggle. Task 4
  Step 5 (`check-web-session.mjs`) and the Step 6 manual check pin it.
- A reason with HTML-like text: it renders as text (`textContent`), never as
  markup. Task 4 uses `el()`, which sets text only; review checks it.

---

### Task 1: One mapping for the step label and the rail phase

**Files:**

- Modify: `src/web/file-run-records.ts` (`runRecordMetadata`)
- Modify: `test-support/issue-thread-fixture.ts` (`attempt` options)
- Test: `src/web/file-issue-detail.test.ts`

**Interfaces:**

- Internal (not exported):
  `runPosition(input: { phase: Phase | null; stage: WorkflowStage | null; specPath: string | null }): { step: string | null; phaseId: PhaseId | null }`
  in `src/web/file-run-records.ts`.
- Produces: `runRecordMetadata(records)` returns a new field
  `phaseId: PhaseId | null` next to `step`.
- Produces: fixture `attempt` accepts
  `progress?: Omit<Partial<RunProgress>, "facts"> & { facts?: Partial<NonNullable<RunProgress["facts"]>> }`
  (facts are merged over the defaults below; written as `result.json`
  `progress`, with the attempt's `runId`, `issue: 9`, `state: "ended"` and
  `outcome: { status, label }` (the same values as the `result.json` outcome)
  forced; `parseRunProgress` rejects an ended progress with `outcome: null`) and
  `status?: "completed" | "stopped" | "paused"` (overrides the status derived
  from `label`). The `progress` default facts are complete, so that
  `parseRunProgress` accepts them:
  `{ stage: "plan", branch: "agent/issue-9-x", baseBranch: "main", specPath: null, planPath: null, parentSpec: null, pullRequest: null }`.
  A test overrides single fact fields.

- [ ] **Step 1: Write the failing test**

`test("runRecordMetadata gives one step label and rail phase per record position")`
in `src/web/file-issue-detail.test.ts`. For each row it builds one
`IssueRunRecord` literal: `sessions` is `[{ phase }]` (or `[]` when `phase` is
`null`), and `progress` is an ended `boardProgress({ phase, facts })` with the
row's `stage` and `specPath` (or `progress: null` when `stage` is `null`). It
calls `runRecordMetadata([record])` and checks `{ step, phaseId }`:

| phase            | stage            | specPath      | step               | phaseId       |
| ---------------- | ---------------- | ------------- | ------------------ | ------------- |
| `implementation` | `plan`           | `null`        | `"Implementation"` | `"implement"` |
| `planning`       | `spec`           | `null`        | `"Spec"`           | `"spec"`      |
| `null`           | `plan`           | `null`        | `"Plan"`           | `"plan"`      |
| `planning`       | `implementation` | `null`        | `"Planning"`       | `"spec"`      |
| `planning`       | `implementation` | `"docs/s.md"` | `"Planning"`       | `"plan"`      |
| `planning`       | `null`           | `null`        | `"Planning"`       | `null`        |
| `null`           | `null`           | `null`        | `null`             | `null`        |

Row 6 keeps today's label for records with no facts. Its phase is `null`,
because the record does not say which planning document the run was on. Add one
more row: `progress.phase: null`, stage `implementation`, no sessions gives
`null`, `null`.

- [ ] **Step 2: Run the test and see it fail**

Run: `node --test src/web/file-issue-detail.test.ts` Expected: FAIL, `phaseId`
is `undefined`.

- [ ] **Step 3: Implement `runPosition` and use it in `runRecordMetadata`**

Rows apply in the spec order. `runRecordMetadata` calls it once with
`latest.progress?.phase ?? latest.sessions.at(-1)?.phase ?? null`,
`latest.progress?.facts?.stage ?? null` and
`latest.progress?.facts?.specPath ?? null`, and returns `step` and `phaseId`
from that result. Import `PhaseId` from `./api-types.ts`.

- [ ] **Step 4: Extend the fixture `attempt` options**

Add `progress` and `status` as described in Interfaces. Use `boardProgress` from
`test-support/board-fixture.ts` as the base for `progress`.

- [ ] **Step 5: Run the tests and see them pass**

Run:
`node --test src/web/file-issue-detail.test.ts src/web/board-projection.test.ts src/web/file-run-observations.test.ts`
Expected: PASS. The existing `step` assertions stay green.

- [ ] **Step 6: Commit**

`git commit -m "feat(web): derive the step label and rail phase from one run position"`

### Task 2: Rail phase and stop reason in the issue detail

**Files:**

- Modify: `src/web/api-types.ts` (`IssueDetail.run`)
- Modify: `src/web/file-issue-detail.ts` (`readIssueDetail`)
- Modify: `test-support/issue-thread-fixture.ts` (`read` options)
- Test: `src/web/file-issue-detail.test.ts`

**Interfaces:**

- Consumes: `runRecordMetadata(records).phaseId` from Task 1.
- Produces: `IssueDetail.run.reason: string | null`.
- Produces: `IssueDetail.summary.phase` follows the spec rule for runs that are
  not live.
- Produces: fixture
  `read(options?: { pullRequests?: readonly PullRequest[]; roles?: readonly WorkflowStatus[] })`,
  passed to `projectBoardIssue`. Defaults stay `[]` and `["inProgress"]`.

- [ ] **Step 1: Write the failing tests**

`test("a stopped run shows its reached phase and its recorded reason")`:

- `attempt({ phase: "implementation", label: "inProgress", summary: "Tests fail.\nLog: x" })`
  gives `summary.phase === "implement"`, `summary.step === "Implementation"`,
  `run.outcome === "stopped"`, `run.reason === "Tests fail.\nLog: x"`.
- `attempt({ label: "needsInfo", summary: "Which branch?", progress: { phase: "planning", facts: { stage: "implementation", specPath: "docs/s.md" } } })`
  (the other facts come from the fixture defaults) gives
  `summary.phase === "plan"`, `summary.status === "blocked"`,
  `run.reason === "Which branch?"`.

`test("review pull requests, paused, completed and live runs keep their rail phase")`:

- Stopped `inProgress` attempt at stage `plan`, read with an open `plan` pull
  request (`kind: "plan"`, `state: "open"`): `summary.phase === "plan-review"`,
  `run.reason` is the recorded summary.
- Past-review rule. A stopped `inProgress` attempt at stage `spec`
  (`progress.phase: "planning"`) whose `facts.pullRequest` is
  `{ number: 12, url: "https://example.invalid/pr/12", body: "Refs #9", headBranch: "agent/issue-9-x--spec", baseBranch: "main", headRepository: null, draft: false, state: "open" }`,
  read with no pull requests: `summary.phase === "spec-review"`.
- The same attempt read with that pull request open
  (`read({ pullRequests: [{ number: 12, kind: "spec", state: "open", … }] })`):
  `summary.phase === "spec-review"` (from the board column, as now).
- The same attempt with `facts.pullRequest: null`: `summary.phase === "spec"`.
- The same attempt whose recorded pull request has `state: "closed"`:
  `summary.phase === "spec"`.
- The same attempt with a recorded implementation pull request
  (`headBranch: "agent/issue-9-x"`): `summary.phase === "spec"`.
- A `needsInfo` attempt with the same recorded spec pull request:
  `summary.phase === "spec-review"`, `summary.status === "blocked"` (Task 3
  makes it red).
- `attempt({ phase: "implementation", status: "paused", label: "inProgress", summary: "Console shut down." })`:
  `summary.phase === "implement"`, `run.reason === null`.
- Completed attempt (`label: "done"`) read with `roles: ["inProgress"]` and no
  pull requests: `summary.phase === null`, `run.reason === null`. This is the
  current value.
- The existing "active attempts … unlocked progress becomes incomplete" test
  gains: while the lock is held, `summary.phase === "implement"` (live, from
  `projectBoardIssue`) and `run.reason === null`; after release,
  `run.reason === "Run ended before recording a result."` and
  `summary.phase === "implement"`.
- An incomplete record whose progress has `summary: "Waiting for tests"` gives
  `run.reason === "Waiting for tests"`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `node --test src/web/file-issue-detail.test.ts` Expected: FAIL on
`summary.phase` and `run.reason`.

- [ ] **Step 3: Implement**

In `api-types.ts`, add `readonly reason: string | null;` to `IssueDetail.run`
with a one-line doc comment. In `readIssueDetail`, compute the outcome before
`summary`. Set `summary.phase` by the spec rule
(`!live && input.summary.phase === null && ["stopped", "incomplete", "paused"].includes(outcome)`
uses `metadata.phaseId`, then applies the past-review rule with
`latest.progress?.facts?.pullRequest`, `parsePlanningBranch(issue.number, …)`
from `src/kernel/names.ts`, and the `open` entries of
`input.summary.pullRequests`). Set `run.reason` by the spec rule
(`latest.outcome?.summary ?? latest.progress?.summary` for `stopped`, else
`null`; the same chain ending in `"Run ended before recording a result."` for
`incomplete`; `null` otherwise). Update the fixture `read`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test src/web/file-issue-detail.test.ts` Expected: PASS.

- [ ] **Step 5: Run the type check**

Run: `npm run check:types` Expected: no errors. The type check excludes test
files and `scripts/`, so also add `reason: null` by hand to the `run` literals
in `src/web/browser-live.test.ts`, `src/web/browser-session.test.ts` and
`scripts/check-web-session.mjs`. Find them with
`rg -n "outcome: \"(active|stopped|completed|paused|incomplete)\"" src scripts`.

- [ ] **Step 6: Commit**

`git commit -m "feat(web): show the reached phase and stop reason of a stopped run"`

### Task 3: Rail state rule

**Files:**

- Modify: `web/state.js`
- Test: `src/web/browser-presentation.test.ts`

**Interfaces:**

- Consumes: `IssueDetail.run.outcome`, `IssueDetail.summary.phase` and
  `summary.status`.
- Produces:
  `railSteps(detail: Pick<IssueDetail, "summary" | "run">): readonly { id: PhaseId; label: string; pr: boolean; state: "done" | "current" | "stopped" | "todo" }[]`
  and `reasonIsLong(text: string): boolean`, both exported from `web/state.js`
  with JSDoc types.

- [ ] **Step 1: Write the failing tests**

`test("railSteps marks done, current and stopped segments")`, with a summary
from the sample snapshot and these cases (states listed in `PHASES` order):

- `phase: "implement"`, `run.outcome: "stopped"`, `status: "none"`: five `done`,
  `stopped`, `todo`, and `railSteps(...)[5].label === "Implementation"`.
- Same with `run.outcome: "incomplete"`: index 5 `stopped`.
- Same with `run.outcome: "paused"`: index 5 `current`.
- Same with `run.outcome: "active"`: index 5 `current`.
- `phase: "plan-review"`, `run.outcome: "stopped"`, `status: "none"`: index 4
  `current`.
- `phase: "plan-review"`, `run: null`, `status: "blocked"`: index 4 `stopped`.
- `phase: "spec-review"`, `run.outcome: "stopped"`, `status: "blocked"`: index 2
  `stopped` (a blocked run stays red on a review segment).
- `phase: null`, `run.outcome: "stopped"`: seven `todo`.

`test("reasonIsLong is true above three lines or 240 characters")`: `"a\nb\nc"`
false, `"a\nb\nc\nd"` true, `"x".repeat(240)` false, `"x".repeat(241)` true.

- [ ] **Step 2: Run the tests and see them fail**

Run: `node --test src/web/browser-presentation.test.ts` Expected: FAIL, the
functions are not exported.

- [ ] **Step 3: Implement both functions in `web/state.js`**

Also change the `implement` entry of `PHASES` to `label: "Implementation"`. The
`railSteps` test checks that index 5 has this label.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test src/web/browser-presentation.test.ts` Expected: PASS.

- [ ] **Step 5: Commit**

`git commit -m "feat(web): add the rail state rule for stopped runs"`

### Task 4: Render the rail state and the reason block

**Files:**

- Modify: `web/issue.js` (`renderRail`, `renderHeader`)
- Modify: `web/styles/issue.css`
- Modify: `web/app.js` (the delegated `data-action` click handler, next to
  `action === "earlier"`)
- Test: `scripts/check-serve-layout.mjs` (sample rail),
  `scripts/check-web-session.mjs` (reason toggle)

**Interfaces:**

- Consumes: `railSteps`, `reasonIsLong` from Task 3; `detail.run.reason` from
  Task 2.

- [ ] **Step 1: Render the rail from `railSteps`**

`renderRail(doc, detail)` maps `done` to class `done`, `current` to `current`,
`stopped` to `current is-blocked`, and `todo` to no class. `current` and
`stopped` get `aria-current="step"`. A `stopped` entry shows no visible tag. It
ends with `span.visually-hidden` with the text `, stopped`, after the `PR` tag.
`renderHeader` passes `detail`.

- [ ] **Step 2: Render the reason block**

After the meta row, when `detail.run?.reason` is a non-empty string, append
`div.stop-reason` (`role="note"`, `aria-label="Why it stopped"`) with
`div.stop-reason-label` (`Why it stopped`) and `p.stop-reason-text` (text set
with `el`, never `innerHTML`, with an `id` for `aria-controls`). When
`reasonIsLong(reason)`, add the class `is-clamped` to the block and a button
with `data-action="toggle-reason"`, `data-key="stop-reason"`,
`aria-expanded="false"` and text `Show more`. Do not add `toggle-reason` to the
`RunAction` type. The click handler toggles `is-expanded` on the block,
`aria-expanded`, and the text `Show less`/`Show more`, without a re-render.

- [ ] **Step 3: Add the CSS**

Copy the `.stop-reason`, `.stop-reason-label`, `.stop-reason-text`,
`.stop-reason.is-clamped .stop-reason-text`,
`.stop-reason.is-clamped.is-expanded .stop-reason-text` and
`.stop-reason button` rules from the mockup into `web/styles/issue.css`.

- [ ] **Step 4: Add a sample rail check**

In `scripts/check-serve-layout.mjs`, next to the rail row check, add this check
for sample #247 (status `blocked`, phase `implement`): `.rail li.is-blocked`
exists, it has `aria-current="step"`, its first text node is `Implementation`,
its `.visually-hidden` text is `, stopped`, and five `.rail li.done` precede it.
Do not compare the whole `innerText`, because it includes the clipped span.

- [ ] **Step 5: Add a reason toggle check**

In `scripts/check-web-session.mjs`, add a block after the "a paused session
offers Resume" check and before the refused-start block. Use the file's reset
pattern (set `detail`, then send a `reset` update to every listener):

- Set `detail.run` to
  `{ ...detail.run, outcome: "stopped", reason: "Line 1\nLine 2\nLine 3\nLine 4" }`.
  Check: `.stop-reason.is-clamped` exists, its button text is `Show more` and
  `aria-expanded` is `"false"`. Focus the button, press Enter (`enter()`).
  Check: `aria-expanded` is `"true"`, the text is `Show less`, and
  `document.activeElement` is the button.
- Set the reason to `"Short reason."`. Check: `.stop-reason` exists, it has no
  `is-clamped` class and no button.

The refused-start block that follows sets `run: null`, so it needs no change.

- [ ] **Step 6: Verify in a browser**

Run: `npm run lint:ts && npm test` Expected: PASS. If `CHROMIUM` is available,
run `npm run test:web`. Expected: PASS.

The worktree has no run records (`.patchmill/runs/` is ignored). Run the
worktree code against the main checkout's records:
`cd /home/roche/projects/patchmill && node <worktree>/bin/patchmill.ts serve`.
Open `#/issue/350` (stopped, `needsInfo`, sessions planning then implementation,
no progress) and an issue with a short one-line stop reason, at 1280 px and 390
px. Check: earlier segments green, the reached segment named `Implementation` in
red with no tag, the reason under the meta row, #350's short reason in full with
no toggle, and the narrow rail shows the stopped segment. For the toggle, also
open an issue with a long recorded reason, such as #304 if its run records are
still there. Open a completed issue and check that its rail did not change.

- [ ] **Step 7: Commit**

`git commit -m "feat(web): render the stopped rail segment and the stop reason"`

### Task 5: Full verification

- [ ] **Step 1:** Run `npm run lint && npm test`. Expected: PASS.
- [ ] **Step 2:** Run `git status --short`. Expected: clean after the commits.

## Companion artifacts

None for this plan. Its visual explanation is inline.

## Visual explanation

Task order and ownership. Tasks 1 and 2 are server-side and Task 3 is a pure
browser module, so Task 3 can start after Task 2 fixes the `IssueDetail.run`
shape.

```mermaid
flowchart LR
  T1["Task 1<br/>runPosition via runRecordMetadata<br/>file-run-records.ts"] --> T2["Task 2<br/>phase + run.reason<br/>file-issue-detail.ts"]
  T2 --> T3["Task 3<br/>railSteps, reasonIsLong<br/>web/state.js"]
  T3 --> T4["Task 4<br/>render + CSS<br/>web/issue.js"]
  T4 --> T5["Task 5<br/>lint + tests"]
```

## Planning review

Reviewer: canonical `reviewer`, model `claude-bridge/claude-opus-5-5`, thinking
`high`. Base revision `4ef5be42ac0b36d8a27a8babe3562e7330c0be6f`. Scope: spec
and plan together (no gate), with the mockup as input.

### Review 1

- Initial pass: blocked. Findings S-1 (short reasons clamped with no toggle),
  S-2 (gate wait with a merged planning pull request shows red), S-3 to S-6 and
  P-1 to P-5. All accepted and corrected. S-2 was a human question; the
  maintainer chose the review segment for a merged planning pull request.
- Scoped confirmation: blocked. N-1 (the web read model never sees a merged pull
  request), N-2 (fixture progress rejected without an outcome), N-3 (no check
  for the toggle), S-a, S-b. N-1 was a human question; the maintainer chose
  option (a), the past-review rule with no host request. All accepted and
  corrected. The document edits started a new review.

### Review 2

- Initial pass: ready. Suggestions S-1 (exclude a pull request already closed at
  recording), S-2 (status label), P-1 (fixture facts type), P-2 (`phaseId` on
  the board observation). All accepted and corrected.
- Scoped confirmation: blocked. NB-1: the S-2 correction claimed the wrong live
  status label and changed the mockup to **Blocked**. Corrected: the status
  label section now follows `renderIssue`, and the mockup shows **Stopped**
  again. The edit started a new review.

### Review 3

- Survey: the reviewer checked `readIssueDetail`, `runRecordMetadata`,
  `associatePullRequests`, `parsePlanningBranch`, `renderRail`, `renderIssue`,
  the thread reason precedence, the fixtures, the browser checks and the #350
  records. Baseline tests pass (16/16).
- Findings, no blockers:
  - S-1: a blocked run with a still-open spec pull request shows red **Spec**,
    with a merged one red **Spec review**. Rejected: this follows the
    maintainer's recorded decision for the `blocked` column.
  - S-2: "record stage" and "record phase" wording. Rejected: the reviewer shows
    it makes no practical difference.
  - P-1: make `npm run test:web` required. Rejected: Task 4 Step 6 already runs
    it, and the scripts fall back to `chromium` on `PATH`.
  - P-2: the worktree has no `node_modules`. Environment note, no document
    change; the builder installs dependencies.
  - P-3: name the `PullRequest` type of the fixture `read`. Rejected: the test
    examples use `kind`, which only the web type in `api-types.ts` has.
- Inspection limits: no browser rendering; no type check or lint on the worktree
  (no dependencies).
- Confirmation: not needed, no accepted correction.

### Review 4

- Reason: after review 3 the maintainer asked for the full phase name
  **Implementation** in red, with no `Stopped` tag in the rail segment.
- Initial pass: not ready. S-1 (blocker): the spec called the status "red
  Stopped", but only the dot is red, and only for a blocked run. Corrected in
  the spec; the maintainer confirmed that no tag stays as decided. S-2 (old tag
  wording), P-1 (#247 check compared the whole `innerText`), P-2 (no label
  assertion): accepted and corrected.
- Scoped confirmation: ready. All corrections confirmed against
  `web/styles/issue.css`, `web/state.js`, `web/issue.js`,
  `scripts/check-serve-layout.mjs` and sample #247. No new contradiction.
- Inspection limits: no browser rendering by the reviewer; no type check or lint
  (worktree has no dependencies).

### Outcome

- Plan reviewed body SHA-256:
  `4e3a5017ca6eec553a3753d04e5c027bd5de2ad811020876c7bb2a13f5ea49c6`
- Spec reviewed body SHA-256 (compared spec, in scope):
  `f0aa41bb5e973941c697d84ecddcfaafe224e1fed237a443e545a72998b3d52b`
- Outcome: `ready`
