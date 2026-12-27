---
name: pr-review-loop
description:
  Run up to three fresh-reviewer review and fix rounds on an open pull request,
  then record every finding and how it was handled in the PR description. Use
  before requesting human review, and again after pushing code changes to a
  reviewed PR. A caller such as Patchmill can run it unattended.
---

# PR Review Loop

Run a bounded loop of fresh agent reviews and fixes on an open pull request,
then write the evidence into the PR description. A human reviewer can then trust
that the PR had full reviews with fixes, and spend their time on what smells
off, maintainability, and fit with the spec.

Files that come with this skill:

- `references/reviewer-prompt.md`: the prompt each reviewer gets.
- `references/review-criteria.md`: the criteria each reviewer gets.
- `references/writing-for-people-examples.md`: findings written for a reader who
  has not seen the review.
- `references/agent-notes.md`: how to start a fresh reviewer and pick its model
  in specific coding agents.
- `references/hosts.md`: the GitHub and Forgejo commands for each host step.
- `assets/evidence-template.md`: the "Review evidence" section.
- `assets/pr-review-guidance.md`: text a project copies to adopt the process.

This file gives the `gh` commands, which are the GitHub form. A Forgejo project
uses the matching commands in `references/hosts.md`.

## Terms

- **Run:** one use of this skill on a PR. Runs are numbered from 1.
- **Round:** one fresh review of the whole branch, followed by fixes. A run has
  at most three rounds. Round numbers keep counting across runs.
- **Reviewed commit:** the head commit when a round starts.
- **Finding ID:** `R<round>-<number>`, such as `R2-3`. IDs never change. This
  rule applies to every item in the evidence:
  - A reviewer issue gets the reviewer's issue number.
  - "Declined to judge" items get the next numbers after the highest issue
    number of that round, in the order that the report lists them.
  - IDs have no other form. Never add letters or other parts, such as `R1-N1`.
  - An item that repeats an earlier declined or `Not graded` item without new
    evidence gets no new ID and no row. The round's Findings cell in the rounds
    table names it by its earlier ID, for example `4 (repeats R1-3)`.
- **Agent ruling:** a ruling that an agent makes in unattended mode (section
  12), where this loop would otherwise ask the author. Its row starts its last
  cell with the exact text `Agent ruling, awaiting the author:`.
- **Trusted report comment:** a report comment that section 3 can recover rounds
  from. See "Trusted report comments" in section 3.
- **Evidence head:** the last commit the run produced or reviewed that is on the
  remote branch. See section 9.
- **Fix-caused finding:** a Critical or Important finding in code that an
  earlier round's fix added or changed.
- **Known limit:** an edge case that the PR does not handle on purpose. The PR
  records it in the evidence and next to the code.
- **Severity rules:** the "Severity" section of `references/review-criteria.md`.

## Rules that always apply

- Never decline or defer a finding without the author's approval. Unattended
  mode (section 12) is the only exception to this rule and to the other rules
  that need the author's approval or answer.
- Never review your own fixes in place of a fresh reviewer.
- Never squash, rebase, amend, or force-push during the loop. Every fix commit
  stays on the branch so every commit link in the evidence works.
- Never create an issue the author did not pick.
- Only one writer works in the checkout at a time.
- Write one evidence section in the PR body. The only PR comments the loop posts
  are the full reviewer reports, one per round, each collapsed. Never reply to
  them or discuss findings in comments.
- Every finding appears in the evidence once, including declined and deferred
  ones.
- **Closing reference rule.** In all text that the loop writes to the PR body
  and to report comments, write the `#` of an issue reference (`#N` or
  `owner/repo#N`) as `\#` when it follows a closing keyword (close, closes,
  closed, fix, fixes, fixed, resolve, resolves, resolved) and whitespace. For
  example, write `Closes \#12`. Markdown still shows `#`. A host or a caller
  that reads closing references then does not see one in the evidence.

## Writing for people

Your messages to the author, ruling requests, Agent rulings, the evidence, and
follow-up issues go to a reader who has not seen the review: not the code you
read, not the reviewer's report, and not earlier rounds. Write so that reader
can follow each item without them.

- Name the code, the behavior, and who is affected, in the words the reader
  would use. Explain any name the review coined along the way.
- Write a finding as what goes wrong, when, and for whom.
- Write an outcome as what was done or left alone, and why. A commit hash or an
  issue number points to the evidence; it does not replace the explanation.
- Use full sentences, as many as the item needs. A short item still states every
  premise the reader needs.
- Write in your own words from the report and the code. The reviewer's wording
  belongs in the report.
- Use a finding ID only to point to a finding. When an item depends on another
  finding, say what that finding was.

Before you send a message or write the evidence, reread each item as that
reader. Rewrite any item that leaves them to guess a premise.
`references/writing-for-people-examples.md` has examples.

## Caller facts

