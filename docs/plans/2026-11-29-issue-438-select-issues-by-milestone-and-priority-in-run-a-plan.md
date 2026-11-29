# Rank eligible issues with a project Selection skill — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** When `skills.selection` is set, automatic selection asks a read-only
Selection skill to order the eligible issues, takes the first one, and reports
why. Without the setting, selection does not change.

**Architecture:** `selectRunIssue` keeps all eligibility checks and gets two
optional inputs: a `rank` seam and a `lockHeld` probe. A new module,
`src/kernel/issue-ranking.ts`, owns the Issue ranking: envelope, Pi session,
validation, cleaning, In Progress first, and fallback. `runOneIssue` and
`prepareInteractiveRun` pass both inputs only when the setting is present.
Patchmill ships an opt-in example skill.

**Tech Stack:** TypeScript, Node `node:test`, `FakeHost`, and the scripted Pi
child pattern of `test-support/triage-fixture.ts`.

**Spec:**
[`docs/specs/2026-11-29-issue-438-select-issues-by-milestone-and-priority-in-run-a-design.md`](../specs/2026-11-29-issue-438-select-issues-by-milestone-and-priority-in-run-a-design.md)

Plan inputs: the spec, its inline Mermaid visual explanation, and its companion
`GLOSSARY.md` entries (Selection skill, Issue ranking, Session cap). The spec
has no mockup and no HTML companion.

## Global Constraints

- Config key `skills.selection`, type `string | null`, default `null`.
- With `skills.selection` set to `null`, `selectRunIssue` runs today's lazy
  algorithm. Existing `issue-selection.test.ts` tests pass without edits.
- `rank` runs only with two or more eligible issues. Explicit `--issue N` and
  Conflict resolution never call it.
- Eligibility on the ranking path adds the lock check. Warning text, through the
  existing `warn(issue, message)`: `another Run attempt is active; skipping it.`
- Ranking time limit: `Math.min(config.pi.timeoutMinutes ?? 15, 15)` minutes,
  with `SELECTION_LIMIT_MINUTES = 15`. No Stall policy. No extensions.
- Run files: `<runsDir>/selection/<runId>/prompt.md`, `session-1.log`, and
  `sessions/1/`.
- Result: the last JSON block, shaped as
  `{ "order": [{ "issue": 41, "reason": "..." }] }`. One invalid entry makes the
  result invalid. Extra fields are ignored. Reasons are trimmed and cut at 200
  characters.
- Exact reason texts: `only eligible issue`, `not ranked; oldest first`,
  `oldest first (selection skill failed)`, `requested with --issue`,
  `oldest eligible issue`, `conflict resolution`.
- Prefix of an In Progress issue that moved ahead of a Ready issue, also on
  fallback reasons: the text "In Progress before Ready work; " with its trailing
  space.
- Failure warning: `Selection skill failed: <reason>; using oldest first.`
  `<reason>` is the `parseJsonBlock` reason, the provider failure notice, or a
  session-state reason.
- Dropped-number warning, only when the ranking still succeeds:
  `Selection skill ranked unknown or repeated issues: #a, #b; ignoring them.`
- Stderr line, only with a skill, only for automatic or Conflict-resolution
  selection, not in a dry run: `Selected issue #N: <reason>`.
- An aborted ranking returns `"aborted"`, then selection `none`. No warning.
  `runOneIssue` then returns `no-work` without "No eligible issue", and
  `prepareInteractiveRun` returns `cancelled`.
- Do not change host adapters, `localWorkSource`, or the web board.

## Review Focus

- A locked In Progress issue (an Interactive Issue run beside a Runner) is not
  selected and never reaches `rank`. Test in Task 3.
- A result entry with a string number (`"issue": "41"`) makes the whole result
  fall back with a warning, not a crash. Test in Task 2.
- An issue title that contains the untrusted-boundary end marker cannot end the
  boundary in `prompt.md`. Test in Task 2.
- An abort during the ranking session leaves the issue unclaimed and reports a
  stop. Test in Task 4.
- `patchmill doctor` with `skills.selection: null` does not crash or report a
  missing skill. Test in Task 1.

---

### Task 1: `skills.selection` configuration

**Files:**

