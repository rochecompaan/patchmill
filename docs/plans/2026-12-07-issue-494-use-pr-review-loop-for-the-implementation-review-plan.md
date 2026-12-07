# Use pr-review-loop for the implementation review Implementation Plan

> **For agentic workers:** Execute this plan inline with the `executing-plans`
> skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implementation publishes a draft pull request, then reviews it with
the Patchmill-shipped `pr-review-loop` in unattended mode. A fix gets a fresh
reviewer when a round remains; otherwise the evidence names it as not reviewed
again. Every report and ruling stays on the pull request.

**Architecture:** A new managed skill `skills/pr-review-loop/` starts from
roche-pi commit `0551b43`. It gets a caller interface, an unattended mode,
trusted recovery, an ID rule, an Agent ruling marker, and Forgejo commands.
`PATCHMILL_SKILLS` installs it. The managed `reviewer` role may write its report
file. `patchmill-implementation` calls the loop in place of its own review and
drops `review-appendix.md`. No kernel workflow code changes.

**Tech Stack:** Markdown skills, TypeScript installer on Node 24, `node:test`.

**Spec:**
[`docs/specs/2026-12-07-issue-494-use-pr-review-loop-for-the-implementation-review-design.md`](../specs/2026-12-07-issue-494-use-pr-review-loop-for-the-implementation-review-design.md)

## Plan inputs

- The spec above, including its `## Visual explanation`.
- Issue #494.
- `GLOSSARY.md` terms: Implementation review, Agent ruling, Review evidence.
- Source skill:
  `git -C /home/roche/projects/pi/roche-pi show 0551b43:skills/pr-review-loop/<file>`.
  The same files are in
  `/home/roche/projects/the-promptorium/.worktrees/pr-review-loop-ux/skills/pr-review-loop/`.
  If neither path exists, stop with `needs-input`.

## Global Constraints

- The marker text is exactly `Agent ruling, awaiting the author:`. The
  unattended section, section 3, and `assets/evidence-template.md` use the same
  text.
- Finding IDs are `R<round>-<number>` only.
- The Result line ends with `Awaiting a ruling: <IDs>.` while any Agent ruling
  is in the evidence, for every outcome.
- Unattended mode never asks the author, never posts questions, and never
  creates issues.
- Triggers: `initial`, `new commits`, `review comments`, `merge with <base>`,
  `CI repair: <check>`.
- Outcomes: `Clean`, `Cap reached`, `Incomplete: <reason>`, with the reasons
  `validation failed on the branch`, `evidence too long`, `time limit`, and
  `no trusted publisher`.
- A new implementation pull request keeps `Refs #N` until the final head has a
  `Clean` or `Cap reached` loop outcome and passing checks.
- Body edits by implementation keep the loop section and the
  `<!-- patchmill-run-cost:start -->` … `<!-- patchmill-run-cost:end -->`
  section.
- A report comment is one comment of at most 60,000 characters. The loop
  shortens a longer report and never splits it. No `part=` marker remains.
- Closing reference rule: before the handoff, no body text matches
  `closesIssue`. After a closing keyword and whitespace, the loop and the worker
  write the `#` of an issue reference as `\#`.
- Each reviewer attempt gets its own report path from
  `mktemp -d "${TMPDIR:-/tmp}/pr-review-loop.XXXXXX"`.
- With a Session cap, the loop keeps a wall-clock deadline itself, with
  `bg_wait` `timeoutMs` and `subagent({ action: "stop", id })`.
- Write skill prose in Simple English (pragmatic mode), as the other Patchmill
  skills do.
- No npm dependency change. No kernel workflow change.

## Review Focus

1. A restart after `Closes #N` is written but before the final head is reviewed:
   the kernel treats the pull request as a Review wait. Task 4 must write
   `Closes #N` only in the final body step, after the loop and the checks agree
   on one head.
2. A comment by another person that carries a report marker: the loop must not
   treat it as review state. Task 2 step 3 limits recovery to trusted authors
   and stops on two records for one round.
