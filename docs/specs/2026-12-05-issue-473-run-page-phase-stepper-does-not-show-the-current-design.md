# Show the reached and stopped phase on the issue page of a stopped run

Issue: [#473](https://github.com/rochecompaan/patchmill/issues/473)

## Intent

When an Issue run stops, the issue page must show how far the run got, where it
stopped, and why. The workflow rail (the phase stepper under the issue title)
must mark the earlier phases as done and mark the phase where the run stopped
with a distinct stopped style. A reason line near the status must show the
recorded stop reason. The rail and the `step …` label must come from the same
source, so that they cannot disagree.

## Agreed scope

These decisions come from the issue and from the planning conversation with the
maintainer:

- The red stopped style applies to a run whose outcome is `stopped` (any label)
  or `incomplete`. A `paused` run shows its reached phase with the normal
  `current` style, because a pause can be resumed and is not a failure.
- A planning session at stage `implementation` (one session writes the spec and
  the plan) has the step label `Planning`. Its rail segment is **Spec** when the
  run recorded no spec path, and **Plan** when it recorded one.
- When an open spec, plan or implementation pull request gives a review phase
  (`Spec review`, `Plan review`, `Code review`), that phase still wins over the
  phase from the run records. The `blocked` board column is the exception:
  `projectBoardIssue` gives it no phase, so a `needsInfo` or incomplete run with
  an open pull request shows its record phase in red.
- A gate wait whose planning pull request is no longer open counts as past
  review. When the latest run record's pull request is a spec or plan pull
  request for the record stage, and that pull request is not in the issue's open
  pull requests, the reached segment is that stage's review segment (**Spec
  review** or **Plan review**). This covers a gate wait whose pull request
  merged before the next Run attempt started. The web read model sees only the
  host's open pull requests, so a planning pull request that was closed without
  a merge shows the same way. That case is rare, and the reason line still shows
  the recorded text. A review segment keeps the normal `current` style, except
  for a blocked (`needsInfo` or incomplete) run, which stays red.
- The rail shows the full phase name **Implementation**, not **Implement**. The
  stopped segment shows only its phase name, in red. It has no extra `Stopped`
  tag, because the **Stopped** or **Incomplete** status text under the rail
  already says that the run stopped. That status word is not red. The dot next
  to it is red only for a blocked run.
- The reason line shows the full recorded text with its line breaks. Long text
  is clamped to three lines, with a **Show more** toggle. Short text is never
  clamped.
- Running and completed runs keep their current rail behavior.

## Current behavior

The live issue detail comes from `readIssueDetail` in
`src/web/file-issue-detail.ts`. It takes the board summary from
`projectBoardIssue` (`src/web/board-projection.ts`) and then changes some fields
from the run records.

- **Step label.** For a run that is not live, `readIssueDetail` replaces
  `summary.step` with `runRecordMetadata(records).step`
  (`src/web/file-run-records.ts`). That function derives the label from the
  latest record's session phase (`planning` or `implementation`) and its stage
  (`spec`, `plan` or `implementation`).
- **Rail phase.** `readIssueDetail` keeps `summary.phase` from
  `projectBoardIssue`. That function sets a phase only for a live run, an open
  planning pull request (`spec-review`, `plan-review`), or the `code` column
  (`code-review`). For a stopped run with no open pull request, `phase` is
  `null`.
- **Rail render.** `renderRail` in `web/issue.js` finds the index of
  `summary.phase` in `PHASES` (`web/state.js`). When the phase is `null`, the
  index is `-1` and every segment is neutral. The current segment gets
  `is-blocked` only when `summary.status === "blocked"`.
- **Reason.** The latest outcome summary appears only as a "Run needs attention"
  entry at the end of the Issue thread (`readAttemptThread` in
  `src/web/issue-history.ts`), and only for a `needsInfo` stop or an unfinished
  record. The header has no reason. `summary.blockedReason` holds a generic text
  for board cards only.

So for the run of #350 (stopped, `step Implementation`), the header shows the
step, but the rail shows no done, current or stopped segment.

## Goals

- A stopped or incomplete run marks its reached phase in the rail with a
  distinct stopped style: the red segment, the status text, and a screen-reader
  label.