A person can start the loop with no facts. Another skill, such as
`patchmill-implementation`, can call the loop and give these facts. The loop
hides run and round numbers, IDs, recovery, rulings, and the evidence format.
The caller never parses the evidence tables.

- **Pull request:** the number and URL. Without them, section 1 finds the PR of
  the current branch.
- **Trigger:** `initial`, `new commits`, `review comments`, `merge with <base>`,
  or `CI repair: <check>`. It replaces the trigger that section 3 picks.
- **Requirements:** the issue, spec, and plan to review against, and other
  inputs. They go first in `{{REQUIREMENTS}}`, before the requirements that
  section 2 finds.
- **Review scope:** commands that show the reviewed change. They replace the
  whole-branch commands under "What to review" in `reviewer-prompt.md`. The
  scope always runs up to the round's reviewed commit, so a later round also
  sees the fixes of earlier rounds. The rounds table trigger names the scope.
- **Reviewer rules:** how to start reviewers and wait for them. They replace the
  matching advice in `references/agent-notes.md`.
- **No author present, and a limit:** the caller says that no author is present,
  and gives the limit: at most three rounds, and a deadline when the session has
  a time cap. Then section 12 applies.

The loop returns to the caller:

- the outcome: `Clean`, `Cap reached`, or `Incomplete: <reason>`;
- the evidence head;
- the fixes that no fresh reviewer saw;
- the open Agent rulings, by ID.

## 1. Check that the loop can start

1. Run `git fetch origin`. Find the host from the project's Patchmill
   configuration (`host.provider` and `host.login`), or from the `origin`
   remote. On Forgejo, use the commands in `references/hosts.md`.
2. Read the PR. Use the PR number that the caller gives. Otherwise find the PR
   of the current branch as `references/hosts.md` says, and stop when there is
   none or more than one. On GitHub, read it with:

   ```bash
   gh pr view <n> --json number,url,state,body,baseRefName,headRefName,headRefOid,isDraft,closingIssuesReferences,author
   ```

3. Stop and tell the author if any of these is true:
   - there is no PR, or its state is not `OPEN` (a draft is fine);
   - the checked-out branch is not the PR's `headRefName`;
   - `git status --porcelain` prints anything;
   - `git rev-parse HEAD` does not equal `headRefOid`. Ask the author to push or
     pull first.

## 2. Find the project's rules

Do not bring your own rules. Take them from the project:

- coding, testing, and GitHub rules from `AGENTS.md` and the files it links;
- the commit message style from those rules and `git log -n 30 --format=%s`;
- validation commands from `AGENTS.md`, other project docs, and the CI workflows
  that run on pull requests.

Pick the validation commands that apply to the changed files. Leave out commands
the project marks as needing a person, such as tasks that touch a live cluster.
If you cannot tell which commands apply, ask the author once, and suggest that
they record the answer in `AGENTS.md`.

Find the models reviewers may use, in this order:

1. the models the author named when they started the skill;
2. model rules in `AGENTS.md` and the files it links;
3. the project's own reviewer agent settings, such as a project subagent
   override. `references/agent-notes.md` says how to read them.

A rule that excludes a model or a provider always applies, even when your
agent's defaults or `references/agent-notes.md` suggest that model. If you find
no models and no rules, ask the author once before round 1 which models
reviewers may use, and suggest that they record the answer in `AGENTS.md`.

Find the requirements for the reviewer. The caller's requirements come first.
Then add:

- each issue in `closingIssuesReferences`, and issues the PR body links, read
  with `gh issue view <number> --json title,body`;
- any spec or plan file that the PR body or a linked issue names.

If you find none, use `none found`.

## 3. Read the existing evidence

Count the lines of the PR body that consist of exactly
`<!-- pr-review-loop:start -->` or exactly `<!-- pr-review-loop:end -->`. A
marker inside other text on a line does not count.

- Neither marker: there are no earlier findings in the body.
- One of each, start before end: read the section. Its tables are in the
  collapsed review log. Earlier findings are the rounds table and the Fixed,
  Declined, and Deferred tables.
- Anything else: stop and ask the author to fix the PR body.

Then list the trusted report comments, as step 1 of "Post the full reports" in
section 9 does. A report comment can exist for a round that is not in the
evidence yet, for example when an earlier session stopped before it wrote the
evidence.

### Trusted report comments

Recover rounds only from trusted report comments. A comment is a trusted report
comment when all of these are true:

- It is on the same PR.
- Its author is a trusted author. The trusted authors are:
  - the PR author;
  - the host account that runs the loop: the login from `gh api user` or
    `tea api /user`;
  - the names in `host.trustedAuthors` of the Patchmill configuration;
  - on GitHub only, `host.login` of the Patchmill configuration. On Forgejo,
    `host.login` is a `tea` profile name, not a user name, so it is never a
    trusted author.

  When the host account command fails, for example with a GitHub App token, the
  trusted authors come from the PR author and the configuration only.

- Its first line is a well-formed
  `<!-- pr-review-loop:report run=<n> round=<n> -->` marker, and its report has
  the sections that section 4 step 4 requires.

