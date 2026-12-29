# Selection hook Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A script sets the order in which Patchmill starts issues, and
`skills.selection` is deprecated.

**Architecture:** `src/kernel/selection-hook.ts` runs the script behind one
function, `rankWithHook`. `src/kernel/issue-order.ts` holds the ranking rules
that the hook and the Selection skill share. `rankingInputs` in
`src/kernel/issue-ranking.ts` selects the hook, the skill, or neither.

**Tech Stack:** TypeScript on Node.js 24, `node:test`, plain `.mjs` scripts.

**Spec:**
`docs/specs/2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-design.md`

**Design page:**
`docs/specs/2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-design-page.html`

## Global Constraints

- No new dependency. Node.js `>=24`.
- The hook has 60 seconds. `reason` and `group` have at most 200 characters.
- Copy the warnings, causes, and reasons from the spec word for word.
- `skills.selection` works as before when no hook is set. Do not change the
  assertions of the existing skill tests.
- `src/kernel/run-once.ts` has 999 lines. Do not make it longer.
- After a change in `skills/` or `workflow-scripts/`, run `npm ci` once in this
  checkout, then `npm run skills:sync`, and commit `.patchmill/`.
- Write documents with the `simple-english` skill.

## Review Focus

- A script that never reads stdin and exits early: its result counts, and there
  is no `EPIPE` crash (Task 3).
- A script that starts a child which keeps the output open: the time limit still
  ends the call (Task 3).
- A reason with line breaks or terminal escape codes: one clean line (Task 3).
- Forgejo dates with a time zone offset, such as `2026-01-02T00:30:00+02:00`:
  the ready-made script sorts by the moment, not by the text (Task 6).
- A hook path with a space, or a path that starts with `-`: the script starts
  (Task 3).

---

### Task 1: Read the milestone from both hosts

**Files:**

- Create: `src/host/milestone.ts`
- Modify: `src/host/types.ts`, `src/host/github-gh.ts`,
  `src/host/forgejo-tea.ts`, `src/kernel/local-workflow.ts`
- Test: `src/host/github-gh.test.ts`, `src/host/forgejo-tea.test.ts`,
  `src/kernel/local-workflow.test.ts`

**Interfaces — produces:**

```ts
// types.ts
export type Milestone = {
  title: string;
  state: "open" | "closed";
  dueOn: string | null;
};
// Issue: from the open issue listing only. Null means no milestone.
// Absent means that the source does not report it.
milestone?: Milestone | null;
// milestone.ts
export function listedMilestone(raw: unknown): Pick<Issue, "milestone">;
```

- [ ] **Step 1: Write the failing tests**, one in each adapter test file, next
      to "counts comments in the live listing only". Each lists three raw
      issues: one with
      `milestone: { title: "v1", state: "open", due_on: "2026-12-15T00:00:00Z" }`,
      one with a closed milestone and `due_on: null`, and one with
      `milestone: null`. Assert:

  ```ts
  assert.deepEqual(
    (await host.listOpenIssues()).map((issue) => issue.milestone),
    [
      { title: "v1", state: "open", dueOn: "2026-12-15T00:00:00Z" },
      { title: "v0", state: "closed", dueOn: null },
      null,
    ],
  );
  assert.equal("milestone" in (await host.listIssuesSince())[0]!, false);
  ```

  In `local-workflow.test.ts`, add
  `openIssues drops the milestone of a copy from an earlier Patchmill`. Store
  one copy with the raw milestone
  `{ title: "v1", state: "open", due_on: "2026-01-01T00:00:00Z" }` and one with
  `milestone: null`. Assert that no issue from `openIssues()` has the key
  `milestone`.

- [ ] **Step 2:** Run
      `node --test src/host/github-gh.test.ts src/host/forgejo-tea.test.ts src/kernel/local-workflow.test.ts`.
      Expected: the three new tests fail.