- Modify: `src/config/config.ts` (type, `DEFAULT_CONFIG`, schema)
- Modify: `src/cli/commands/doctor/checks.ts:154-163`
- Test: `src/config/config.test.ts`, `src/cli/commands/doctor/checks.test.ts`

**Interfaces:**

- Produces: `PatchmillConfig["skills"]["selection"]: string | null`.

- [ ] **Step 1: Write failing tests.** In `config.test.ts`:
  - `skills.selection defaults to null`.
  - `skills.selection accepts a path and null`: `parseConfig` with
    `{ skills: { selection: "x" } }` gives `"x"`, and with `null` gives `null`.
  - `skills.selection rejects a number`: throws `ConfigError` with
    `Invalid type for skills.selection`.

  In `checks.test.ts`:
  - `skills check ignores a null selection skill`: status `pass` with the
    default config.
  - `skills check reports a missing selection skill`: with `"missing/skill"`,
    status `fail`, and the message names that path.
  - Make the fixture helper at `checks.test.ts:40` skip `null` values.

- [ ] **Step 2: Run** `node --test src/config/config.test.ts` and
      `node --test src/cli/commands/doctor/checks.test.ts`. Expected: the new
      tests fail.
- [ ] **Step 3: Implement.** Add `selection: string | null` to the `skills` type
      and `selection: null` to `DEFAULT_CONFIG.skills`. Add the schema entry
      with path `skills.selection` and kind `string|null`. In the doctor check,
      filter out `null` before `resolve`. Fix any type errors that
      `npm run check:types` reports for other `config.skills` uses.
- [ ] **Step 4: Run** the same tests and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(config): add the skills.selection setting`.

### Task 2: Issue ranking module

**Files:**

- Create: `src/kernel/issue-ranking.ts`, `src/kernel/selection-envelope.md`
- Modify: `src/kernel/envelope.ts` (add `renderSelectionEnvelope`)
- Test: `src/kernel/issue-ranking.test.ts`

**Interfaces:**

- Consumes: `supervisePi`, `parseJsonBlock`, `lastProviderFailure`,
  `providerFailureNotice`, `newRunId`, `TrackedIssue`, `PatchmillConfig`.
- Produces:

```ts
export type RankedIssue = { issue: TrackedIssue; reason: string };
export const SELECTION_LIMIT_MINUTES = 15;
export async function rankEligibleIssues(input: {
  eligible: TrackedIssue[]; // oldest first, length >= 2
  config: PatchmillConfig; // skills.selection is a string
  deps: Pick<RunOnceDeps, "host" | "piCommand" | "repoRoot" | "now">;
  signal?: AbortSignal;
  warn: (message: string) => void;
}): Promise<RankedIssue[] | "aborted">;

// in envelope.ts
export function renderSelectionEnvelope(input: {
  repository: { owner: string; repo: string };
  provider: HostProviderId;
  skillPath: string;
  issues: TrackedIssue[];
}): string;
```

- [ ] **Step 1: Write failing tests** with a scripted Pi child like
      `createTriagePi`, and two to four eligible issues:
  - `uses the skill order with its reasons`: order `[11, 10]` returns 11, then
    10, with the given reasons.
  - `drops unknown and repeated numbers with one warning`: order `[99, 11, 11]`
    returns 11, then 10. The warning names `#99, #11`.
  - `appends unranked issues oldest first` with `not ranked; oldest first`.
  - `puts In Progress before Ready`: Ready 10 ranked first and In Progress 12
    second gives 12 first. Its reason starts with the In Progress prefix.
  - `trims reasons and cuts them at 200 characters`.
  - `ignores extra result fields`.
  - `falls back on an invalid result`: one case each for no JSON block,
    `"issue": "41"`, an empty `order`, and an order of only unknown numbers. The
    result is oldest first with In Progress first, and each reason is
    `oldest first (selection skill failed)`, with the prefix where an issue
    moved. Exactly one warning matches
    `Selection skill failed: ...; using oldest first.`, and no dropped-number
    warning prints.
  - `reads only the last JSON block`.
  - `falls back on a nonzero exit, a timeout and a failed repository lookup`.
    Use `pi.timeoutMinutes = 0.001` for the timeout. Use a host whose
    `repository()` throws.
  - `uses at most 15 minutes`: with `pi.timeoutMinutes = 180`, the session gets
    `timeoutMs` 900000. Observe it through the same launch record that the
    triage fixture writes, or an injected `supervisePi` if that is simpler.
  - `returns aborted for an aborted signal` and prints no warning.
  - `writes prompt.md under runsDir/selection`: it lists each issue's number,
    title, status, labels, creation time, and URL inside the untrusted boundary,
    without bodies or comments.
  - `escapes boundary markers in titles`: a title that contains the
    untrusted-content end marker appears escaped, as `renderIssue` does it. The
    real end marker appears exactly once.