Other comments are discussion. They are never review state, even when they have
a marker. A comment with a `part=<n>` marker, from an older version of this
skill, is not a trusted report comment. A rounds table row keeps its round
number from reuse all the same.

When two trusted report comments have the same run and round, stop. Section 12
returns the reason. Otherwise, ask the author.

The loop posts each report comment in two steps, so a comment from an author
that is not trusted never gets a marker (section 9). Two restarts show why this
matters:

- An untrusted bot posted a report. The comment has no marker, so the next run
  does not see it as a report. It posts the report again.
- Later, the trusted authors change to include that bot. The old comment still
  has no marker, so recovery never imports it.

### Run and round numbers

- The new run number is one more than the highest run in the rounds table and
  the report comment markers, or 1 when there are none.
- The next round number is one more than the highest round in the same places,
  or 1 when there are none.
- If a report comment has no row in the rounds table, tell the author. Read its
  findings as earlier findings with no ruling, and ask the author to rule on
  them in the first round message of this run. Never give a new round a number
  that a report comment already uses.
- If the evidence outcome is `In progress`, the run that wrote it did not
  finish. Start a new run, and carry over its open rulings as the point above
  describes.

The trigger for this run is the caller's trigger, or the author's words if they
gave a reason when they started the skill. Otherwise use `initial` for run 1 and
`new commits` for later runs.

### Open Agent rulings

A Fixed, Declined, or Deferred row whose last cell starts with
`Agent ruling, awaiting the author:` is an open ruling. An unattended run made
it, and the author has not confirmed it.

- An interactive run asks the author about every open ruling right after this
  section, before round 1 validation. A run that stops early still asks first.
  Use the format of "Ask the author for rulings" in section 4.
- When the author confirms an Agent ruling, remove only the prefix. Keep the
  rest of the cell, such as the reason and `Follow-up: not filed`.
- When the author changes it, update the row and keep the ID. A change to a fix
  moves the row to the Fixed table with the same ID and the fix commit.
- When the author rejects an Agent ruling's regrade (section 4 step 5), the
  finding takes back the grade of its report. It is then an accepted Critical or
  Important finding, as when the author rejects a regrade in a round. Fix it in
  a new commit, and move its row to the Fixed table with the same ID and the fix
  commit. This commit goes in the same validation and pre-round push as the
  changed choices in the next item.
- An unattended fix-caused choice 1 or 3 (section 4) already changed the code.
  When the author changes it, make the change in a new commit. When the author
  changes several of these rulings, or also rejects a regrade, make all their
  commits first. Then validate the new head once, and push all the commits in
  one push before round 1 starts, with the check of section 4 step 8 against the
  PR head from section 1. Round 1 then reviews them. If the push fails, stop
  early, and keep each of these rulings open in the evidence. After the push,
  and before round 1 starts, write the evidence as section 9 describes, with
  outcome `In progress`. A later session then sees the new rulings. Update the
  evidence for every finding the change touched:
  - The fix-caused finding's Fixed row keeps its ID and gets the new fix commit.
  - When the change undoes a revert, the earlier finding's Fix cell keeps its
    `reverted by` text and adds `restored by <sha>`. Its known-limit line leaves
    "For you to check", and the code comment or docs line for the limit goes.
  - When the change makes a new revert, apply "Recording a known limit" in
    section 4.
- An interactive run never makes Agent rulings. An unattended run keeps open
  Agent rulings as they are.
- The new evidence, written in section 9, records the author's rulings.

## 4. Run each round

Repeat these steps until a stop condition in section 7 is met.

1. **Record the reviewed commit:** `git rev-parse HEAD`.
2. **Validate, round 1 only.** In round 1 of a run, run the validation commands
   on the reviewed commit, as section 8 describes. When section 3 already
   validated this commit for a changed Agent ruling, use those results. In later
   rounds, the previous round's step 7 already validated this commit. If a
   command fails on the branch but not on the merge base, the branch is not
   ready for review: stop early before starting a reviewer, and ask the author
   to fix the branch and run the skill again.
3. **Start a fresh reviewer.** See section 5. Fill in
   `references/reviewer-prompt.md`:
   - `{{PR_DESCRIPTION}}`: the PR body, without the evidence section;
   - `{{REQUIREMENTS}}`: the issues, spec, and plan from section 2;
   - `{{BASE_SHA}}`: `git merge-base origin/<baseRefName> <reviewed commit>`;
   - `{{REVIEWED_SHA}}`: the reviewed commit;
   - `{{EARLIER_FINDINGS}}`: the rounds and the Fixed, Declined, and Deferred
     tables from earlier rounds of this and earlier runs, or `none`;
   - `{{VALIDATION_COMMANDS}}`: each command and its result;
   - `{{REPORT_FILE}}`: the report file from section 5.
   - "What to review": the caller's review scope, when it gives one.

   Give the reviewer `references/review-criteria.md` with the prompt.