- [ ] **Step 3: Implement.** `listedMilestone` returns `{ milestone: null }` for
      `null`. It returns `{}` for `undefined`, or when `title` is not a string
      or `state` is not `open` or `closed`. A `due_on` that `Date.parse` cannot
      read becomes `null`. Spread it in both `listOpenIssues` methods, beside
      `listedCommentCount`. In `github-gh.ts`, `mapIssue` spreads the raw issue,
      so the raw `milestone` must not leak into `listIssuesSince`. Make sure
      that the last assertion proves this. `LocalWorkflowState.tracked` removes
      `milestone` from the copy, so the ranking reads it from the live list.
- [ ] **Step 4:** Run the same command. Expected: pass.
- [ ] **Step 5: Commit** `feat(host): read the milestone of listed issues`

### Task 2: Add the `selectionHook` setting

**Files:**

- Modify: `src/config/config.ts`
- Test: `src/config/config.test.ts`

**Interfaces — produces:** `PatchmillConfig.selectionHook?: string`

- [ ] **Step 1: Write the failing test**
      `selectionHook accepts a script path or omission and rejects other values`,
      a copy of the `setupHook` test with the two messages of the spec.
- [ ] **Step 2:** Run `node --test src/config/config.test.ts`. Expected: fail
      with `Unknown config key: selectionHook`.
- [ ] **Step 3: Implement.** Add the type with a comment, the schema entry, and
      the empty-string check. Share that check with `setupHook`.
- [ ] **Step 4:** Run the same command. Expected: pass.
- [ ] **Step 5: Commit** `feat(config): add selectionHook`

### Task 3: Run the hook

**Files:**

- Create: `src/kernel/issue-order.ts`, `src/kernel/selection-hook.ts`
- Modify: `src/kernel/issue-ranking.ts`, `src/kernel/issue-selection.ts` (import
  only)
- Test: `src/kernel/selection-hook.test.ts`, and imports in
  `src/kernel/issue-ranking.test.ts` and `src/kernel/issue-selection.test.ts`

**Interfaces:**

- Consumes: `Issue.milestone` from Task 1.
- Produces:

  ```ts
  // issue-order.ts
  export type RankedIssue = {
    issue: TrackedIssue;
    reason: string;
    group?: string;
  };
  export type OrderEntry = { issue: number; reason: string; group?: string };
  /** The entries, or the cause of an invalid order. */
  export function parseOrder(value: unknown): OrderEntry[] | string;
  export type RankingOutcome =
    | { kind: "failed"; reason: string }
    | { kind: "ranked"; entries: OrderEntry[] };
  /** Every eligible issue once, in final order. Warns at most once. */
  export function settleRanking(input: {
    eligible: TrackedIssue[];
    outcome: RankingOutcome;
    source: "hook" | "skill";
    warn: (message: string) => void;
  }): RankedIssue[];

  // selection-hook.ts
  export const SELECTION_HOOK_TIMEOUT_MS = 60_000;
  export function rankWithHook(input: {
    eligible: TrackedIssue[];
    hook: string;
    repoRoot: string;
    runner: CommandRunner;
    host: Pick<Host, "listOpenIssues">;
    signal?: AbortSignal;
    timeoutMs?: number;
    warn: (message: string) => void;
  }): Promise<RankedIssue[] | "aborted">;
  ```

- [ ] **Step 1: Move the shared rules** from `issue-ranking.ts` to
      `issue-order.ts`: `RankedIssue`, `validateOrder` (now `parseOrder`),
      `inProgressFirst`, the reason constants, and the end of
      `rankEligibleIssues` (now `settleRanking`). `source` gives the word `hook`
      or `skill` in the messages and in the fallback reason. `parseOrder` does
      not read `group`, so the skill result keeps its current rules.
- [ ] **Step 2:** Run
      `node --test src/kernel/issue-ranking.test.ts src/kernel/issue-selection.test.ts && npm run check:types`.
      Expected: pass, with import changes only.