3. The Cap warning during a round, or no Session cap at all: no unvalidated
   push, evidence with `Incomplete: time limit`, and only the round cap when
   there is no cap. Task 2 step 4 covers both cases.
4. A Forgejo body that is large or starts with `[` or `{`: the loop must send it
   as a JSON payload made by `jq`, never as a command-line field. Task 2 step 7
   writes this rule into `references/hosts.md`.
5. The marker text drifts between the three places that use it, so a later
   interactive run misses open Agent rulings. Task 2 step 9 checks it with `rg`.
6. A finding that quotes `Closes #N` in the evidence: the kernel must not see a
   Review wait before the handoff. Task 2 step 5 adds the escaping rule, and
   Task 4 step 4 checks it against `closesIssue`.
7. A reviewer that waits for a supervisor reply past the deadline: its run
   timeout does not count that time. Task 2 step 4 makes the loop stop it at the
   deadline and read only that attempt's report file.
8. A GitHub App installation token: `gh api user` fails. Task 2 step 3 takes the
   trusted authors from the pull request author and the configuration.

---

### Task 1: Ship the loop in the skill pack

**Files:**

- Create: `skills/pr-review-loop/` (the seven files of `0551b43`, formatted)
- Create: `skills/pr-review-loop/references/hosts.md` (heading only; Task 2
  fills it)
- Modify: `src/cli/commands/init/skill-installer.ts` (`PATCHMILL_SKILLS`)
- Modify: `src/cli/commands/init/skill-installer.test.ts`
- Modify: `bin/package-files.test.ts`
- Modify: `.markdownlint-cli2.jsonc`
- Modify: `THIRD_PARTY_NOTICES.md`

**Interfaces:**

- Produces: `PATCHMILL_SKILLS` includes `"pr-review-loop"`, after
  `"patchmill-implementation"`. Installed path: `<skillDir>/pr-review-loop/`.