4. **Check the report.** It must have the sections the prompt asks for, with
   numbered issues and a final "Human Reviewer Callouts (Non-Blocking)" section.
   A severity heading or "Declined to judge" section with nothing in it is left
   out, so a missing one means none. If the reviewer fails, times out, or is
   stopped, read this attempt's report file first (section 5). The file is a
   usable report only when its last line is the completion marker and it has the
   required sections. If there is no usable report, start one more fresh
   reviewer. If that also fails, stop early (section 11). Keep the usable report
   as written, and post it as a PR comment right away, as "Post the full
   reports" in section 9 describes. Posting it now keeps the report and its
   round number on the PR even if the run stops before it writes the evidence.
5. **Propose a ruling** on every finding: fix, decline with a reason, or defer.
   A decline reason cites a specific line, fact, or requirement. Also propose a
   ruling on every "Declined to judge" item: set it aside, or treat it as a
   finding. Either way, give it an ID by the Finding ID rule in "Terms". An item
   set aside goes in the Declined table with severity `Not graded` and the
   author's reason, so later reviewers and the human reviewer see it.
   - A finding or "Declined to judge" item that repeats an earlier declined or
     `Not graded` item, and names no code change or new evidence, gets no new
     ID, no table row, and no question to the author. Drop it and tell the
     author in the round message which earlier items came back, by ID and short
     title, in one line.
   - When it names a code change or new evidence, treat it as new: give it an
     ID, propose a ruling, and name the earlier ID in the finding.
   - **Regrade.** When the full Severity rules make a Critical or Important
     finding Minor, propose a regrade to Minor with the reason. The full rules
     include the silent-data-loss rule, so a finding that keeps its severity
     there is never regraded. When a finding has no trigger or no cost if wrong,
     find them in the code before you rule. A missing field is never a reason
     for a lower grade. The proposal names the new grade and what happens to the
     finding at that grade: fix, decline, or defer, as for any Minor finding.
     The author rules on the grade and the disposition in one item. If the
     author approves, apply that disposition. If the author keeps the original
     grade, the finding is an accepted Critical or Important finding: fix it
     before validation, with the order of "Fix-caused findings" when it applies.
     Section 7 and the finding's row use the grade after the ruling.
6. **Fix and ask.**
   - Fix, without waiting, the Critical and Important findings you propose to
     fix that need no ruling: correctness findings first, then structural
     findings. See section 6. A proposed regrade, and a fix-caused finding with
     proposed choice 1 or 3 (see "Fix-caused findings" below), wait for the
     author's ruling. They go in item 3 of the round message.
   - Then tell the author about the round, in this order:
     1. The Critical and Important fixes you made, one line each with the
        finding ID, the fix commit, and what was wrong in plain words, so the
        author sees them before the push.
     2. The earlier items that came back, as step 5 says.
     3. The items that need a ruling: rulings still open from earlier rounds
        first, then every proposed decline and deferral, every Minor finding you
        propose to fix, and every "Declined to judge" ruling. Ask for them as
        "Ask the author for rulings" below describes.
   - When the author gives a standing ruling, such as "fix every Minor finding"
     or "set aside anything the spec excludes", apply it to the items it covers
     in this and later rounds of the run. List those items as applied, not as
     questions, so the author can still change one.
   - When the author changes an item to a fix and the fix is outside the PR's
     scope, such as a new ADR or a change to another component, recommend a
     separate PR or issue before you make it in this PR.
   - Fix what the author changed to a fix, then the Minor findings the author
     approved. Then act on the approved regrades and fix-caused choices. An
     approved regrade follows the rules for Minor findings. Make an approved
     choice 1 or 3 as a fix, with its own commit.
7. **Validate** on the new head (section 8). Skip this when the round made no
   commits.
8. **Push.** Check that `git ls-remote origin refs/heads/<headRefName>` still
   prints the reviewed commit. If it does not, someone else pushed: stop early
   without pushing. Otherwise run `git push origin HEAD:<headRefName>`. Skip the
   push when the round made no commits.
9. **Record the round.** Unless the run stops here, write the evidence as
   section 9 describes, with outcome `In progress`. A later session can then
   pick up the run from the PR alone.

### Fix-caused findings

For a fix-caused finding, choose the correction in this order:

1. **Revert the earlier fix and record a known limit.** Use this only when all
   of these are true:
   - the earlier finding is Minor by the Severity rules;
   - the revert removes the new finding;
   - the revert undoes no other accepted fix. One commit can fix several
     findings (section 6), so check the finding IDs of the commit. If the commit
     also fixes another accepted finding, revert only the part for the Minor
     finding, or use choice 2.
2. **The smallest change that corrects the fix, inside the existing mechanism.**
   This is a normal fix and needs no ruling. A change that adds a new mechanism,
   as the Smallest mechanism rule defines it, is choice 3.
3. **A new mechanism.** Use this only when neither of the first two works.