- [ ] **Step 3: Write the failing hook tests.** Use a temporary directory, real
      scripts, the real `runCommand`, and a stub `listOpenIssues` that counts
      its calls. Tests and assertions:
  - `sends the eligible issues and uses the order`: a `.mjs` hook writes its
    stdin to a file and ranks #11 before #10. The file deep-equals the input
    format of the spec: only `number`, `title`, `status`, `labels`, `createdAt`,
    and `milestone`. The result has the order, reasons, and groups. There is no
    warning and no call of `listOpenIssues`.
  - `runs other files with Bash from the repository root`: a file without an
    executable bit, at `my hooks/-rank`, prints a fixed order and writes `$PWD`
    to a file.
  - `reads missing milestones from the open issue list once`: two issues without
    the field, one of them not in the list. The input has the milestone and
    `null`. `listOpenIssues` ran once.
  - `keeps In Progress first and ignores issues that are not eligible`: the hook
    ranks Ready #10, unknown #99, then In Progress #11. The result is #11, #10,
    with one warning that names #99.
  - `falls back to oldest first with one warning`: a table with one case for
    each row of the failure table in the spec. Assert the exact warning and the
    reason `oldest first (selection hook failed)`. The timeout case uses
    `timeoutMs: 300` and a Bash script that runs `sleep 30`. Its cause is
    `timed out after 0.3 seconds`. Shape cases: an array at the top, `order`
    missing, a string for `issue`, an empty `reason`, the reason `"\u0000\n"`,
    and a number for `group`.
  - `ends a script whose child keeps the output open`: the script starts
    `sleep 30 &`, prints a valid order, and exits 0. With `timeoutMs: 300`, the
    result is the order of the script, in less than 10 seconds.
  - `accepts a script that does not read stdin`: 2,000 eligible issues, and a
    script that prints a valid order and exits. There is no warning.
  - `prints a reason on one line`: `"a\n\u001b[31mb"` gives `a [31mb`. A reason
    of 300 characters gives 200.
  - `returns aborted for a stop request`: abort before the start, and abort
    while the script runs. No warning.
  - `starts no script for an empty list`: the result is `[]`.
- [ ] **Step 4:** Run `node --test src/kernel/selection-hook.test.ts`. Expected:
      fail, because the module does not exist.
- [ ] **Step 5: Implement `rankWithHook`.** Order of work: aborted, empty list,
      script is a file, milestones, start, result. Start it with `runner` and
      `{ cwd: repoRoot, stdin, processGroup: true, signal }`. Use
      `process.execPath` for `.js`, `.mjs`, and `.cjs`, and `bash --` for the
      rest, with the resolved path. Join the stop signal and
      `AbortSignal.timeout` with `AbortSignal.any`, as `worktree-setup.ts` does.
      Only code `-1` with an aborted timeout is a timeout. One helper replaces
      `/[\s\p{Cc}]+/gu` with a space and trims. Use it for `reason`, `group`,
      and stderr. Clean the string `reason` of each entry before `parseOrder`,
      so that a blank one is invalid. Then read `group` from the same entries.
- [ ] **Step 6:** Run
      `node --test src/kernel/selection-hook.test.ts src/kernel/issue-ranking.test.ts`.
      Expected: pass.
- [ ] **Step 7: Commit** `feat(kernel): rank issues with a script`

### Task 4: Use the hook in automatic selection

**Files:**

- Modify: `src/kernel/issue-ranking.ts`, `src/kernel/run-once.ts`,
  `src/kernel/interactive-start.ts`
- Test: `src/kernel/run-once-output.test.ts`,
  `src/kernel/interactive-start.test.ts`, `src/kernel/issue-ranking.test.ts`

**Interfaces:**

- Consumes: `rankWithHook` from Task 3 and `selectionHook` from Task 2.
- Produces:

  ```ts
  /** Whether a Selection hook or a Selection skill ranks the issues. */
  export function hasIssueRanking(config: PatchmillConfig): boolean;
  // rankingInputs takes deps: RankingDeps & Pick<RunOnceDeps, "runner">.
  // RankingDeps, and so rankEligibleIssues, does not change.
  ```