- [ ] **Step 2: Run** `node --test src/kernel/issue-ranking.test.ts`. Expected:
      FAIL, because the module is missing.
- [ ] **Step 3: Implement.** Write `selection-envelope.md` like
      `triage-envelope.md`: the repository, provider, skill path, read-only
      rules, the result shape, and the issue list inside the existing boundary
      text. Reuse the marker escape that `renderIssue` uses
      (`envelope.ts:70-73`); extract it if it is private. `rankEligibleIssues`
      follows the session code in `triage.ts:200-260`. Catch a
      `host.repository()` error as a failure (D7). Then clean, append, and apply
      In Progress first, as spec D5 to D7 say.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(kernel): rank eligible issues with a Selection skill`.

### Task 3: Selection seam, lock check, and reasons

**Files:**

- Modify: `src/kernel/issue-selection.ts`
- Test: `src/kernel/issue-selection.test.ts`

**Interfaces:**

- Consumes: `RankedIssue` from Task 2.
- Produces: the `selected` variant of `RunIssueSelection` becomes
  `{ kind: "selected"; issue: TrackedIssue; reason: string }`. The
  `selectRunIssue` input adds:
  - `rank?: (eligible: TrackedIssue[]) => Promise<RankedIssue[] | "aborted">`
  - `lockHeld?: (issue: number) => Promise<boolean>`

- [ ] **Step 1: Write failing tests** with a fake `rank` that records its input:
  - `without rank, the selection reason is oldest eligible issue`. An explicit
    selection has `requested with --issue`.
  - `rank orders the eligible issues`: the fake returns 10, then 9. Issue 10 is
    selected with the fake's reason.
  - `rank is not called for one eligible issue`. The reason is
    `only eligible issue`.
  - `rank is not called when no issue is eligible`. The result is `none`.
  - `blocked, unreadable and waiting issues never reach rank`. The recorded
    input excludes them, and the existing warnings still print.
  - `a locked issue never reaches rank and is not selected`: `lockHeld` returns
    `true` for an In Progress issue. The warning
    `another Run attempt is active; skipping it.` prints for it. With only one
    other eligible issue, that issue is selected without `rank`.
  - `a lock probe error does not exclude the issue`.
  - `without rank, lockHeld is not called`.
  - `an explicit issue never calls rank`.
  - `an aborted rank returns none`.
- [ ] **Step 2: Run** `node --test src/kernel/issue-selection.test.ts`.
      Expected: the new tests fail.
- [ ] **Step 3: Implement.** Keep the current loop as the path without `rank`.
      With `rank`, run the same per-candidate checks over all candidates, add
      the `lockHeld` check, and build the eligible list oldest first. Then apply
      spec D3. Extract the shared per-candidate check into one private function,
      so both paths use it.
- [ ] **Step 4: Run** the tests and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(kernel): let a ranking order eligible issues`.

### Task 4: Wire the ranking into runs

**Files:**

- Modify: `src/kernel/run-once.ts:150-235`, `src/kernel/interactive-start.ts`,
  `src/kernel/console.ts` (`RunDisplay.selectionReason`)
- Test: `src/kernel/run-once-output.test.ts`,
  `src/kernel/interactive-start.test.ts`

**Interfaces:**

- Consumes: `rankEligibleIssues` (Task 2), the `rank`, `lockHeld`, and `reason`
  of `selectRunIssue` (Task 3), and `config.skills.selection` (Task 1).
- Produces: `RunDisplay.selectionReason?: string`, shown as a `Selection` row in
  "Issue and workspace".