Choice 1 changes an earlier ruling, and choice 3 is the costly choice, so both
need a ruling. The ruling request gives the three choices and a recommendation.

**Recording a known limit.** When a revert makes a known limit:

- The earlier finding's Fixed row keeps its ID. Its Fix cell gets
  `reverted by <sha> (known limit: <limit>)`.
- The fix-caused finding gets a Fixed row with the revert commit as its fix.
- The revert commit adds a short comment next to the code, or a line in the docs
  that describe the code, that names the limit.
- "For you to check" gets one line for each known limit.

### Ask the author for rulings

Unattended mode (section 12) sends no ruling requests.

The report and a ruling request have different readers:

- The **report** is the reviewer's record, for the evidence and the human
  reviewer. It stays as the reviewer wrote it, in its PR comment.
- A **ruling request** is for the author, in this session. Write it yourself
  from the report and the code. The author must be able to decide from the
  request alone, without leaving the session. Never send the author to the
  report, and never ask for a ruling with only an ID and a short label, such as
  `R3-5, the node lookup repeated across four tasks: defer it?`.

Let the author choose how to go through the items:

1. The first time a run asks for rulings, list the items by ID and short title,
   and ask: `Go through them one by one, or all at once?` Skip the question when
   the author already said which way they want.
2. Use that choice for the rest of the run. The author can switch at any time.
3. **One by one:** send one item per message, with its place, such as
   `Item 2 of 4`. Wait for the ruling before you send the next one. After the
   last item, list all the rulings in one message before you act on them.
4. **All at once:** send every item in one message, in the format below, and end
   with `Reply "approve all", or name the items you want changed.`

Write each item in this format, as "Writing for people" describes:

```markdown
**R3-3 (Important, proposed: defer): <short title>**

- What happens now: <the behavior, with a concrete case: what someone does and
  what goes wrong>.
- Why it matters: <who is affected, when, and how likely or how bad it is>.
- Fix: <what this PR would change, and how large the change is>.
- Defer / Decline / Set aside: <what happens instead, and for a deferral,
  whether you propose an issue>.
- Recommendation: <choice>, because <the line, fact, or requirement>.
```

The first time you propose setting items aside, say what it means: the item goes
in the Declined table as `Not graded` with the reason, this PR does not change,
no issue is filed, and later reviewers do not raise it again without new
evidence.

## 5. Choose the reviewer

- Each round uses a fresh reviewer that has not seen the fixes being made.
  `references/agent-notes.md` says how to start one in specific agents.
- If no fresh reviewer is available, stop and say so. Do not review the branch
  yourself instead.
- Use only the models allowed in section 2. This includes the second reviewer
  after a failure.
- Among the allowed models, use the most capable.
- When the allowed models come from more than one family, change family each
  round, continuing from the family of the last round in the evidence. Different
  families find different problems. When the author named an order, follow it.
- When only one family is allowed or available, keep going with it and say so in
  the Result line.
- Give each reviewer attempt its own report file. Before you start the reviewer,
  run `mktemp -d "${TMPDIR:-/tmp}/pr-review-loop.XXXXXX"`, and name
  `<that directory>/report.md` in the brief. A retry gets a new directory.
- Read only the file of the current attempt. Never read a file from another
  attempt. The file counts as a report only when its last line is
  `<!-- pr-review-loop:report-complete -->` and it has the required sections. A
  missing file, or a file without that marker, is not a usable report, even when
  it has every heading. Remove the marker before you post the report. This rule
  applies to every attempt, also one that ends normally.
- Give the reviewer a time limit that fits the size of the branch. A large
  branch can take a reviewer more than 30 minutes.

## 6. Make fixes and commits

- Give each accepted finding its own commit. When one change fixes several
  findings, one commit may name all of them.
- Follow the project's commit style and name the finding IDs, for example
  `fix(tasks): quote stage input before the guard (R1-1)`.
- A correctness fix comes with a test that fails before the fix and passes
  after, unless the project's testing rules rule out a new test. Run the test
  before the fix and see it fail.
- A structural fix is proven by a green suite.
- Prefer the smallest fix. Do not add a new mechanism for a Minor trigger when a
  documented limit answers it.
- When no new test is written, record the direct check you used instead.
- You may hand a fix to one worker agent. It commits its own fix. Do not let two
  writers work in the checkout at the same time.
- If a fix or commit fails and you cannot resolve it, stop early.

## 7. Stop

Stop the run when either is true:

- **Clean round:** the round has no Critical or Important findings that were
  accepted for fixing. A round with no findings at all is clean, so a clean
  first round ends the run after one review. If a clean round fixes Minor
  findings, do not review again. Mark those fixes
  `not reviewed by a fresh reviewer`.
- **Cap reached:** this run has had three rounds. If the third round has
  accepted Critical or Important findings, fix them, validate, and push, but do
  not review again. Mark those fixes `not reviewed by a fresh reviewer`.