- [ ] **Step 1: Write the failing tests.** Each hook test uses a Pi command that
      fails the test when it starts.
  - `run-once-output.test.ts`,
    `dry run with a selection hook shows the hook's reason`: the hook ranks #10
    first. The outcome is `dry-run` for #10, and the output has
    `Selection:   milestone v1`. Set `skills.selection` too, so that the test
    proves the precedence.
  - The same file, `a failed selection hook starts the oldest issue`: a missing
    script gives #9 and one line that starts with
    `Warning: Selection hook failed: script not found:`.
  - `interactive-start.test.ts`,
    `prepareInteractiveRun reports the issue that the selection hook ranks first`:
    the start is `{ kind: "ready", issue: 8 }`, with the line
    `Selected issue #8: milestone v1`.
- [ ] **Step 2:** Run
      `node --test src/kernel/run-once-output.test.ts src/kernel/interactive-start.test.ts`.
      Expected: the three new tests fail.
- [ ] **Step 3: Implement.** In `rankingInputs`, use the hook when
      `config.selectionHook` is set, else the skill, else return `{}`. Both keep
      `progress` and `lockHeld`. Before the hook, report
      `Selection: ranking <n> issues with <hook>.` Replace the two
      `config.skills.selection !== null` conditions in `run-once.ts` and
      `interactive-start.ts` with `hasIssueRanking(config)`.
- [ ] **Step 4:** Run the same command, then
      `node --test src/kernel/issue-ranking.test.ts && npm run check:types && npm run lint`.
      Expected: pass.
- [ ] **Step 5: Commit** `feat(kernel): use the selection hook`

### Task 5: Deprecate `skills.selection`

**Files:**

- Modify: `src/kernel/issue-ranking.ts`, `src/cli/commands/run-once/main.ts`,
  `src/cli/commands/run/main.ts`, `src/cli/commands/doctor/checks.ts`
- Test: `src/kernel/issue-ranking.test.ts`,
  `src/cli/commands/run-once/main.test.ts`, `src/cli/commands/run/main.test.ts`,
  `src/cli/commands/doctor/checks.test.ts`

**Interfaces — produces:**

```ts
/** The deprecation warning for skills.selection, when the project sets it. */
export function selectionSkillWarning(
  config: PatchmillConfig,
): string | undefined;
```

- [ ] **Step 1: Write the failing tests.**
  - `issue-ranking.test.ts`: the four rows of the configuration table, with the
    exact texts and `undefined`.
  - `run-once/main.test.ts` and `run/main.test.ts`: with only
    `skills.selection`, stderr has `Warning:` and the text exactly once.
  - `doctor/checks.test.ts`: the check `selection` passes with neither setting.
    It is `warn` for the skill, and `warn` with
    `Missing selection hook: scripts/absent.mjs` for a missing script. When both
    problems exist, the message has both, joined with `;`. The check `skills`
    passes for a missing Selection skill when a hook is set. The existing test
    still proves that it fails without a hook.
  - In the existing test `checks are ordered, …`, add `selection` after `skills`
    and one more `pass`.
- [ ] **Step 2:** Run the four test files with `node --test`. Expected: the new
      tests fail.
- [ ] **Step 3: Implement.** In each `main`, print the warning after the mode
      check and before the first host call. In `checks.ts`, add the `selection`
      check after `skills`, and leave `config.skills.selection` out of the
      `skills` check when `config.selectionHook` is set.
- [ ] **Step 4:** Run the same command. Expected: pass.
- [ ] **Step 5: Commit** `feat(cli): warn that skills.selection is deprecated`

### Task 6: Ship the ready-made script

**Files:**

- Create: `workflow-scripts/selection/by-milestone.mjs`,
  `scripts/selection-by-milestone.test.mjs`
- Modify: `workflow-scripts/README.md`,
  `skills/patchmill-issue-selection/SKILL.md`, `bin/package-files.test.ts`
- Generated: `.patchmill/workflow-scripts/`, `.patchmill/skills/`

- [ ] **Step 1: Write the failing tests.** Run the shipped file through
      `rankWithHook` and `runCommand`, and assert the issue order:
  - Due dates first, earliest first. Then milestones without a date, by title.
    Then a closed milestone and no milestone, which count as the same.
  - Two milestones with the same due date do not mix, also when priorities
    differ.
  - Critical, high, medium, low, then none. An issue with two priority labels
    uses the highest.
  - Age, with `2026-01-02T00:30:00+02:00` before `2026-01-01T23:00:00Z`. Then
    the issue number.
  - The reason is
    `milestone v1.2 (due 2026-12-15), priority:high, created 2026-11-02`, with
    the group `v1.2`. The other reason is
    `no milestone, no priority label, created 2026-10-20`, without a group.

  In `bin/package-files.test.ts`, assert
  `workflow-scripts/selection/by-milestone.mjs`.

