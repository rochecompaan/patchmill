# Use pr-review-loop for the implementation review

Issue: [#494](https://github.com/rochecompaan/patchmill/issues/494)

## Intent

The implementation phase must leave a pull request that a human reviewer can
trust and continue from. A fix goes to a fresh reviewer in the next round when a
round remains. When no round remains, the evidence names the fixes that no fresh
reviewer saw. Each full review report stays on the pull request. Each ruling
that an agent makes is easy to find and confirm. A later interactive review
continues from the earlier rounds, and does not start from nothing.

The `pr-review-loop` skill already does this for an author who is present. This
change adds an unattended mode to the loop, ships the loop in the Patchmill
skill pack, and makes `patchmill-implementation` use it as its only review.

## Current behavior

- `skills/patchmill-implementation/SKILL.md`, section "Independent review",
  starts one fresh `reviewer`. The task is the upstream
  `requesting-code-review/code-reviewer.md` template, plus
  `skills/patchmill-implementation/review-appendix.md`, plus the
  `review-package` output. The agent makes one fix pass and defers Minor
  findings. No fresh reviewer sees the fixes.
- The frontend review runs after that fix pass. Its step 3 sends production-code
  repairs to "the implementation skill's normal review rule"
  (`skills/patchmill-frontend-review/SKILL.md`, "Result and repair contract").
  The draft pull request is created only at "Commit and publish", after both
  reviews.
- The pull request body holds a summary: rulings, deferred Minor findings,
  validation results, the frontend decision, and the reviewer's "Human Reviewer
  Callouts" section. The full report is not kept.
- Pull request check repairs that change production code get a fresh `reviewer`
  pass on the repair range. A Conflict resolution gets a review of
  `git show --remerge-diff <merge commit>` and the conflicted files.
- `executing-plans` has its own "Final Review" section, which starts the same
  `code-reviewer.md` review. The implementation skill skips only
  `finishing-a-development-branch` today.
- The closing reference is a workflow signal. The Draft handoff fact says to add
  it "after the checks pass" (`src/kernel/envelope.ts`, `HANDOFF`). An open pull
  request whose body closes the issue is a Review wait
  (`src/kernel/review-wait.ts`, `isReviewWait`). An Interactive Issue run that
  restarts on such a pull request goes to the Review wait and does not resume
  implementation (`src/kernel/run-once.ts`).
- The Session cap (`pi.timeoutMinutes`) is optional and off by default. A capped
  session above 5 minutes gets the Time limit fact and a Cap warning 5 minutes
  before the end. The first spawn of a Console worker gets the pi-subagents
  checkpoint instead (`GLOSSARY.md`, Cap warning).
- The managed `reviewer` role has `read, grep, find, ls, bash` and says "Do not
  edit files" (`src/cli/commands/init/agent-dir.ts`, `REVIEWER_TEMPLATE`).
  `patchmill init` rewrites the managed role when it differs.
- `src/cli/commands/init/skill-installer.ts` copies each name in
  `PATCHMILL_SKILLS` from the package `skills/` directory. It writes
  `patchmill-skill-pack.json` with a SHA-256 for each file.
  `patchmill skills update` refreshes the installed copy and removes managed
  files that the pack no longer has. This repository commits its installed copy
  in `.patchmill/skills/`.
- The current `pr-review-loop` exists outside Patchmill. Its newest copy is
  roche-pi commit `0551b43` ("improve pr-review-loop rulings and recovery"),
  which is the same as the-promptorium `pr-review-loop-ux` worktree. It uses
  only `gh` commands. It asks the author for every decline, deferral, Minor fix,
  and "Declined to judge" ruling, and for models when the project has none. Its
  reviewer prompt tells the reviewer to write a report file as it goes. Its
  files fail this repository's Prettier and Markdown lint checks.
- The kernel writes its own run-cost section into the pull request body, between
  `<!-- patchmill-run-cost:start -->` and `<!-- patchmill-run-cost:end -->`
  (`src/kernel/pr-cost.ts`). Body edits must keep it.

## Decisions

The maintainer made these decisions during planning:

1. **Source.** Patchmill owns its copy at `skills/pr-review-loop/`. The copy
   starts from roche-pi `0551b43`. Unattended mode is added in Patchmill. The
   maintainer ports it back to the-promptorium separately. The skill README
   records the source commit.
2. **Hosts.** The loop works on GitHub and Forgejo. A new `references/hosts.md`
   gives the commands for each host step.
3. **Cost limit.** In unattended mode, the caller states a limit: the round cap
   of three and the Session cap when there is one. There is no token or money
   budget.
4. **Interactive Issue runs.** The implementation worker always runs the loop in
   unattended mode, also in an Interactive Issue run. During the Review wait,
   the maintainer or the Console can run the loop in its interactive mode on the
   same pull request.
5. **Report size.** Each report comment has a hard size limit. The loop agent
   shortens a report that is too long, so it fits in one comment. The loop never
   splits a report into parts.

## Behavior after the change

### 1. The loop's caller interface

The loop is one module with a small interface. The caller gives facts and gets
an outcome back. The loop hides round and run numbering, ID assignment, recovery
from report comments, rulings, and the evidence format. The caller never parses
the evidence tables.

A caller can give these facts in either mode:

- **Pull request:** the number and URL. The implementation worker always gives
  them. Without them, the loop finds the pull request of the current branch, as
  `references/hosts.md` says, and stops when it finds none or more than one.
- **Trigger:** `initial`, `new commits`, `review comments`, `merge with <base>`,
  or `CI repair: <check>`.
- **Requirements:** the issue, spec, and plan to review against, and extra
  inputs. These go into `{{REQUIREMENTS}}` before anything that the loop finds
  through the pull request body or linked issues.
- **Review scope:** commands that show the reviewed change, in place of the
  whole-branch commands under "What to review" in `reviewer-prompt.md`. The
  scope always runs up to the round's reviewed commit, so a later round also
  sees the fixes of earlier rounds. The Rounds table trigger names the scope.
- **Reviewer rules:** how to start and wait for reviewers. They replace the
  matching advice in `references/agent-notes.md`.
- **Limit (unattended mode only):** the round cap, and the deadline when there
  is a Session cap. The deadline is a wall-clock time, 5 minutes before the
  Session cap ends.

The loop returns: the outcome (`Clean`, `Cap reached`, or
`Incomplete: <reason>`), the evidence head, the fixes that no fresh reviewer
saw, and the open Agent rulings.

### 2. The loop gets an unattended mode

`skills/pr-review-loop/SKILL.md` gets a section "Unattended mode". It applies
when the caller says that no author is present. The caller must also give the
limit: at most three rounds, and the Session cap when there is one.

In unattended mode, the loop changes each place where it asks or waits for the
author:

| Step in the normal loop                                            | Unattended behavior                                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Section 1 or 3 stop: no PR, dirty tree, head mismatch, bad markers | Stop and return the reason. Do not edit the PR.                                                                     |
| Section 2: validation commands are unclear                         | Use `AGENTS.md`, project docs, and CI workflows. Record each unknown as `not run` with the reason. Do not ask.      |
| Section 2: no models and no model rules                            | Use the most capable available model of each available model family. Do not ask.                                    |
| Section 3: a trusted report comment has no rounds row              | Treat its findings as earlier findings with no ruling. Make an Agent ruling on each. Do not reuse its round number. |
| Section 4 step 2: round 1 validation fails on the branch           | Stop early with `Incomplete: validation failed on the branch`.                                                      |
| Section 4 steps 5 and 6: rulings and round messages                | Make an Agent ruling on each item. Send no round message.                                                           |
| Section 7: tell the author the run is done                         | Return the outcome to the caller.                                                                                   |
| Section 9 step 5: body too long                                    | Stop with `Incomplete: evidence too long`. Return the evidence section to the caller.                               |
| Section 10: follow-up issues                                       | Skip it. Never create issues.                                                                                       |
| Section 11: tell the author what happened                          | Return the reason and the next step to the caller.                                                                  |

Rules for unattended rulings:

- Fix accepted Critical and Important findings as usual. Fix correctness
  findings first, each with a test that fails and then passes. Fix structural
  findings next, proven by a green suite.
- Defer every Minor finding.
- The agent rules on every other item: each decline, deferral, and "Declined to
  judge" item. A decline cites a line, fact, or requirement. Each Agent ruling
  states its cost if wrong.
- An **Agent ruling** is any ruling that the interactive loop would ask the
  author to approve. The agent applies it, and it waits for the author's ruling.
- Each Agent ruling gets its normal row in the Fixed, Declined, or Deferred
  table. The last cell of the row starts with the exact text
  `Agent ruling, awaiting the author:`, then the reason and the cost if wrong.
- The Result line ends with `Awaiting a ruling: <IDs>.` for every outcome, not
  only for `In progress`, while any Agent ruling is in the evidence.
- "For you to check" has one line for each Agent ruling, with its ID, the
  ruling, the reason, and the cost if wrong.
- Never post questions or discussion on the pull request or the issue. The only
  comments stay the round reports.

Limit rules:

- The three-round cap stays as it is.
- Without a deadline, the round cap is the only limit.
- With a deadline, the loop checks the clock (`date`) against it. The
  pi-subagents run timeout does not count time that a reviewer waits for a
  supervisor reply, so the run timeout alone cannot keep the deadline. The loop
  therefore keeps the deadline itself:
  - A reviewer that cannot get 10 minutes before the deadline is not started.
    The loop stops with `Incomplete: time limit`.
  - A reviewer starts with a run timeout that ends at the deadline.
  - The loop waits with `bg_wait({ id, timeoutMs })`, where `timeoutMs` ends at
    the deadline. `bg_wait` can return early, for example for a supervisor
    request. On each return, the loop checks the reviewer's state and the clock.
    When the reviewer is done, the loop uses its result. When it is an early
    return, the loop answers the request as the caller's reviewer rules say, and
    waits again for the time that remains.
  - Only at the deadline, or on a cap signal, does the loop stop a reviewer that
    still runs, with `subagent({ action: "stop", id })`. A stop is a request,
    not proof that the reviewer ended.
  - After the stop, the loop waits with `bg_wait({ id, timeoutMs })` until the
    reviewer reaches a final state or 2 minutes pass. It handles early returns
    as above. The 2 minutes are only the cutoff for using the report file. At
    the cutoff, the loop reads only that attempt's file, as section 7 says. The
    file counts only when it ends with the completion marker, so a partial file
    never counts, even when the reviewer still runs.
  - The loop starts no replacement reviewer while a stopped reviewer is active.
    After it writes the evidence, the loop keeps waiting for each stopped
    reviewer to reach a final state, and handles early returns as above. Only
    then does it return to the caller. The caller gives no final result while it
    knows that a reviewer is active. A hard timeout of the session can still end
    this wait.
- At the deadline, or when the Cap warning or the pi-subagents checkpoint comes,
  the loop starts no new reviewer and no new fix. It stops any running reviewer
  as above. It pushes only work that passed validation. It writes the evidence
  with outcome `Incomplete: time limit`, and returns. This is a best-effort
  handoff. A hard timeout can still end the session before the evidence is
  written. The next run then recovers from the report comments and the
  `In progress` evidence.

### 3. Recovery reads only trusted records

A **trusted report comment** meets all of these conditions:

- It is on the same pull request.
- Its author is a trusted author. The trusted authors are:
  - the pull request author;
  - the host account that runs the loop: the login from `gh api user` or
    `tea api /user`;
  - `host.trustedAuthors` from the Patchmill configuration;
  - on GitHub only, `host.login` from the configuration. On Forgejo,
    `host.login` is a `tea` profile name, not a user name, so it is never a
    trusted author. This is the same rule as `trustedAuthors` in
    `src/config/config.ts`.

  A GitHub App installation token has no user account, so `gh api user` fails
  (`src/host/github-gh.ts`, `checkCli`). The loop cannot then learn the login
  that its comments will have before it posts. So the loop posts each report
  comment in two steps, on every host:
  1. It posts the comment without the marker line. The post command returns the
     new comment as JSON, with its `id`, `user.login`, and `html_url` (section
     8). A comment without a marker is never a report comment, so no run can
     recover it.
  2. When `user.login` is a trusted author by the rule above, the loop edits the
     same comment to put the marker on line 1. Only then is it a trusted report
     comment.
  3. Otherwise, the loop leaves the comment without a marker, posts nothing
     more, and stops: unattended mode returns
     `Incomplete: no trusted publisher`, and interactive mode tells the author.
     A later run never imports that comment, even when the trusted authors
     change, because it has no marker.

  An interruption between steps 1 and 2 leaves a comment without a marker. The
  next run does not see it as a report, and posts the report again.

  With an App token, the maintainer names the bot login in
  `host.trustedAuthors`, or on GitHub in `host.login`, as the Patchmill
  configuration docs already say for trusted comment authors.

- Its first line is a well-formed
  `<!-- pr-review-loop:report run=<n> round=<n> -->` marker, and its report has
  the sections that section 4 step 4 requires.

The loop uses this one rule in two places. Section 3 ("Read the existing
evidence") recovers rounds only from trusted report comments. Section 9 step 1
(the check for report comments that already exist) also counts only trusted
report comments. So an untrusted comment with a marker cannot stop the real
report from being posted.

Other comments are discussion. They are never review state. A comment with a
`part=<n>` marker, from an older version of the loop, is not a trusted report
comment. The Rounds table still keeps its round number from reuse. When two
trusted report comments have the same run and round, the loop stops: unattended
mode returns the reason, and interactive mode asks the author.

### 4. Rulings continue in a later interactive run

Section 3 gets one more rule. A row whose last cell starts with
`Agent ruling, awaiting the author:` is an open ruling.

- An interactive run asks about every open ruling right after section 3, before
  round 1 validation. A run that stops early still asks first. The questions use
  the normal ruling format.
- When the author confirms an Agent ruling, remove the prefix and keep the
  reason.
- When the author changes it, update the row and keep the ID. A change to a fix
  moves the row to the Fixed table with the same ID and the fix commit.
- The new run continues the run number and round numbers, as section 3 already
  says.

An interactive run never makes Agent rulings. An unattended run that finds open
Agent rulings keeps them as they are.

### 5. Finding IDs

The loop states the ID rule in one place and applies it to every item in the
evidence:

- A reviewer issue gets `R<round>-<number>`, where the number is the reviewer's
  issue number.
- "Declined to judge" items get the next numbers after the highest issue number
  of that round, in the order that the report lists them.
- IDs have no other form. Never add letters or other parts, such as `R1-N1`.
- An item that repeats an earlier declined or `Not graded` item without new
  evidence gets no new ID and no row. The round's Findings cell in the Rounds
  table names it by its earlier ID, for example `4 (repeats R1-3)`.

### 6. Report comments

Each round's full report is one collapsed comment, linked from the Rounds table.
The loop never splits a report. The maintainer chose a hard size limit in place
of the split.

- The whole comment, with the marker, the attribution line, and the `details`
  wrapper, is at most 60,000 characters. This is below the GitHub limit of
  65,536 characters. The loop uses the same limit on Forgejo.
- The reviewer prompt tells the reviewer to keep its report under 50,000
  characters.
- When a comment would be over the limit, the loop agent shortens the report
  until it fits. It keeps every finding and "Declined to judge" item, with its
  ID, severity, location, and the reason for it. It removes quoted code, long
  command output, and repeated text first. It adds one line at the top:
  `Shortened by pr-review-loop to fit the comment limit.`
- Section 9 loses its split step and its `part=<n>` marker. Recovery then reads
  one comment for each round, as section 3 says.

The loop puts every report comment and the evidence through the closing
reference rule of section 10 step 8.

### 7. The reviewer can write its report file

The reviewer prompt asks for a report file that the reviewer writes as it goes,
so a reviewer that times out or is stopped still leaves its report. The managed
`reviewer` role allows this narrowly. The role has no `write` tool, so the
reviewer writes the file with `bash`, for example with a here-document. Its
template gets one limit: "You may write, with bash, the one report file that the
brief names, when that path is in the system temporary directory and outside the
repository. Write nothing else." `patchmill init` and `patchmill doctor` keep
their existing behavior for the managed role.

Each reviewer attempt gets its own private path. Before it starts a reviewer,
the loop runs `mktemp -d "${TMPDIR:-/tmp}/pr-review-loop.XXXXXX"` and names
`<that directory>/report.md` in the brief. This replaces the fixed
`/tmp/pr-review-loop-<pr>-r<round>-report.md`, which repeats across repositories
and retries. A file from another attempt is never read.

The reviewer writes the completion marker
`<!-- pr-review-loop:report-complete -->` as the last line of the file, only
when the whole report is written. A file counts as a report only when its last
line is that marker and it has the required sections. A missing file, or a file
without the marker, is not a usable report, even when it has every heading. The
loop removes the marker before it posts the report. This rule applies to every
attempt, also one that ends normally.

### 8. The loop works on GitHub and Forgejo

The SKILL.md text keeps its `gh` commands as the GitHub form. It says once, in
"Files that come with this skill" and in section 1, that a Forgejo project uses
the matching commands in `references/hosts.md`. The loop finds the host from the
project's Patchmill configuration (`host.provider` and `host.login`), or from
the `origin` remote.

`references/hosts.md` has one table. Each row is a loop step, with its GitHub
command and its Forgejo command. Every Forgejo command adds
`--login <host.login>` when the configuration names a login, and
`--repo <owner>/<repo>` from the `origin` remote.

- find the pull request of the branch:
  `gh api --paginate -X GET 'repos/{owner}/{repo}/pulls' -f state=open -f head=<head owner>:<branch>`,
  where `-f` encodes the branch name in the query, and
  `tea api '/repos/{owner}/{repo}/pulls?state=open&page=<p>'` over all pages
  until a page is empty; on both hosts, keep only pull requests whose head
  branch and head repository match, and stop on none or more than one; never use
  a list command that can cut the result short, such as `gh pr list` with its
  default limit;
- read the pull request: `gh pr view --json …`, and
  `tea api /repos/{owner}/{repo}/pulls/<n>`, with draft from the `WIP:` title
  prefix or the `draft` field, and the head commit from `head.sha`;
- linked issues: `closingIssuesReferences` on GitHub; on Forgejo, the
  `Closes #N` and `Refs #N` lines of the body;
- read an issue: `gh issue view <n> --json title,body`, and
  `tea api /repos/{owner}/{repo}/issues/<n>`;
- the host account: `gh api user --jq .login`, and `tea api /user`; when this
  fails, the trusted authors come from the pull request author and the
  configuration, as section 3 says;
- list report comments with their authors: the existing `gh api …/comments`
  filter with `.user.login`, and
  `tea api '/repos/{owner}/{repo}/issues/<n>/comments?page=<p>'` over all pages;
- post a report comment and get its id, author, and URL:
  `gh api -X POST repos/{owner}/{repo}/issues/<n>/comments -F body=@<file>`, and
  `tea api -X POST /repos/{owner}/{repo}/issues/<n>/comments -d @<json>`; both
  return the comment as JSON with `id`, `user.login`, and `html_url`;
  `gh pr comment` prints only the URL, so the loop does not use it;
- add the marker to a posted comment:
  `gh api -X PATCH repos/{owner}/{repo}/issues/comments/<id> -F body=@<file>`,
  and `tea api -X PATCH /repos/{owner}/{repo}/issues/comments/<id> -d @<json>`;
- write the body: `gh pr edit --body-file`, and
  `tea api -X PATCH /repos/{owner}/{repo}/pulls/<n> -d @<json>`;
- create a follow-up issue in interactive mode: `gh issue create`, and
  `tea api -X POST /repos/{owner}/{repo}/issues -d @<json>`.

For Forgejo, the loop writes each JSON payload with `jq`, for example
`jq -Rs '{body: .}'`. It never passes a body as a command-line field, because a
body can be large and can start with `[` or `{`.

### 9. Patchmill ships the loop

- `skills/pr-review-loop/` holds `SKILL.md`, `README.md`,
  `references/reviewer-prompt.md`, `references/review-criteria.md`,
  `references/agent-notes.md`, `references/hosts.md`,
  `assets/evidence-template.md`, and `assets/pr-review-guidance.md`.
- The imported files are formatted with Prettier and fixed for Markdown lint.
  The lint configuration allows the `details` and `summary` elements that the
  evidence and report comments need.
- `PATCHMILL_SKILLS` includes `pr-review-loop`. `patchmill init` and
  `patchmill skills update` install it as a sibling of
  `patchmill-implementation`, at `<skillDir>/pr-review-loop/`. The manifest
  lists every file with its SHA-256, as for other Patchmill skills. A custom
  `skills.implementation` path keeps its existing obligation to have its
  siblings.
- The README "Install" section says that Patchmill installs the skill. Its
  "Sources" section names roche-pi commit `0551b43` as the starting point.
- `skills/patchmill-implementation/review-appendix.md` is removed. The loop's
  `references/review-criteria.md` replaces it.
- The `requesting-code-review` Superpowers skill stays installed, because
  `executing-plans` and `subagent-driven-development` use it. Only the
  implementation skill stops using it.
- `THIRD_PARTY_NOTICES.md` notes that `references/reviewer-prompt.md` adapts the
  Superpowers `code-reviewer.md` template under the MIT License, and that the
  file carries that license. The Superpowers wrapper list no longer says that
  implementation uses `code-reviewer.md`.
- This repository's `.patchmill/skills/` is refreshed with
  `patchmill skills update`, so it matches the pack.

### 10. The implementation skill uses the loop

`skills/patchmill-implementation/SKILL.md` gets this order:

1. **Execute and validate.** Follow `executing-plans`, or
   `subagent-driven-development` for interactive per-task review. Skip their
   final whole-branch review and their `finishing-a-development-branch` step.
   The loop replaces both. Run the project validation commands.
2. **Publish the draft.** Commit, push, and open or reuse the pull request. A
   new pull request is a draft with `Refs #N` and a Conventional Commits title.
   It keeps `Refs #N` until step 8. The host commands stay as today.
3. **Frontend review.** Decide whether it applies, as today. When it applies,
   run `patchmill-frontend-review` on the pushed head. Its production-code
   repairs are reviewed by the loop in step 4, not by a separate review. Commit
   and push its repairs before the loop, so the fresh reviewers see them.
4. **Review loop.** Read `../pr-review-loop/SKILL.md` and run it in unattended
   mode. The trigger is `initial`, or `review comments` or `new commits` for a
   revision of an open pull request. The caller facts are:
   - pull request: the number and URL;
   - limit: three rounds, and the deadline when the envelope has a Time limit.
     The worker runs `date` as its first action in the session. The deadline is
     that time plus the Time limit, less 5 minutes;
   - requirements: the issue, the envelope's Spec and Plan paths, the plan's
     Review Focus section verbatim, the ledger rulings, and the frontend review
     decision and results;
   - reviewer rules: the canonical `reviewer` agent with fresh context, never
     `code-reviewer`; an explicit model and thinking level; `async: true`, then
     `bg_wait` as "Wait for your own subagents" says; answer supervisor requests
     with `subagent_supervisor`. If no `reviewer` agent or subagent tool exists,
     stop with `needs-input`.
5. **Frontend after a loop run.** This step applies after every loop run,
   including the runs of steps 6 and 7, when the frontend review applies and the
   run's fixes change frontend files. It has a bound of two frontend passes and
   one extra loop run:
   1. Refresh the visual evidence. Commit and push it when it changed. Run a
      fresh frontend review pass on the new head.
   2. If the first pass has findings, repair them and push. Run a second fresh
      frontend review pass on the repaired head. This pass only approves; it
      makes no repairs. If it does not pass, stop with `needs-input`.
   3. When the pull request head is still the loop's evidence head, the approval
      stands. Continue to step 8.
   4. Otherwise, any commit moved the head after the loop run, also an
      evidence-only commit. Run one more loop run with trigger `new commits`. If
      it ends `Incomplete`, stop with `needs-input`. If it changes no frontend
      files, the last approval stands, because it covers the same frontend
      files. Continue to step 8.
   5. If that loop run changes frontend files, stop with `needs-input`.

   The handoff in step 8 needs a frontend pass that approved the frontend files
   of the final head. The frontend review before the loop (step 3) keeps the
   skill's existing rule: a fresh pass after each repair, until it passes.

6. **Merge conflicts.** A Conflict resolution runs one loop run with trigger
   `merge with <base>`. Its review scope is
   `git show --remerge-diff <merge commit>`, the conflicted files, and
   `git diff <merge commit>..<reviewed commit>`. A merge before normal work uses
   the normal loop run of step 4.
7. **Check repairs.** Each repair pass that pushes a change runs one loop run
   with trigger `CI repair: <check>`. Its review scope is
   `git diff <evidence head before the repair>..<reviewed commit>`. This keeps
   the evidence head equal to the pull request head after every repair. The
   two-pass limit stays. A repair that changes frontend work repeats the
   frontend review first. Step 5 then applies to the loop run.
8. **Pull request body and ready.** Wait until all of these are true: the last
   loop run ended `Clean` or `Cap reached`; its evidence head is the current
   pull request head; and the checks pass on that head, or the host shows that
   no checks are required. Then edit the body and hand off. Outside the loop's
   markers and the kernel's run-cost markers, the body has only: `Closes #N` in
   place of `Refs #N`, a short summary of the change, and the frontend review
   decision. It does not repeat findings, rulings, validation, or callouts. Read
   the body fresh before each edit, and change only text outside both marker
   sections. Then mark the pull request ready. A `Pull request handoff` fact
   keeps the draft, as today. Open Agent rulings do not block ready.

   **Closing reference rule.** The kernel's `closesIssue`
   (`src/kernel/verify.ts`) searches the whole body, also inside the evidence. A
   finding that quotes `Closes #494` would make the kernel see a Review wait
   before the handoff. So, before this step, no body text may match that search.
   The loop applies this rule, in both modes, to all text that it writes to the
   body and to report comments: after a closing keyword (close, closes, closed,
   fix, fixes, fixed, resolve, resolves, resolved) and whitespace, it writes the
   `#` of an issue reference (`#N` or `owner/repo#N`) as `\#`. Markdown still
   shows `#`. The worker applies the same rule to its own summary text. The
   `Closes #N` line of this step is the only closing reference.

A pull request that is already ready stays ready, and keeps its closing
reference, while the worker revises or repairs it.

When the last loop run ends `Incomplete`, the worker does not write `Closes #N`
and does not mark the pull request ready. It returns `needs-input` with the
reason. The evidence on the pull request shows the state.

When an agent works directly in a chat with the maintainer, such as the Console
during a Review wait, it runs the loop in the normal interactive mode.

The "Wait for your own subagents", "Final result", and result block rules stay.
The final result `done` needs the steps above to succeed.

`skills/patchmill-frontend-review/SKILL.md` changes in three places. Its repair
step 3 says that production-code repairs go to the implementation review that
follows. Its repeat rule ("a fresh pass after each repair, until it passes")
gets one exception: after a loop run, the caller's bound of step 5 applies. Its
last paragraph gives the reviewed heads, findings, dispositions, repairs, and
evidence paths to the implementation review as requirements, and puts only the
decision and a short result in the pull request body.

### 11. Model families

The loop already rotates model families between rounds when the allowed models
come from more than one family. It says so in the Result line when only one
family is available. This change keeps that rule. In unattended mode with no
model rules, the allowed set is the most capable available model of each family,
so rotation can happen. A project reviewer override, such as
`subagents.agentOverrides.reviewer`, names one model, so it gives one family. A
project that wants rotation names models from several families in `AGENTS.md`.

## Non-goals

- No kernel workflow change. The kernel does not read the evidence or the
  rulings. The only source change outside the installer is one limit in the
  managed `reviewer` role template.
- No token or money budget.
- No change to the Console prompt or the Review wait.
- No port of unattended mode to the-promptorium in this change.
- No change to `executing-plans`, `subagent-driven-development`, or
  `requesting-code-review` files. The implementation skill overrides their final
  review step.

## Domain and architecture

This change defines how the implementation phase reviews its work, across skills
and runs. Domain modeling applies to the new terms. Codebase design applies to
the loop's caller interface, which section 1 defines. The loop is a deep module:
callers give a few facts and get an outcome, and the loop hides numbering,
recovery, rulings, and the evidence format. The host is a real seam with two
adapters, GitHub and Forgejo, as in `src/host/github-gh.ts` and
`src/host/forgejo-tea.ts`. `references/hosts.md` keeps that variation in one
place. The kernel modules and their interfaces do not change.

This is a single-context repository. No ADR conflicts: `docs/adr/` has no
decision about the implementation review. The choice is easy to reverse, so no
ADR is needed.

`GLOSSARY.md` gets these terms:

- **Implementation review**: the `pr-review-loop` runs that implementation makes
  on its published pull request, in unattended mode. _Avoid_: final review,
  independent review.
- **Agent ruling**: a ruling that an agent makes in unattended mode, where the
  interactive loop would ask the author. It is applied, recorded as awaiting the
  author, and offered for confirmation by the next interactive run. _Avoid_:
  auto-decline.
- **Review evidence**: the section between the loop's markers in the pull
  request body. It records every round, finding, ruling, and validation result.
  _Avoid_: review summary.

## Frontend design

Does not apply. The change is to skills, documentation, the installer, and the
managed reviewer role.

## Testing

Use the existing installer and package tests. They prove behavior that can
break: the package ships the files, and `init` installs them.

- `src/cli/commands/init/skill-installer.test.ts`: the installed tree has
  `pr-review-loop/SKILL.md` and each supporting file. The manifest lists them.
  `patchmill-implementation/review-appendix.md` is no longer installed.
- `bin/package-files.test.ts`: the npm package has `skills/pr-review-loop/` and
  its supporting files, and no `review-appendix.md`.
- `scripts/update-superpowers.mjs` already checks that `.patchmill/skills/`
  matches the pack. `npm test` runs its tests.

Do not add tests that assert skill prose or the reviewer role text. Check the
prose by reading it, by `npm run lint`, and by the checks in Verification. The
closing reference rule gets a one-off direct check: `closesIssue` returns
`false` for a body with `Refs #N` and a finding that quotes `Closes \#N`, and
`true` once the body has `Closes #N`. A kept test would only repeat the existing
`closesIssue` tests. A live end-to-end run needs a real pull request and a
maintainer, so the first Patchmill implementation run after this change serves
as that check.

## Verification

| Acceptance criterion                                                                             | Check                                                                                                                     |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| The loop has an unattended mode that never asks, never creates issues, and records Agent rulings | Read the "Unattended mode" section. Each row of the table in section 2 above maps to text in it.                          |
| A later interactive run continues numbers and asks about Agent rulings                           | Read section 3 of the loop. Its rule finds rows by the exact prefix that unattended mode writes, and asks before round 1. |
| `patchmill init` installs the loop where implementation resolves it                              | Installer test, package test, and `ls .patchmill/skills/pr-review-loop` after `patchmill skills update`.                  |
| Implementation publishes a draft first, runs the loop, keeps its kernel rules                    | Read `patchmill-implementation/SKILL.md` against section 10 above.                                                        |
| IDs are `R<round>-<number>` for every item                                                       | Read the ID rule in the loop.                                                                                             |
| Each round's report is one collapsed comment linked from the evidence                            | Read section 9 of the loop: no split step, no `part=` marker, the 60,000-character limit, and the shortening rule.        |
| Review evidence cannot signal handoff early                                                      | Run `closesIssue` from `src/kernel/verify.ts` on a sample body with `Refs #N` and an escaped quote. It returns `false`.   |
| `review-appendix.md` is removed                                                                  | `rg review-appendix skills site THIRD_PARTY_NOTICES.md` finds nothing.                                                    |

Also run `npm test`, `npm run lint`, and `npm run site:build`. No npm dependency
changes, so the Nix build does not need to run.

## Visual explanation

The diagram shows the new implementation order. `Closes #N` comes only after the
evidence and the checks agree on one head.

```mermaid
flowchart TD
    A[Execute plan and validate] --> B[Commit, push, draft PR with Refs #N]
    B --> C{Frontend review applies?}
    C -- yes --> D[Frontend review, push repairs]
    C -- no --> E
    D --> E[pr-review-loop, unattended mode]
    E --> F{Outcome}
    F -- Incomplete --> N[needs-input, Refs #N, PR stays draft]
    F -- Clean or Cap reached --> FE{Loop fixes changed frontend files?}
    FE -- no --> H{Checks pass and evidence head = PR head?}
    FE -- yes --> FR[Bounded frontend passes, at most one more loop run]
    FR -- approved, head reviewed --> H
    FR -- not approved, extra run Incomplete, or frontend changed again --> N
    H -- check fails, repair pushed --> I[Loop run: CI repair, scoped to the repair]
    I --> F
    H -- yes --> G[Body: Closes #N, summary, frontend decision]
    G --> J[Mark ready, or keep draft for a handoff]
    J --> K[Review wait: interactive loop asks about Agent rulings]
```

An Agent ruling moves through two runs:

```text
unattended run (worker)
  reviewer finds R1-4 (Minor)
  agent defers it
  Deferred row: "Agent ruling, awaiting the author: <reason>. Cost if wrong: <cost>."
  Result line: "Awaiting a ruling: R1-4."
interactive run (maintainer present)
  section 3 finds the prefix -> open ruling
  asks about R1-4 before round 1
  author confirms -> prefix removed
  author changes it to a fix -> row moves to Fixed, same ID
```

## Companion artifacts

- `GLOSSARY.md`:
  [Implementation review, Agent ruling, and Review evidence](../../GLOSSARY.md)