The final round still needs the author's ruling on its Minor, declined,
deferred, and "Declined to judge" items. Never decline an item because no rounds
are left.

Then write the evidence (section 9) and ask about follow-up issues (section 10).
When you tell the author the run is done, list the fixes no fresh reviewer has
seen, by finding ID with what each one fixed in plain words, and offer another
run to review them.

## 8. Validate

- Run each validation command from section 2 and record the command and its
  result.
- Record a command you cannot run as `not run` with the reason.
- When a command fails, run it on the merge base in a separate worktree
  (`git worktree add <temp dir> <merge base>`). If it also fails there, record
  it as `baseline failure`, not as a pass. Remove the worktree after.
- When a command fails on the branch but not on the merge base before round 1's
  review, stop early as step 2 of section 4 says. When it fails after a round's
  fixes, fix the failure before you push. If you cannot, stop early.

## 9. Write the evidence

1. Post the full reports (see "Post the full reports" below), so each round of
   this run has a report link for the rounds table.
2. Fill in `assets/evidence-template.md` from all runs. A human reviewer reads
   only the part above the review log, so keep it short: a few plain sentences
   at most per item, and leave out empty parts. Write every item as "Writing for
   people" describes.
   - **Evidence head:** the last commit the run reviewed or produced that is on
     the remote branch. This is the last pushed fix commit when the final round
     made fixes, and otherwise the commit the final round reviewed. Never name a
     commit that was not pushed.
   - Compare it with `headRefOid` from a fresh `gh pr view` and name the PR head
     in the note when it differs.
   - **Last reviewed commit:** the commit the final round's fresh reviewer saw.
     When the evidence head differs, the fixes between them were not reviewed by
     a fresh reviewer. If the final round has no usable fresh review, use
     `No fresh reviewer completed a review of this commit.` as the review note
     instead.
   - **Result:** this run's outcome and number of rounds, and the counts of
     fixed, declined, and deferred findings across all runs. While the outcome
     is `In progress`, also name the findings that still wait for the author's
     ruling, such as `Awaiting a ruling: R2-12 to R2-15.` They get a Fixed,
     Declined, or Deferred row once the author rules. While any open Agent
     ruling is in the evidence, end the Result line with
     `Awaiting a ruling: <IDs>.` for every outcome, and include those IDs.
   - **For you to check:** the last round's callouts, merged with earlier
     callouts that still apply, then one line for each open Agent ruling, then
     one line for each known limit (section 4), then one line for the fixes made
     in the final round of this run, which no fresh reviewer has seen.
   - **Visible findings:** a short table of the fixed Critical and Important
     findings from all runs, a count of the fixed Minor findings, and one line
     for each declined or deferred finding.
   - **Review log:** add this run's rows to the rounds table and its findings to
     the Fixed, Declined, and Deferred tables, after the earlier rows. The
     Report cell links the round's report comment, or says `-` when the round
     has no usable report.
   - When a later commit reverts or replaces an earlier fix, keep that row and
     its ID, and add `reverted by <sha> (<reason>)` or `later replaced by <ID>`
     to its Fix cell. A revert for a known limit uses
     `reverted by <sha> (known limit: <limit>)`. A later commit that brings the
     fix back adds `restored by <sha>`.
   - **Validation:** the results on the evidence head.
   - Never put full reports in the PR body. They live in the report comments.
3. Read the PR body again right before writing, with
   `gh pr view <number> --json body`. Check the markers again as section 3 does.
4. Replace only the text from the start marker to the end marker. If there are
   no markers, add the section to the end of the body after a blank line. Leave
   the rest of the body as written.
5. If the new body is longer than 65,536 characters, do not edit the PR. Tell
   the author that the evidence could not be written, give them the evidence
   section, and ask them to make room in the PR body. Then try this step again.
6. Write the body to a temporary file and run
   `gh pr edit <number> --body-file <file>`. On Forgejo, use the command in
   `references/hosts.md`.

### Post the full reports

Each round with a usable report gets one PR comment that holds its full report.
A human reviewer opens it from the rounds table when they want the detail.

1. List the trusted report comments that already exist, so a second write of the
   evidence does not post them twice. Count only trusted report comments
   (section 3), so a comment from another person that has a marker cannot stop
   the real report from being posted. On GitHub, list each comment with its URL,
   author, and first line:
   `gh api repos/{owner}/{repo}/issues/<number>/comments --paginate --jq '.[] | (.body | split("\n") | first) as $m | select($m | test("^<!-- pr-review-loop:report run=[0-9]+ round=[0-9]+ -->$")) | [.html_url, .user.login, $m] | @tsv'`.
   Then keep only the comments whose author is a trusted author.