- [ ] **Step 1: Write failing tests.**
  - `dry run shows the selection reason`: with no skill, the output has a
    `Selection` row with `oldest eligible issue`.
  - `dry run with a selection skill shows the skill's reason`: a scripted Pi
    ranks a newer issue first. The dry run selects it and shows its reason, and
    prints no `Selected issue` line.
  - `a run with a selection skill prints the selected line`: stderr has
    `Selected issue #N: <reason>`.
  - `an explicit run with a selection skill prints no selected line`.
  - `an abort during ranking returns no-work without a claim`: abort the signal
    from the scripted Pi. The outcome is `no-work`, stdout has no "No eligible
    issue", the issue keeps its labels, and no lock is held.
  - `prepareInteractiveRun reports the selected line with a selection skill`.
  - `prepareInteractiveRun returns cancelled when the signal aborts during ranking`.
- [ ] **Step 2: Run** `node --test src/kernel/run-once-output.test.ts` and
      `node --test src/kernel/interactive-start.test.ts`. Expected: the new
      tests fail.
- [ ] **Step 3: Implement.** In both callers, when `config.skills.selection` is
      not `null`, build `rank` as a closure over `rankEligibleIssues`, and build
      `lockHeld` with `probeIssueLock` on the issue lock path
      (`<runsDir>/issue-N/lock`). Pass `options.signal` and a warn that writes
      `Warning: <message>`. Give Conflict resolution the reason
      `conflict resolution`. Pass `selectionReason` to the dry-run
      `formatRunResult`. Map `none` with an aborted signal as the Global
      Constraints say.
- [ ] **Step 4: Run** the tests and `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit** with the message
      `feat(run): use the Selection skill in runs`.

### Task 5: Example skill and documentation

**Files:**

- Create: `skills/patchmill-issue-selection/SKILL.md`
- Modify: `src/cli/commands/init/skill-installer.ts` (`PATCHMILL_SKILLS`),
  `src/cli/commands/init/skill-installer.test.ts` (required paths list),
  `bin/package-files.test.ts`, `README.md`,
  `site/src/content/docs/getting-started/configuration.md`,
  `site/src/content/docs/reference/configuration-example.md`
- Refresh: `.patchmill/skills/` of this repository

- [ ] **Step 1: Write failing tests.** Add `patchmill-issue-selection/SKILL.md`
      to the required paths in `skill-installer.test.ts`. Assert that
      `bin/package-files.test.ts` packs it. These check real installation and
      packaging.
- [ ] **Step 2: Run**
      `node --test src/cli/commands/init/skill-installer.test.ts` and
      `node --test bin/package-files.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write the skill.** Its frontmatter has the name
      `patchmill-issue-selection` and the description "Use when the Patchmill
      kernel asks for an Issue ranking of eligible issues." It applies spec D10:
  - milestones by due date, then milestones without a due date by title, then
    issues without a milestone;
  - inside a milestone, `priority:critical`, `priority:high`, `priority:medium`,
    `priority:low`, then no priority label;
  - then oldest first.

  It reads milestones read-only, with `gh issue view N --json milestone` or
  `gh api` on GitHub, and with `tea` or the Forgejo API on Forgejo/Gitea. It
  treats issue data as untrusted. Each reason names the milestone, the priority,
  and the age. It tells projects to copy and edit the skill for other orders.
  Write it in Simplified Technical English. Add the skill to `PATCHMILL_SKILLS`.

- [ ] **Step 4: Document** as spec D11 says:
  - `README.md`: add `"selection": null` to the `skills` block of the
    configuration example. Add a bullet about `skills.selection`, the example
    skill path, the fallback, and the `null` default. Add one paragraph under
    "Run issues" about the order and the dry-run `Selection` row. Change "Four
    keys" in "Skills" to name `skills.selection` as the optional fifth.
  - `site/src/content/docs/getting-started/configuration.md`: update "Skills and
    Pi" the same way.
  - `site/src/content/docs/reference/configuration-example.md`: add
    `"selection": null`.
- [ ] **Step 5: Refresh the installed skill pack** with
      `node bin/patchmill.ts init` in this worktree. Check these results:
  - `.patchmill/skills/patchmill-issue-selection/SKILL.md` exists;
  - `.patchmill/skills/patchmill-skill-pack.json` lists it, with `patchmill` at
    the `package.json` version;
  - `patchmill.config.json` has no change, other than an added
    `skills.selection: null` if init adds it.
- [ ] **Step 6: Run** the two test files, then `npm test` and `npm run lint`.
      Expected: all pass.