- [ ] **Step 1: Write the failing tests**

  In `skill-installer.test.ts`, add these to the list of paths that the test
  `stat`s after installation (the list under "Planning stops when a required
  sibling…"): `pr-review-loop/SKILL.md`, `pr-review-loop/README.md`,
  `pr-review-loop/references/reviewer-prompt.md`,
  `pr-review-loop/references/review-criteria.md`,
  `pr-review-loop/references/agent-notes.md`,
  `pr-review-loop/references/hosts.md`,
  `pr-review-loop/assets/evidence-template.md`,
  `pr-review-loop/assets/pr-review-guidance.md`.

  In `bin/package-files.test.ts`, add the same eight paths to the list that
  asserts `files.has(\`skills/${path}\`)`.

- [ ] **Step 2: Run them and see them fail**

  Run:
  `node --test src/cli/commands/init/skill-installer.test.ts bin/package-files.test.ts`
  Expected: FAIL with `ENOENT` for `pr-review-loop/SKILL.md`, and a false
  `skills/pr-review-loop/SKILL.md` assertion.

- [ ] **Step 3: Copy, format, and register the skill**

  Copy the seven files of `0551b43` into `skills/pr-review-loop/` with
  `git show`. Create `references/hosts.md` with only `# Host commands`. Run
  `npx prettier --write skills/pr-review-loop`. Add `"details"` and `"summary"`
  to `MD033.allowed_elements` in `.markdownlint-cli2.jsonc`. Fix the remaining
  Markdown lint errors by hand: blank lines around headings and lists in
  `references/reviewer-prompt.md`, and the bare Superpowers URL as `<…>`. Do not
  change the meaning of any text. Add `"pr-review-loop"` to `PATCHMILL_SKILLS`.

  In `THIRD_PARTY_NOTICES.md`, add a section "pr-review-loop reviewer prompt":
  `skills/pr-review-loop/references/reviewer-prompt.md` adapts the Superpowers
  `requesting-code-review/code-reviewer.md` template, MIT License, with the
  license text in the file. Name the installed path
  `.patchmill/skills/pr-review-loop/references/reviewer-prompt.md`.

- [ ] **Step 4: Run the tests and the lint, and see them pass**

  Run the command of step 2. Expected: PASS. Run `npm run lint`. Expected:
  exit 0.

- [ ] **Step 5: Commit**

  `feat(skills): ship pr-review-loop in the skill pack`

### Task 2: Add the caller interface, unattended mode, and host commands

**Files:**

- Modify: `skills/pr-review-loop/SKILL.md`
- Modify: `skills/pr-review-loop/assets/evidence-template.md`
- Modify: `skills/pr-review-loop/references/hosts.md`
- Modify: `skills/pr-review-loop/references/agent-notes.md`
- Modify: `skills/pr-review-loop/references/reviewer-prompt.md`
- Modify: `skills/pr-review-loop/README.md`

**Interfaces:**

- Consumes: the files of Task 1.
- Produces: the sections `## Caller facts` and `## 12. Unattended mode`. Caller
  facts: pull request, trigger, requirements, review scope, reviewer rules, and
  (unattended) limit. The loop returns: outcome, evidence head, fixes that no
  fresh reviewer saw, open Agent rulings.

- [ ] **Step 1: Add the caller facts**

  Add `## Caller facts` before section 1, with spec section 1: each fact, what
  it replaces, and what the loop returns. Section 1 uses the given pull request
  number when there is one. Section 2 puts the given requirements first in
  `{{REQUIREMENTS}}`. In `reviewer-prompt.md`, "What to review" says that a
  caller's review scope replaces the two whole-branch commands. In
  `agent-notes.md` "Pi", say that caller reviewer rules (such as `async: true`
  with `bg_wait`) replace the foreground advice.

- [ ] **Step 2: Add the ID rule**

  In "Terms", replace the Finding ID line with spec section 5: reviewer issues
  use the reviewer's number; "Declined to judge" items take the next numbers
  after the round's highest issue number, in report order; no other form, such
  as `R1-N1`; a repeat gets no new ID and is named in the round's Findings cell,
  such as `4 (repeats R1-3)`. Make section 4 step 5 refer to this rule.

- [ ] **Step 3: Add trusted recovery and Agent rulings to section 3**

  Add spec section 3: define a trusted report comment once. It is on the same
  pull request. Its author is the pull request author, the host account (from
  `gh api user` or `tea api /user`), a name in `host.trustedAuthors`, or, on
  GitHub only, `host.login`. On Forgejo, `host.login` is a `tea` profile name
  and never a trusted author. Post each report comment in two steps (spec
  section 3): post it without the marker line, check that the returned
  `user.login` is a trusted author by this same rule, and only then edit the
  same comment to add the marker. When the author is not trusted, leave the
  comment without a marker and stop with `Incomplete: no trusted publisher`.
  Walk through two restarts: one after a post by an untrusted bot, and one after
  the trusted authors change to include that bot. In both, the comment has no
  marker, so recovery never imports it. Its first line is a well-formed marker
  without `part=`, and its report has the required sections. Use this one rule
  in section 3 recovery and in section 9 step 1 (report comments that already
  exist). Two trusted comments for one run and round stop the run. Add the
  comment author to the list command.

  Add spec section 4: a row whose last cell starts with
  `Agent ruling, awaiting the author:` is an open ruling. An interactive run
  asks about open rulings right after section 3, before round 1 validation.
  Confirm removes the prefix and keeps the reason. A change keeps the ID; a
  change to a fix moves the row to Fixed. An unattended run keeps such rows as
  they are.

- [ ] **Step 4: Write section 12, "Unattended mode"**

  Content, from spec sections 2 and 11:
  - when it applies, and the limit fact it needs;
  - one table that maps each ask or wait point (sections 1, 2, 3, 4 step 2, 4
    steps 5–6, 7, 9 step 5, 10, 11) to its unattended behavior, with the exact
    outcomes of the Global Constraints;
  - the ruling rules, with the marker text and "cost if wrong";
  - the limit rules of spec section 2: the round cap; no deadline means only the
    round cap; with a deadline, check it with `date`, start no reviewer that
    cannot get 10 minutes, give each reviewer a run timeout that ends at the
    deadline, wait with `bg_wait({ id, timeoutMs })` that ends at the deadline;
    on each early return (such as a supervisor request), check the reviewer's
    state and the clock, answer, and wait again for the time that remains; only
    at the deadline or on a cap signal, stop a reviewer that still runs with
    `subagent({ action: "stop", id })`; wait until a final state or 2 minutes,
    which is only the cutoff for using the file; then read that attempt's file,
    which counts only with the completion marker; start no replacement while a
    stopped reviewer is active; after the evidence is written, keep waiting for
    each stopped reviewer to reach a final state before returning; at the
    deadline, the Cap warning, or the pi-subagents checkpoint, start no new
    reviewer or fix, push only validated work, and write
    `Incomplete: time limit`. Say why the run timeout alone is not enough;
  - the model rule: with no model rules, the most capable available model of
    each family; a reviewer override gives one family.

  Add one line to "Rules that always apply" that names section 12 as the only
  exception to the approval rules. Add one line to "Ask the author for rulings"
  that unattended mode sends no ruling requests.

- [ ] **Step 5: Change the report comments and the report file**

  In section 9 step 2, remove the split into parts and the `part=<n>` marker.
  Add spec section 6: the whole comment is at most 60,000 characters; when it
  would be longer, the loop agent shortens the report, keeps every finding and
  "Declined to judge" item with its ID, severity, location, and reason, removes
  quoted code, long output, and repeated text first, and adds the line
  `Shortened by pr-review-loop to fit the comment limit.`

  Add the closing reference rule of spec section 10 step 8 to "Rules that always
  apply": for all text that the loop writes to the body and to report comments,
  after a closing keyword and whitespace, write the `#` of `#N` or
  `owner/repo#N` as `\#`.

  In section 5, replace the fixed report path with spec section 7: run
  `mktemp -d "${TMPDIR:-/tmp}/pr-review-loop.XXXXXX"` for each reviewer attempt,
  and name `<dir>/report.md`. Read only that attempt's file. It counts only when
  its last line is `<!-- pr-review-loop:report-complete -->` and it has the
  required sections; remove the marker before posting. In
  `references/reviewer-prompt.md`, tell the reviewer to write the report file
  with `bash` as it goes, to write the completion marker as the last line only
  when the whole report is written, and to keep the report under 50,000
  characters. In `references/agent-notes.md`, make the timeout advice match.

- [ ] **Step 6: Update the evidence template**

  In `assets/evidence-template.md`:
  - `{{OUTCOME}}`: `Awaiting a ruling: <IDs>.` applies to every outcome while an
    Agent ruling is in the evidence.
  - Add `{{AGENT_RULING}}` to "For you to check":
    `<ID> agent ruling: <ruling>. <reason>. Cost if wrong: <cost>.`
  - `{{REASON}}`, `{{FOLLOW_UP}}`, and `{{FIX}}`: an Agent ruling starts with
    `Agent ruling, awaiting the author:`.
  - `{{FINDING_COUNT}}`: may name repeats, such as `4 (repeats R1-3)`.

- [ ] **Step 7: Fill in the host commands**

  Write `references/hosts.md` with the table of spec section 8: find the pull
  request of a branch
  (`gh api --paginate -X GET 'repos/{owner}/{repo}/pulls' -f state=open -f head=<head owner>:<branch>`,
  so `-f` encodes the branch, and the paged `tea api` list until a page is
  empty, both filtered by head branch and head repository; stop on none or more
  than one; never `gh pr list` with its default limit), read the pull request,
  linked issues, read an issue, the host account (`gh api user --jq .login` or
  `tea api /user`, with the fallback of spec section 3), list report comments
  with authors (all pages), post a report comment and get its id, author, and
  URL (`gh api -X POST …/issues/<n>/comments -F body=@<file>`, not
  `gh pr comment`), add the marker to that comment
  (`gh api -X PATCH …/issues/comments/<id> -F body=@<file>`), write the body,
  and create a follow-up issue. Each Forgejo command adds `--login <host.login>`
  when configured and `--repo <owner>/<repo>`. State the `jq` payload rule. In
  `SKILL.md` section 9 step 2, replace the inline `gh pr comment` with the
  two-step post of spec section 3, and point to `references/hosts.md` for the
  commands. Then `rg -n "gh pr comment" skills/pr-review-loop` finds only the
  line in `references/hosts.md` that says the loop does not use it. In
  `SKILL.md`, name `references/hosts.md` in "Files that come with this skill"
  and once in section 1.

- [ ] **Step 8: Update the README**

  In "Install", say that Patchmill installs the skill with `patchmill init`. In
  "Sources", name roche-pi commit `0551b43`.

- [ ] **Step 9: Check the prose**

  Run: `rg -n "Agent ruling, awaiting the author:" skills/pr-review-loop`
  Expected: matches in `SKILL.md` (sections 3 and 12) and
  `assets/evidence-template.md`, with the same text.

  Run: `rg -n "R[0-9]+-N[0-9]|gh issue create" skills/pr-review-loop` Expected:
  `gh issue create` only in section 10 and `references/hosts.md`. `R1-N1`
  appears only once, in the ID rule that forbids it. No other `R<n>-N<n>`.

  Run: `rg -n "part=|r<round>-report" skills/pr-review-loop` Expected: only the
  section 3 line that says a `part=` comment is not trusted. The fixed
  `-r<round>-report.md` path is gone. (The `.stat` and `.diff` examples in
  `references/agent-notes.md` stay.)

  Walk through the report file rules of sections 5 and 12 for these three cases,
  and confirm that the text gives the stated result:
  - An earlier attempt left a complete report in its own directory; the current
    attempt timed out with no file. Result: no usable report. The earlier file
    is never read.
  - The current attempt was stopped and left a partial file. Result: no usable
    report.
  - The current attempt was stopped and left a file with every required heading
    but no completion marker. Result: no usable report.
  - The current attempt was stopped and left a file that ends with the
    completion marker. Result: that report is the round's report, and the loop
    still waits for the reviewer to end before it returns.

  Run: `rg -n "host.login" skills/pr-review-loop` Expected: each line that makes
  `host.login` a trusted author says GitHub only.

  Read section 12 against the table in spec section 2. Each row has text.

  Run: `npm run lint`. Expected: exit 0.

- [ ] **Step 10: Commit**

  `feat(skills): add unattended mode to pr-review-loop`

### Task 3: Let the reviewer write its report file

**Files:**

- Modify: `src/cli/commands/init/agent-dir.ts` (`REVIEWER_TEMPLATE`)

- [ ] **Step 1: Add the limit**

  In "Tool and safety limits", after "Do not edit files, install packages, or
  authenticate.", add: "You may write, with bash, the one report file that the
  brief names, when that path is in the system temporary directory and outside
  the repository. Write nothing else." The role keeps its tools; it has no
  `write` tool.

- [ ] **Step 2: Run the existing tests**

  Run:
  `node --test src/cli/commands/init/agent-dir.test.ts src/cli/commands/doctor/reviewer-role.test.ts src/kernel/phase-prompt.test.ts`
  Expected: PASS. Do not add a test that asserts the new text.

- [ ] **Step 3: Commit**

  `feat(init): let the reviewer write its report file`

### Task 4: Restructure the implementation skill around the loop

**Files:**

- Modify: `skills/patchmill-implementation/SKILL.md`
- Delete: `skills/patchmill-implementation/review-appendix.md`
- Modify: `skills/patchmill-frontend-review/SKILL.md`
- Modify: `src/cli/commands/init/skill-installer.test.ts`
- Modify: `bin/package-files.test.ts`
- Modify: `THIRD_PARTY_NOTICES.md` (Superpowers wrapper list)

**Interfaces:**

- Consumes: `../pr-review-loop/SKILL.md` caller facts and section 12.

- [ ] **Step 1: Write the failing tests**

  Installer test: assert that `patchmill-implementation/review-appendix.md` is
  not in `manifest.files` and that `stat` of it fails with `ENOENT`. Package
  test: `files.has("skills/patchmill-implementation/review-appendix.md")` is
  `false`.

- [ ] **Step 2: Run them and see them fail**

  Run the command of Task 1 step 2. Expected: FAIL on the two new assertions.

- [ ] **Step 3: Delete the appendix and rewrite the skills**

  Delete `review-appendix.md`. Rewrite `patchmill-implementation/SKILL.md` to
  follow spec section 10, steps 1–8:
  - "Execute and review": skip the final whole-branch review of
    `executing-plans` and `subagent-driven-development`, and
    `finishing-a-development-branch`.
  - Replace "Independent review" with "Publish the draft" (keeps `Refs #N`) and
    "Review loop" (the caller facts, the reviewer rules, and `Incomplete` gives
    `needs-input` with `Refs #N` and the draft kept). The limit fact: run `date`
    as the first action of the session; the deadline is that time plus the
    envelope's Time limit, less 5 minutes.
  - "Frontend review": before the loop, on the pushed head; repairs pushed
    first, with the skill's existing repeat rule. Spec step 5 after every loop
    run, including conflict and CI repair runs: refresh and push the visual
    evidence, a first pass that may repair, a second pass that only approves;
    any head move after the loop's evidence head (also evidence-only commits)
    gets one more loop run; `needs-input` if the second pass fails, the extra
    run ends `Incomplete`, or it changes frontend files.
  - "Merge conflicts": a Conflict resolution runs one loop run with trigger
    `merge with <base>` and the scope of spec step 6.
  - "Pull request checks": each repair pass that pushes a change runs one loop
    run with trigger `CI repair: <check>` and the scope of spec step 7; the
    two-pass limit stays.
  - "Pull request body" and "Ready": the conditions and body rule of spec step
    8; `Closes #N` is written only there; the worker's summary follows the
    closing reference rule; an already ready pull request stays ready and keeps
    its closing reference.
  - One line: an agent in a chat with the maintainer runs the loop in its
    interactive mode.
  - Keep "Wait for your own subagents" and "Final result" as they are, except
    that `done` names the loop in place of "the independent review and its fix
    pass".

  In `patchmill-frontend-review/SKILL.md`, change repair step 3, the repeat rule
  (after a loop run, the caller's bound applies), and the last paragraph, as the
  end of spec section 10 says.

  In `THIRD_PARTY_NOTICES.md`, change the wrapper line so that
  `patchmill-implementation` references `executing-plans` and
  `subagent-driven-development` only.

- [ ] **Step 4: Run the tests and checks**

  Run the command of Task 1 step 2. Expected: PASS.

  Run:
  `rg -n "review-appendix|code-reviewer.md|review-package" skills/patchmill-implementation skills/patchmill-frontend-review`
  Expected: no output. Run: `rg -n "review-appendix" THIRD_PARTY_NOTICES.md`
  Expected: no output. (`THIRD_PARTY_NOTICES.md` names `code-reviewer.md` for
  the loop's reviewer prompt, so that name stays.)

  Run this direct check of the closing reference rule:
  `node --input-type=module -e 'import { closesIssue } from "./src/kernel/verify.ts"; const r = { owner: "o", repo: "r" }; const e = "Refs #7\n<!-- pr-review-loop:start -->\nR1-2: the body says Closes \\#7 too early\n<!-- pr-review-loop:end -->"; console.log(closesIssue(e, 7, r), closesIssue("Closes #7\n" + e, 7, r));'`
  Expected: `false true`.

  Run:
  `rg -n "patchmill-run-cost|pr-review-loop:start|Closes #" skills/patchmill-implementation/SKILL.md`
  Expected: both marker pairs and `Closes #N` appear only in the final body
  step.

  Run: `npm run lint`. Expected: exit 0.

- [ ] **Step 5: Commit**

  `feat(skills): review implementation with pr-review-loop`

### Task 5: Update the docs and the installed copy

**Files:**

- Modify: `site/src/content/docs/reference/skills-workflow.md` (implementation
  diagram)
- Modify: `site/src/content/docs/guides/skills-configuration.md` (skill list and
  review paragraphs)
- Modify: `.patchmill/skills/` (by `patchmill skills update` only)

- [ ] **Step 1: Update the docs**

  In the diagram, replace nodes `I` and `J` with "Publish draft PR", then the
  frontend review, then "pr-review-loop, unattended mode", then the frontend
  gate after the loop, then the checks and the ready handoff. After the edits,
  run: `rg -n "review-appendix|code-reviewer.md|review-package" site` Expected:
  no output. Add `pr-review-loop` to the skill list in
  `skills-configuration.md`. Replace the paragraph that describes
  `code-reviewer.md` and `review-appendix.md` with the loop: rounds, fresh
  reviewers, report comments, Review evidence, and Agent rulings that wait for
  the maintainer. Replace "The pull request body records rulings…" with the body
  rule of spec step 8. Update the frontend review paragraph to the new order.

- [ ] **Step 2: Refresh the installed copy**

  Run:
  `node --input-type=module -e 'import { main } from "./src/cli/commands/skills/main.ts"; process.exitCode = await main(["update"], { repoRoot: process.cwd(), packageRoot: process.cwd() });'`
  Expected: a `Skills:` line that reports written files and 1 removed.
  `ls .patchmill/skills/pr-review-loop/references` lists four files.
  `.patchmill/skills/patchmill-implementation/review-appendix.md` does not
  exist.

- [ ] **Step 3: Run the full verification**

  Run: `npm test`. Expected: all tests pass. Run: `npm run lint`. Expected:
  exit 0. Run: `npm run site:build`. Expected: exit 0.

- [ ] **Step 4: Commit**

  `docs(skills): describe the pr-review-loop implementation review`

## Verification

The spec's Verification table maps each acceptance criterion to a check. Tasks 1
and 4 add the installer and package assertions. Tasks 2 and 4 have the `rg` and
reading checks. Task 3 runs the reviewer role tests. Task 5 runs `npm test`,
`npm run lint`, and `npm run site:build`. No npm dependency changes, so the Nix
build does not need to run.

## Visual explanation

Tasks 1 to 2 and 4 to 5 run in order, because each uses the files of the task
before it. Task 3 is independent and can run at any point before Task 5.

```mermaid
flowchart LR
    T1[Task 1: ship, format, register, packaging tests] --> T2[Task 2: caller facts, unattended mode, recovery, IDs, hosts]
    T2 --> T4[Task 4: implementation and frontend skills, appendix removed]
    T3[Task 3: reviewer may write its report file] --> T5
    T4 --> T5[Task 5: docs, skills update, full verification]
```

```text
skills/
├── pr-review-loop/            # Task 1 copies, Task 2 changes
│   ├── SKILL.md               # caller facts, section 3 rules, section 12
│   ├── references/hosts.md    # GitHub and Forgejo commands
│   └── assets/evidence-template.md  # Agent ruling marker
├── patchmill-frontend-review/SKILL.md  # Task 4: repairs go to the loop
└── patchmill-implementation/  # Task 4
    ├── SKILL.md               # draft PR first, loop, Closes #N last
    └── review-appendix.md     # deleted
src/cli/commands/init/agent-dir.ts  # Task 3: report file limit
```