2. For each round of this run that has a usable report and no trusted report
   comment yet:
   - In the report, replace every `<!--` with `&lt;!--` and every `</details>`
     with `&lt;/details>`, so a report that quotes the markers cannot break the
     comment. Apply the closing reference rule.
   - Write the comment to a temporary file in this form. The marker goes on
     line 1. If the project's rules ask for an attribution line, put it on the
     second line.

     ```markdown
     <!-- pr-review-loop:report run=<run> round=<round> -->

     <attribution line, if the project asks for one>

     <details><summary>pr-review-loop: run <run> round <round> full report (<model>, <short reviewed sha>)</summary>

     <report>

     </details>
     ```

   - The whole comment, with the marker, the attribution line, and the `details`
     wrapper, is at most 60,000 characters, on every host. Never split a report
     into parts. When the comment would be longer, shorten the report yourself
     until it fits. Keep every finding and "Declined to judge" item, with its
     ID, severity, location, and reason. Remove quoted code, long command
     output, and repeated text first. Add this line at the top of the report:
     `Shortened by pr-review-loop to fit the comment limit.`
   - Post the comment in two steps, with the commands in `references/hosts.md`:
     1. Post the comment without the marker line. The post command returns the
        new comment as JSON, with its `id`, `user.login`, and `html_url`. A
        comment without a marker is never a report comment.
     2. When `user.login` is a trusted author (section 3), edit the same comment
        to put the marker on line 1. Only then is it a trusted report comment.
        Its `html_url` is the report link.
     3. Otherwise, leave the comment without a marker, post nothing more, and
        stop. Tell the author that the account that posts comments is not a
        trusted author, and that the maintainer can name it in
        `host.trustedAuthors`. Section 12 returns
        `Incomplete: no trusted publisher`.

     An interruption between steps 1 and 2 leaves a comment without a marker.
     The next run does not see it as a report, and posts the report again.

3. Earlier versions of this skill kept full reports in the PR body, in
   `<details><summary>Run <run> round <round> full report</summary>` blocks in
   the review log. If the section you read in section 3 has such blocks, post
   each one as a report comment the same way, link it from its rounds table row,
   and leave the block out of the new section. A block that says
   `Full report removed for size.` has no report to post: its Report cell says
   `removed for size`.

## 10. Ask about follow-up issues

After a clean or capped run, ask the author which deferred findings that say
`not filed` should become issues. Skip the findings the author already ruled on
when they approved the deferral. Ask as "Ask the author for rulings" in section
4 describes, with the issue as the proposed fix and a recommendation for each.
Create only the issues the author picks, following the project's GitHub rules,
with `gh issue create`, or on Forgejo with the command in `references/hosts.md`.
Put the issue numbers in the Deferred table and write the evidence again as
section 9 describes. The others stay `not filed`.

## 11. Stop early

Stop early when:

- round 1 validation fails because of the branch;
- a reviewer fails twice in a row;
- someone else pushed to the branch during a round;
- a fix, commit, validation, or push fails and you cannot resolve it;
- the PR body markers are broken;
- two trusted report comments have the same run and round (section 3);
- the account that posts comments is not a trusted author (section 9).

When you stop early, do not push work that failed validation. Write the evidence
you have, with outcome `Incomplete: <reason>`, unless the markers are broken. If
the run stops before the current round has a usable report, add a rounds table
row for that round with findings `-` and verdict `Reviewer failed` or
`Not reviewed: <reason>`. That keeps the run and round numbers in the evidence,
so the next run does not reuse them. List a fix that was committed but not
pushed in the Fixed table with `not pushed: <reason>` in place of a commit link,
so the evidence never links to a commit the PR does not have. Do not ask about
follow-up issues. Tell the author what happened and what to do next.

## 12. Unattended mode

Use this section when the caller says that no author is present, for example in
a Patchmill kernel run. The caller must also give the limit: at most three
rounds, and a deadline when the session has a time cap. Without the limit fact,
do not start.

In unattended mode, nobody answers questions. The loop never waits for the
author, never asks the author, never posts questions or discussion on the PR or
the issue, and never creates issues. The only comments are the round reports.

### Where the loop would ask or wait

| Step in the normal loop                                               | Unattended behavior                                                                                                    |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Section 1 or 3 stop: no PR, dirty tree, head mismatch, broken markers | Stop and return the reason. Do not edit the PR.                                                                        |
| Section 2: the validation commands are not clear                      | Use `AGENTS.md`, project docs, and CI workflows. Record each unknown command as `not run` with the reason. Do not ask. |
| Section 2: no models and no model rules                               | Use the most capable available model of each available model family. Do not ask.                                       |
| Section 3: a trusted report comment has no rounds row                 | Read its findings as earlier findings with no ruling. Make an Agent ruling on each. Do not reuse its round number.     |
| Section 3: two trusted report comments for one run and round          | Stop and return the reason.                                                                                            |
| Section 3: open Agent rulings from an earlier run                     | Keep them as they are. Do not confirm or change them.                                                                  |
| Section 4 step 2: round 1 validation fails because of the branch      | Stop early with `Incomplete: validation failed on the branch`.                                                         |
| Section 4 steps 5 and 6: rulings and round messages                   | Make an Agent ruling on each item that needs the author. Send no round message.                                        |
| Section 7: tell the author that the run is done                       | Return the outcome to the caller.                                                                                      |
| Section 9 step 2: the account that posts comments is not trusted      | Stop with `Incomplete: no trusted publisher`.                                                                          |
| Section 9 step 5: the body is too long                                | Stop with `Incomplete: evidence too long`. Return the evidence section to the caller.                                  |
| Section 10: follow-up issues                                          | Skip it. Never create issues.                                                                                          |
| Section 11: tell the author what happened                             | Return the reason and the next step to the caller.                                                                     |