- [ ] **Step 2:** Run
      `node --test scripts/selection-by-milestone.test.mjs bin/package-files.test.ts`.
      Expected: fail.
- [ ] **Step 3: Write the script** as one file without imports from Patchmill,
      so that a project can copy and edit it. Put the sort keys in the comment
      at the top. Compare titles with `localeCompare(other, "en")`.
- [ ] **Step 4:** In the README, add a section that says that `selection/` holds
      Selection hooks, not Shared scripts. In the skill, say that
      `skills.selection` is deprecated, and name the script.
- [ ] **Step 5:** Run `npm ci`, `npm run skills:sync`, `npm run skills:check`,
      and the tests of Step 2. Expected: pass.
- [ ] **Step 6: Commit**
      `feat(init): ship a selection hook that ranks by milestone`

### Task 7: Use the hook in this repository

**Files:**

- Modify: `scripts/roadmap-selection.mjs`, `scripts/roadmap-selection-lib.mjs`,
  `scripts/roadmap-selection-lib.test.mjs`, `patchmill.config.json`,
  `docs/roadmap.md`, `docs/mockups/web/src/data.mjs`,
  `docs/mockups/web/src/queue.js` (comment),
  `docs/mockups/web/run-once-workflow.md`
- Generated: `docs/mockups/web/run-once-workflow.html`
- Delete: `.agents/skills/patchmill-roadmap-selection/`

**Interfaces — produces:** `rankRoadmapIssues(issues)`. It takes the `issues`
array of the hook input and returns `{ issue, reason, group? }[]`.

- [ ] **Step 1: Change the tests** to the hook input format and to the one
      argument. Remove the test for issues that are not in the list, because
      this case cannot occur. Add assertions for the groups `Bugs and retro`,
      `M1: Runner`, and none. Keep every order assertion.
- [ ] **Step 2:** Run `node --test scripts/roadmap-selection-lib.test.mjs`.
      Expected: fail.
- [ ] **Step 3: Implement.** Change the library. Make `roadmap-selection.mjs`
      read stdin and print `{"order": …}`, without `gh`.
- [ ] **Step 4:** In `patchmill.config.json`, add
      `"selectionHook": "scripts/roadmap-selection.mjs"` and remove
      `skills.selection`. Delete the skill. In `docs/roadmap.md`, name the hook
      in place of the skill.
- [ ] **Step 5:** In the mockup, give the ready issues in the hook input format
      (labels as strings, `createdAt`) to the new function, and correct the
      texts that name the skill. Run `node docs/mockups/web/src/build.mjs`. The
      order in Queue must not change.
- [ ] **Step 6: Verify.** Run the test of Step 2. Then run
      `node bin/patchmill.ts run-once --dry-run`. Expected: no deprecation
      warning and no warning about the hook. With two or more eligible issues,
      the output has `Selection: ranking … with scripts/roadmap-selection.mjs.`
      and the reason of the script. With one, the reason is
      `only eligible issue`. With none, the result is `No eligible issue`. When
      fewer than two are eligible, also pipe the input example of the spec into
      `node scripts/roadmap-selection.mjs` and check its order. Run
      `git grep patchmill-roadmap-selection`. Expected: only old specs, plans,
      and mockups, and the documents of this issue.
- [ ] **Step 7: Commit**
      `chore(selection): rank this repository with the selection hook`

### Task 8: Document the hook

**Files:**

- Modify: `site/src/content/docs/getting-started/configuration.md`,
  `site/src/content/docs/guides/skills-configuration.md`,
  `site/src/content/docs/reference/configuration-example.md`,
  `site/src/content/docs/reference/environment-and-config.md`,
  `site/src/content/docs/using-patchmill/run-once.md`,
  `site/src/content/docs/using-patchmill/run.md`, `README.md`