- [ ] **Step 7: Commit** with the message
      `feat(skills): ship an example issue selection skill`.

## Verification

- Automated: `npm test` and `npm run lint` after Task 5. No npm dependency
  changes, so no Nix build is necessary.
- Manual, on GitHub: in `../patchmill-test`, set `skills.selection` to the
  example skill. Create two Ready issues in different milestones, and run
  `patchmill run-once --dry-run`. Expected: the issue in the earlier milestone,
  with a `Selection` row that names its milestone. Then set the value to `null`
  and check that the dry run picks the oldest issue.
- Forgejo/Gitea: the kernel has no host-specific code. The example skill's `tea`
  and API instructions are checked by inspection only (spec residual risk).
- The example skill, README, and site pages are prose. Direct inspection and the
  manual dry run verify them, not automated text tests.

## Visual explanation

```mermaid
flowchart LR
    T1[Task 1: config key] --> T2[Task 2: issue-ranking.ts]
    T2 --> T3[Task 3: selectRunIssue rank seam and lock check]
    T3 --> T4[Task 4: wire into run-once and interactive start]
    T4 --> T5[Task 5: example skill, docs, skill pack]
```

Task 3 uses the `RankedIssue` type of Task 2. Task 4 joins both modules to the
callers. Task 5 depends on the whole feature, because its docs describe it.

## Planning review

### Entry 1 — combined pass with the spec

- Scope: this plan and
  `docs/specs/2026-11-29-issue-438-select-issues-by-milestone-and-priority-in-run-a-design.md`,
  plus the `GLOSSARY.md` companion edits.
- Reviewer: canonical `reviewer` agent, model `claude-bridge/claude-opus-5-5`,
  thinking `high`. Base revision `6e6a337d577706341f2d0f31da1aac41f2696022`.
- Reviewed body SHA-256: plan
  `cd78000e3bfae97b447abe08b8806c7e81fa1bc3c072b12d2f2d5df0ade2355e`, spec
  `e84dec64aea955ccf0fee09c15682bee4b6f5c5712d4a709b2278ffe95187619`.
- Survey: see the spec record. Each new test can fail before its change, and the
  Testing Value Gate holds.
- Findings and dispositions:
  - B1 (blocker), locked In Progress issue: accepted. Task 3 lock tests, Task 4
    wiring.
  - S2, S3, S4, S5, S6, S12: accepted. Tests in Tasks 2 to 4.
  - S7, stale docs: accepted. Task 5 lists the README sections and site pages.
  - S8, wrong init command: accepted. Task 5 uses `node bin/patchmill.ts init`.
  - S9, Forgejo coverage: accepted as a residual risk in Verification.
  - S10, wrong task edges: accepted. The diagram is a chain.
  - S11, extra spaces in code spans: accepted. Removed.
- Inspection limits: no code changed, so no tests ran. Mermaid was read as
  source.
- Confirmation: a fresh scoped confirmation found every finding resolved and no
  new blocker. It gave two suggestions:
  - N1, the 15-minute limit test cannot read `timeoutMs` from the triage launch
    record: accepted for implementation. In Task 2, export a pure
    `selectionTimeoutMs(timeoutMinutes: number | null): number` beside
    `SELECTION_LIMIT_MINUTES`, like `triageTimeoutMs`, and test it directly
    instead of the session. Do not add a `supervisePi` injection point.
  - N2, an explicit issue must not call the lock probe: accepted for
    implementation. In Task 3, the test `an explicit issue never calls rank`
    also asserts that `lockHeld` is not called.

  The document body stays as confirmed. The implementer applies N1 and N2 from
  this record.

- Specification SHA-256 compared (helper):
  `09d6cb746f5276c810747b2f0f72c31bf3876304d16a16df76717a51ce9c2e62`, the
  confirmed spec text
  `69e79845cea98445a67b0a7fcfc9c3c5c0bfde900bda1bf4618db19a6bc3586f` plus the
  blank line before its record.
- Final body SHA-256 (helper):
  `a165f0bd0db85761d059c8a5dd349175ce8153e125b18580149b66ff4c4798b2`. The
  confirmed text had SHA-256
  `f0a0e4456e0755681234e02952f55618a588ce63da836536a8807faa807c94e2`. The helper
  value differs only by the blank line before this record.
- Outcome: `ready`.