The loop returns to the caller as "Caller facts" says: the outcome, the evidence
head, the fixes that no fresh reviewer saw, and the open Agent rulings. The
outcome is `Clean`, `Cap reached`, or `Incomplete: <reason>`. The reasons that
this section names are `validation failed on the branch`, `evidence too long`,
`time limit`, and `no trusted publisher`. Other early stops of section 11 use a
short reason of their own.

### Rulings

- Fix accepted Critical and Important findings as usual. Fix correctness
  findings first, each with a test that fails and then passes. Fix structural
  findings next, proven by a green suite.
- Defer every Minor finding.
- Rule on every other item yourself: each decline, each deferral, and each
  "Declined to judge" item. A decline cites a line, fact, or requirement. Each
  Agent ruling states its cost if wrong.
- An Agent ruling is any ruling that the interactive loop would ask the author
  to approve. This includes each Minor deferral. Apply it, and record it as
  waiting for the author's ruling.
- A regrade (section 4 step 5) is an Agent ruling. The regraded finding is then
  deferred as Minor. For a fix-caused finding, choice 1 and choice 3 are Agent
  rulings, on the fix-caused finding's Fixed row. Choice 2 is a normal fix.
- Each Agent ruling gets its normal row in the Fixed, Declined, or Deferred
  table. The last cell of the row starts with the exact text
  `Agent ruling, awaiting the author:`, then the reason and the cost if wrong,
  in the cell forms of `assets/evidence-template.md`. A deferral ends with
  `Follow-up: not filed`.
- While any Agent ruling is in the evidence, the Result line ends with
  `Awaiting a ruling: <IDs>.` for every outcome, not only for `In progress`.
- "For you to check" has one line for each Agent ruling, with its ID, the
  ruling, the reason, and the cost if wrong.
- A later interactive run asks the author about each open Agent ruling, as "Open
  Agent rulings" in section 3 says.

### Limits

- The three-round cap stays as it is.
- Without a deadline, the round cap is the only limit.
- With a deadline, check the clock with `date` against it before each reviewer,
  each fix, and each push. The pi-subagents run timeout does not count the time
  that a reviewer waits for a supervisor reply. So the run timeout alone cannot
  keep the deadline, and the loop keeps the deadline itself:
  - Do not start a reviewer that cannot get 10 minutes before the deadline. Stop
    with `Incomplete: time limit`.
  - Start each reviewer with a run timeout that ends at the deadline.
  - Wait with `subagent_wait({ id, timeoutMs })`, where `timeoutMs` ends at the
    deadline. `subagent_wait` can return early, for example for a supervisor
    request. On each return, check the reviewer's state and the clock. When the
    reviewer is done, use its result. When the return is early, answer the
    request as the caller's reviewer rules say, and wait again for the time that
    remains.
  - Only at the deadline, or on a cap signal, stop a reviewer that still runs,
    with `subagent_stop({ ids: ["<run id>"] })`. A stop is a request. It does
    not prove that the reviewer ended.
  - After the stop, wait with `subagent_wait({ id, timeoutMs })` until the
    reviewer reaches a final state or 2 minutes pass. Handle early returns as
    above. The 2 minutes are only the cutoff for using the report file. At the
    cutoff, read only this attempt's report file, as section 5 says. The file
    counts only when it ends with the completion marker, so a partial file never
    counts, even when the reviewer still runs.
  - Start no replacement reviewer while a stopped reviewer is active. After you
    write the evidence, keep waiting until each stopped reviewer reaches a final
    state, and handle early returns as above. Only then return to the caller. A
    hard timeout of the session can still end this wait.
- At the deadline, or when the Cap warning or the pi-subagents checkpoint comes,
  start no new reviewer and no new fix. Stop any running reviewer as above. Push
  only work that passed validation. Write the evidence with outcome
  `Incomplete: time limit`, and return. This is a best-effort handoff. A hard
  timeout can still end the session before the evidence is written. The next run
  then recovers from the report comments and the `In progress` evidence.

### Models

When the project has no model rules, the allowed models are the most capable
available model of each model family. Section 5 then changes family between
rounds. A project reviewer override, such as
`subagents.agentOverrides.reviewer`, names one model, so it gives one family.
Say so in the Result line, as section 5 says. A project that wants rotation
names models from several families in `AGENTS.md`.