- [ ] **Step 1:** In `configuration.md`, add `## Selection hook` after
      `## Cleanup hook`. It has: the one line that turns on the ready-made
      script, its sort keys, how the script starts, the input and output
      examples of the spec, the time limit, and the failures. It also has a
      complete example of another hook, in 15 lines or fewer, that ranks by one
      label.
- [ ] **Step 2:** Say in the same section that a project gets the script with
      `patchmill init`, and that control-plane mode does not use the hook.
- [ ] **Step 3:** In each other file, name `selectionHook` first and mark
      `skills.selection` as deprecated. Link to the new section.
- [ ] **Step 4: Verify.** Save the example hook and the example input in a
      temporary directory, run the hook, and compare the output. Run
      `npm run lint` and `npm run site:build`. Expected: pass.
- [ ] **Step 5: Commit** `docs: explain the selection hook`

## Before the pull request

- [ ] Run `npm test`, `npm run lint`, `npm run skills:check`,
      `npm run test:web`, and `node scripts/smoke-packed-artifact.mjs`.
- [ ] No dependency changes, so the Nix build is not necessary.
- [ ] If the implementation differs from the design page, update the page.

## Planning review

### 2026-12-29: specification and plan

- **Scope:**
  `docs/specs/2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-design.md`
  and
  `docs/plans/2026-12-29-issue-572-rank-issues-with-a-selection-hook-and-deprecate-plan.md`,
  together.
- **Reviewer:** `reviewer`, model `openai-codex/gpt-6.3-astra` (configured),
  thinking `medium`, fresh context. Base revision
  `974b986b6cf95d50476cfb2c54a3d9f0cda39a49`.
- **Reviewed body SHA-256:** specification
  `8859c76a4180b120ab8d4c1a803f65696a94b3aefca8964c26ec0d7f3dc425a2`, plan
  `36bcbc229ac6fc7ecc304681dc12e8a5fa55384d37cb32add0d946e166ca1c71`.
- **Compared specification:**
  `9001d83ffd2cc46e708690188c8cb3afc04a63f1518c1b6198ca5c2a1bec7188`, in scope.
- **Design page Git object:** `9166293b0254754170b214b569c18bfabbd2b0a9`
- **Survey:** `selectRunIssue` owns eligibility and `rankingInputs` supplies the
  ranking. The split into `issue-order.ts` and `selection-hook.ts` has useful
  depth and needs no new adapter. Control-plane selection is separate. There is
  no ADR conflict.
- **Findings, all accepted:**
  - B1, old local copies can hold a raw milestone: `LocalWorkflowState` drops
    it, with an upgrade test (Task 1).
  - B2, a required `runner` changes the skill interface: only the `deps` of
    `rankingInputs` need it (Task 4).
  - B3, `doctor`: the check list test changes, and an ignored skill no longer
    fails the `skills` check (Task 5).
  - B4, the design page left out the script contract, the ready-made order, and
    the limit of two issues: added.
  - S1, clean the text before the check for an empty reason: specified and
    tested. S2, the dry run depends on live issues: expected results for each
    case. S3, a wrong test count on the page: removed.
- **Open assumption:** control-plane assignments stay oldest first. See the
  specification.
- **Limits:** the reviewer ran no implementation tests and no live dry run. No
  implementation exists yet.
- **Confirmation:** a fresh reviewer, with the same model, checked plan body
  `e370724e7b9453463cd0b78d59e3fea1247bd889d0f7bbcce5643249c78c61e7`. It found
  B1 to B4, S1 and S3 resolved, and no new blocker. It found one error left in
  S2: with one eligible issue, the reason is `only eligible issue`. Accepted:
  Task 7, Step 6 now says this. This one text changed after the confirmation,
  and no reviewer has read it again.
- **Final body SHA-256:** specification
  `9001d83ffd2cc46e708690188c8cb3afc04a63f1518c1b6198ca5c2a1bec7188`, plan
  `551741ac40e6896e3227bfd65b273b3ef97e2b204e2de85b223c65220fd5fd0f`.
- **Outcome:** `ready`