- The phases before the reached phase show as done.
- A paused run marks its reached phase with the normal current style.
- The step label and the rail phase come from one mapping in the run-record
  module.
- The header shows the recorded stop reason of a stopped or incomplete run.
- Live and completed runs keep their current rail, except that the `implement`
  segment label becomes **Implementation** on every page.

## Non-goals

- No change to the board card, its column, or its `blockedReason` text. Keeping
  a blocked card in its phase column is follow-up issue
  [#474](https://github.com/rochecompaan/patchmill/issues/474).
- No change to the live-run phase derivation in `projectBoardIssue`. A live
  planning session at stage `implementation` still shows no rail phase. That is
  current running behavior, and the issue keeps it.
- No change to the kernel, the run records, or what the kernel writes to them.
- No record of the skipped gates. When the run reaches **Implementation**, the
  rail marks **Spec review** and **Plan review** as done, even when no gate
  applied. This is the current rail behavior for a live run too.

## Design

### One mapping for step label and rail phase

`src/web/file-run-records.ts` gets one function, `runPosition`. It maps the
latest record's position to both values:

| Session phase    | Stage            | Spec path recorded | Step label       | Rail phase  |
| ---------------- | ---------------- | ------------------ | ---------------- | ----------- |
| `implementation` | any              | any                | `Implementation` | `implement` |
| any or none      | `spec`           | any                | `Spec`           | `spec`      |
| any or none      | `plan`           | any                | `Plan`           | `plan`      |
| `planning`       | `implementation` | no                 | `Planning`       | `spec`      |
| `planning`       | `implementation` | yes                | `Planning`       | `plan`      |
| `planning`       | none             | any                | `Planning`       | `null`      |
| otherwise        |                  |                    | `null`           | `null`      |

The rows apply in order. A `planning` record with no stage (an older record with
no facts) keeps its `Planning` label, but has no rail phase, because the record
does not say which planning document the run was on. "Otherwise" covers, for
example, a record with no session phase at stage `implementation`. The session
phase is `latest.progress.phase ?? latest.sessions.at(-1).phase`, as now. The
stage is `latest.progress.facts.stage`. The spec path is
`latest.progress.facts.specPath`. `runRecordMetadata` returns `step` and a new
field `phaseId` (type `PhaseId | null` from `src/web/api-types.ts`) from this
one call. `runPosition` stays private to the module. Tests check it through
`runRecordMetadata`, which is already exported. The step labels do not change,
so `readIssueObservation` and the board keep their current values. The
`...runRecordMetadata(records)` spread in `file-run-observations.ts` also copies
`phaseId` onto the board observation. Nothing reads it there, so this is
harmless.

### Rail phase in the issue detail

`readIssueDetail` computes the run outcome first. Then it sets `summary.phase`:

- Live run: keep `input.summary.phase`. No change.
- Not live, and `input.summary.phase` is not `null`: keep it. An open planning
  or implementation pull request, or the `done` role, keeps its review phase.
- Not live, `input.summary.phase` is `null`, and the run outcome is `stopped`,
  `incomplete` or `paused`: use `metadata.phaseId`. When that is `spec` or
  `plan`, apply the past-review rule below.

**Past-review rule.** Let `recorded` be `latest.progress.facts.pullRequest`.
When `recorded` is not `null`, `recorded.state` is not `closed` (a pull request
that was already closed when the record was written does not show that review
happened), `parsePlanningBranch(issue, recorded.headBranch)`
(`src/kernel/names.ts`) gives the same stage as the record phase, and
`input.summary.pullRequests` has no `open` pull request with `recorded.number`,
use `spec-review` or `plan-review`. The rule needs no host request. It reads
only the run record and the open pull requests that the board already has.
`associatePullRequests` drops a recorded pull request whose recorded state is
`open` and that the host no longer lists as open
(`src/web/board-projection.ts`), so the rule must read `recorded` from the run
record, not from `summary.pullRequests`.

- Otherwise (`completed`, or no run): keep `input.summary.phase`.

`summary.step` keeps its current source (`metadata.step` when not live), so the
label and the rail come from the same `runPosition` result.

### Stop reason in the issue detail

`IssueDetail.run` gets a new field `reason: string | null`:

- `stopped`: `latest.outcome.summary`, then `latest.progress.summary`, then
  `null`.
- `incomplete`: `latest.outcome.summary`, then `latest.progress.summary`, then
  `"Run ended before recording a result."`. This is the same precedence as the
  thread error entry in `readAttemptThread`.
- `active`, `completed`, `paused`: `null`.

The control-plane path (`readsRunFiles === false`) has `run: null`. It does not
change.

### Rail render

`web/state.js` gets a pure function, `railSteps(detail)`. It returns one entry
per `PHASES` item, with `id`, `label`, `pr` and a `state` of `"done"`,
`"current"`, `"stopped"` or `"todo"`. `renderRail` in `web/issue.js` takes the
detail and renders those entries. The function is pure so that the Node tests
can check it without a browser.

- The reached index is the index of `summary.phase` in `PHASES`. Earlier entries
  are `done`. Later entries are `todo`. When the phase is `null`, every entry is
  `todo`, as now.
- The reached entry is `stopped` when `summary.status === "blocked"` (the
  current rule, which also covers the samples). It is also `stopped` when
  `detail.run.outcome` is `stopped` or `incomplete` and the reached phase is not
  a pull-request review phase (`pr: false`). A stopped run that waits on an open
  review pull request is waiting for a human, not stuck, so its review segment
  keeps the `current` style. This also applies to the past-review segment from
  the rule above. A blocked run (`summary.status === "blocked"`) stays red even
  on a review segment, by the first rule.
- Otherwise the reached entry is `current`.

A `stopped` entry renders as `li.current.is-blocked`, the existing red style. It
keeps `aria-current="step"`. Its label is the phase name only, in the red
`--stop` color. It gets no visible tag. The meta row under the rail shows the
**Stopped** or **Incomplete** status text (with a red dot when the run is
blocked), so the state does not depend on the segment color alone. For screen
readers, the segment ends with a `span.visually-hidden` with the text
`, stopped`.

The `implement` entry in `PHASES` (`web/state.js`) changes its label from
`Implement` to `Implementation`, the proper phase name that the step label also
uses. On narrow screen the rail scrolls. `restore` in `web/view-state.js`
already scrolls the `aria-current` segment into view after a render, so the
stopped segment is visible without a change there.

### Status label

The meta status label does not change. On the live issue page, `renderIssue`
(`web/issue.js`) sets it from the run outcome: **Stopped**, **Incomplete** or
**Paused**. The dot color still follows `summary.status`, so a `needsInfo` or
incomplete run has a red dot and a stopped `inProgress` run has the plain dot.
The `--sample` page keeps the `presentationFor` label, **Blocked** for a blocked
sample.

### Reason line

`renderHeader` renders a reason block after the meta row when
`detail.run?.reason` is a non-empty string. An `undefined` reason (an older
client-side literal) renders nothing. The block is a `div.stop-reason` with
`role="note"` and the visible label "Why it stopped". The label uses the
`--stop-text` color and a thin `--stop` left border marks the block. The text
uses the mono style of the thread error box (`.error-box pre`): `--dim` color,
and line breaks kept (`white-space: pre-wrap`).

- A pure `web/state.js` function, `reasonIsLong(text)`, decides if the text is
  long: more than three lines or more than 240 characters.
- Only long text is clamped to three lines (class `is-clamped`,
  `-webkit-line-clamp: 3`), and only long text gets a **Show more** button.
  Short text always shows in full, even when it wraps to more than three lines
  on a narrow screen. The button toggles the clamp and its label (**Show less**)
  and sets `aria-expanded`. It has a stable `data-key`, so focus survives a
  re-render.
- The expanded text has a maximum height of `40vh` and scrolls, because the
  header is sticky.
- A re-render collapses the text again. A stopped run seldom re-renders, so this
  is acceptable.

The reason line shows only on the live issue page. The `--sample` details have
`run: null`.

### Module ownership

- `src/web/file-run-records.ts` owns the mapping from run records to step label
  and rail phase. It is the only module that reads stage, session phase and spec
  path for this purpose.
- `src/web/file-issue-detail.ts` owns the rule that decides when the record
  phase replaces the board phase, and the stop reason text.
- `web/state.js` owns the rail state rule (`railSteps`). `web/issue.js` only
  renders it.

No new seams or adapters are necessary. The tests use the existing run-file
fixture of `file-issue-detail.test.ts` and the pure `web/state.js` functions.

### Frontend design

Frontend design applies, because the rail styling and the header content change.
The change uses the existing design system: the `--stop`, `--stop-text` and
`--brass` tokens, the mono rail labels, and the existing `.visually-hidden`
class. The repository design system takes priority over generic frontend-design
guidance, so the change adds no new colors, fonts or motion. The mockup shows
the stopped, paused and running issue pages at desktop and mobile widths.

### Domain and architecture

This change does not define or change architecture. It corrects a projection in
the web read model and adds one read-only field. It uses the existing terms
Issue run, Run attempt and Issue thread from `GLOSSARY.md`. "Workflow rail" is
the existing UI name (`aria-label="Workflow"`, class `rail`). It is not a domain
term, so no glossary change is necessary. No ADR applies.

## Approaches

1. **Chosen: derive the rail phase from the run records in the detail
   projection.** The step label already comes from the records. One mapping
   gives both values, so they cannot disagree.
2. **Change `projectBoardIssue` to set the phase for every run.** This also
   changes the board and live runs, which the issue excludes. The board does not
   show the rail.
3. **Derive the phase in the browser from the step label.** This duplicates the
   mapping on the client and cannot see the recorded spec path.

## Acceptance criteria and verification

| Criterion                                                    | Verification                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A stopped or blocked run marks its last active phase stopped | `file-issue-detail.test.ts`: phase from records and past-review rule; `browser-presentation.test.ts`: `railSteps`; `check-serve-layout.mjs` sample #247 red segment |
| Earlier phases show as complete                              | `railSteps` test                                                                                                                                                    |
| The page shows the recorded stop reason                      | `file-issue-detail.test.ts`: `run.reason`; `reasonIsLong` test; `check-web-session.mjs` long and short reason, toggle; manual check on `patchmill serve`            |
| Running and completed runs keep their rail                   | `file-issue-detail.test.ts` live and completed cases; existing `check-serve-layout.mjs` rail row                                                                    |
| Step label and rail phase cannot disagree                    | `runRecordMetadata` table test in `file-issue-detail.test.ts`                                                                                                       |

## Companion artifacts

- `docs/mockups/2026-12-05-issue-473-stopped-run-rail.html`:
  [Full-page mockup](../mockups/2026-12-05-issue-473-stopped-run-rail.html)

## Visual explanation

One mapping feeds both header values. The detail projection uses its phase only
when the board gives none and the run is stopped, incomplete or paused. A
recorded planning pull request that is no longer open moves a `spec` or `plan`
phase to its review segment.

```mermaid
flowchart LR
  R["Latest run record<br/>session phase, stage, spec path"] --> P["runPosition"]
  P --> S["summary.step<br/>(step label)"]
  P --> I["phaseId"]
  B["projectBoardIssue<br/>summary.phase"] --> D{"readIssueDetail<br/>live? board phase?<br/>outcome?"}
  I --> D
  M["recorded spec/plan PR<br/>not in open PRs"] --> D
  D --> F["summary.phase"]
  F --> W["railSteps"]
  O["run.outcome"] --> W
  W --> X["done · current · stopped · todo"]
```

The rail state for the run of #350 (stopped, `step Implementation`):

```diff
-Brainstorm  Spec  Spec review  Plan  Plan review  Implement       Code review   (all neutral)
+Brainstorm✓ Spec✓ Spec review✓ Plan✓ Plan review✓ [Implementation] Code review   (red)
+Why it stopped
+no result Log: …/issue-350/20261114-141948-bde1/session-2.log
+
+Exit code: 0                    (short text: shown in full, no toggle)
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

- Spec reviewed body SHA-256:
  `f0aa41bb5e973941c697d84ecddcfaafe224e1fed237a443e545a72998b3d52b`
- Plan reviewed body SHA-256 (other document in scope):
  `4e3a5017ca6eec553a3753d04e5c027bd5de2ad811020876c7bb2a13f5ea49c6`
- Outcome: `ready`
