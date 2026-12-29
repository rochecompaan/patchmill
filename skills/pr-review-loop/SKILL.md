---
name: pr-review-loop
description:
  Run a limited number of fresh-reviewer review and fix rounds on an open pull
  request, ask only about findings that need a decision, then write a short
  handover and the evidence in the PR description. Use before requesting human
  review, and again after pushing code changes to a reviewed PR. A caller such
  as Patchmill can run it unattended.
---

# PR Review Loop

Run a bounded loop of fresh agent reviews and fixes on an open pull request. Fix
what the reviewers find without asking, hold the few items that need a person,
and write one short handover into the PR description. A human reviewer can then
trust that the PR had full reviews with fixes, and spend their time on the
decisions, the design, and what smells off.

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
- **Round:** one fresh review of the whole branch, followed by fixes. Round
  numbers keep counting across runs.
- **Round limit:** the most rounds that one run can have. See section 2.
- **Reviewed commit:** the head commit when a round starts.
- **Finding ID:** `R<round>-<number>`, such as `R2-3`. IDs never change. This
  rule applies to every item in the evidence:
  - A reviewer issue gets the reviewer's issue number.
  - "Declined to judge" items get the next numbers after the highest issue
    number of that round, in the order that the report lists them.
  - IDs have no other form. Never add letters or other parts, such as `R1-N1`.
  - An item that repeats an earlier open, declined, or `Not graded` item without
    new evidence gets no new ID and no row. The round's Findings cell in the
    rounds table names it by its earlier ID, for example `4 (repeats R1-3)`.
- **Open decision:** an item of the **Ask** group (section 4) that the author
  has not answered. It has a row in the Open table.
- **Handover:** the part of the evidence above the review log. See section 9.
- **Fix check:** one fresh review of only the fixes that no reviewer has seen.
  It is not a round. See section 7.
- **Design baseline:** the document that the reviewer compares the change with.
  See section 2.
- **Agent ruling:** the old form of an unanswered item, from an earlier version
  of this skill. Its row has a last cell that starts with
  `Agent ruling, awaiting the author:`.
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

- Never skip an item of the **Ask** group without the author's answer. Without
  an answer it stays an open decision.
- Never ask between rounds. Send all questions in one message, after the last
  round, and never offer "approve all".
- Never review your own fixes in place of a fresh reviewer.
- Never squash, rebase, amend, or force-push during the loop. Every fix commit
  stays on the branch so every commit link in the evidence works.
- Never create an issue the author did not pick.
- Only one writer works in the checkout at a time.
- Write one evidence section in the PR body. The only PR comments the loop posts
  are the full reviewer reports, one per round, each collapsed. Never reply to
  them or discuss findings in comments.
- Every finding appears in the evidence once, including open, declined, and
  deferred ones.
- **Closing reference rule.** In all text that the loop writes to the PR body
  and to report comments, write the `#` of an issue reference (`#N` or
  `owner/repo#N`) as `\#` when it follows a closing keyword (close, closes,
  closed, fix, fixes, fixed, resolve, resolves, resolved) and whitespace. For
  example, write `Closes \#12`. Markdown still shows `#`. A host or a caller
  that reads closing references then does not see one in the evidence.

## Writing for people

Your messages to the author, the open decisions, the evidence, and follow-up
issues go to a reader who has not seen the review: not the code you read, not
the reviewer's report, and not earlier rounds. Write so that reader can follow
each item without them.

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
hides run and round numbers, IDs, recovery, and the evidence format. The caller
never parses the evidence tables.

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
- **Round limit:** the most rounds of this run.
- **Deadline:** given when the session has a time cap.
- **Design approval:** `approved` when a person approved the design documents of
  this change, or `none`. Without this fact, use `none`, unless the author says
  in the chat that they approved the design.

With a caller, section 12 applies. The loop then asks nobody: the caller does.

The loop returns to the caller:

- the outcome: `Clean`, `Cap reached`, or `Incomplete: <reason>`;
- the evidence head;
- the open decisions, each with the full text of section 10;
- whether a Critical finding is still open and the loop recommends a fix;
- the fixes that no fresh reviewer saw.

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

Find the **round limit**. Use the first of these: the caller's limit, the number
that the author gives in the chat, `review.maxRounds` in
`patchmill.config.json`, a number in `AGENTS.md`, and 5. The limit is a whole
number from 1 to 20. For any other value, tell the author before round 1 and ask
for a correct one.

Find the **design baseline**. Use the first of these that exists:

1. the design page, when the design approval is `approved`. The spec or the plan
   links it;
2. the spec;
3. the issue, or the PR description when there is no issue.

A page can change after its approval. When the page lists changes "since this
design was approved", nobody approved those changes. Compare with the page as it
was approved, without the changes that it lists, and name those changes in the
"Design" part of the handover. When the page was first made after the approval,
or you cannot tell what was approved, use the spec.

A missing design page or spec is normal. It is never a finding, and it never
stops the loop.

## 3. Read the existing evidence

Count the lines of the PR body that consist of exactly
`<!-- pr-review-loop:start -->` or exactly `<!-- pr-review-loop:end -->`. A
marker inside other text on a line does not count.

- Neither marker: there are no earlier findings in the body.
- One of each, start before end: read the section. Its tables are in the
  collapsed review log. Earlier findings are the rounds table and the Open,
  Fixed, Declined, and Deferred tables.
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
  the sections that section 4 step 4 requires. A report from an older version of
  this skill has no "Differences from the design" section. It is still a trusted
  report comment.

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
- Never give a new round a number that a report comment already uses, also when
  the comment has no row in the rounds table.
- If the evidence outcome is `In progress`, the run that wrote it did not
  finish. Start a new run.

The trigger for this run is the caller's trigger, or the author's words if they
gave a reason when they started the skill. Otherwise use `initial` for run 1 and
`new commits` for later runs.

### Items from earlier runs

- **Open decisions** stay open during the rounds. Ask about them with the new
  ones at the end of this run (section 10). A row that starts with `Answered:`
  needs no new question. Before round 1, make its fix as below, or file its
  issue as section 10 says.
- When the author starts the skill only to answer open decisions, do the checks
  of section 1. When the outcome in the evidence is `Clean` or `Cap reached`,
  and the evidence head is the PR head, go directly to "After the answers" in
  section 10. This is not a new run. Otherwise the review is out of date: do
  only step 1 of "After the answers", and then start a normal run.
- **Old Agent rulings, and findings of a report comment that has no row in the
  rounds table,** have no answer from the author. Sort each one into a group, as
  section 4 says, and act on it. Keep its ID. An item that the change no longer
  has needs no question: record why in its row, and remove the old prefix.
- Make the fixes of these items before round 1. Skip a fix when a later change
  already removed the problem. Validate the new head once, and push with the
  check of section 4 step 8 against the PR head from section 1. Then write the
  evidence with outcome `In progress`. Round 1 reviews the fixes.

## 4. Run each round

Repeat these steps until a stop condition in section 7 is met.

1. **Record the reviewed commit:** `git rev-parse HEAD`.
2. **Validate, round 1 only.** In round 1 of a run, run the validation commands
   on the reviewed commit, as section 8 describes. When section 3 already
   validated this commit, use those results. In later rounds, the previous
   round's step 7 already validated this commit. If a command fails on the
   branch but not on the merge base, the branch is not ready for review: stop
   early before starting a reviewer, and ask the author to fix the branch and
   run the skill again.
3. **Start a fresh reviewer.** See section 5. Fill in
   `references/reviewer-prompt.md`:
   - `{{PR_DESCRIPTION}}`: the PR body, without the evidence section;
   - `{{REQUIREMENTS}}`: the issues, spec, and plan from section 2;
   - `{{BASE_SHA}}`: `git merge-base origin/<baseRefName> <reviewed commit>`;
   - `{{REVIEWED_SHA}}`: the reviewed commit;
   - `{{DESIGN_BASELINE}}`: the kind of baseline from section 2, and its path or
     text;
   - `{{EARLIER_FINDINGS}}`: the rounds and the Fixed, Declined, and Deferred
     tables from earlier rounds of this and earlier runs, or `none`;
   - `{{OPEN_DECISIONS}}`: the Open table, or `none`;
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
5. **Sort the findings.** Put every finding, and every "Declined to judge" item,
   into one of the groups in "The four groups" below. Give each one an ID by the
   Finding ID rule in "Terms".
   - An item that repeats an earlier open, declined, or `Not graded` item, and
     names no code change or new evidence, gets no new ID and no table row. The
     round's Findings cell names it by its earlier ID.
   - When it names a code change or new evidence, treat it as new, and name the
     earlier ID in the finding.
   - When a finding has no trigger or no cost if wrong, find them in the code
     before you sort it. A missing field is never a reason for a lower grade.
6. **Act on each group.**
   - **Fix:** correctness findings first, then structural findings, then Minor
     findings. See section 6.
   - **Ask:** add a row to the Open table, with your recommendation. Do not
     change the code for it, and do not wait. Continue with the round.
   - **Left out** and **Routine:** add a row to the Declined table, with the
     reason. The reason cites a line, fact, or requirement. For a **Left out**
     item it starts with `Left out:`, so that a later run can list the item in
     the handover again. A "Declined to judge" item has severity `Not graded`.
   - In a chat, you can tell the author in a few plain lines what the round
     found and fixed. Do not ask anything, and do not wait for a reply.
7. **Validate** on the new head (section 8). Skip this when the round made no
   commits.
8. **Push.** Check that `git ls-remote origin refs/heads/<headRefName>` still
   prints the reviewed commit. If it does not, someone else pushed: stop early
   without pushing. Otherwise run `git push origin HEAD:<headRefName>`. Skip the
   push when the round made no commits.
9. **Record the round.** Unless the run stops here, write the evidence as
   section 9 describes, with outcome `In progress`. A later session can then
   pick up the run from the PR alone.

### The four groups

The first group that matches applies.

| Group        | Items                                                                                                 | What happens                                 |
| ------------ | ----------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **Ask**      | See the list below                                                                                    | Held for the handover, with a recommendation |
| **Fix**      | Every other item that the loop wants to fix                                                           | Fixed at once and recorded                   |
| **Left out** | A capability, requirement, or check that the reviewer raised and the requirements exclude or postpone | One line in the handover, no question        |
| **Routine**  | Every other item that the loop sets aside, such as one with no realistic trigger                      | Recorded in the review log, with a reason    |

First decide what is right for the item: **fix** it or **skip** it. Skip an item
when the requirements already decide against it. Then check only the rules for
that choice. An item is in the **Ask** group when at least one of them is true:

1. **Skip:** the item is Critical or Important. This includes a proposed lower
   grade.
2. **Skip:** the requirements do not decide the item, and skipping it gives up a
   capability or a clear maintainability improvement.
3. **Skip:** the cost if wrong is lost user data, a security exposure, or an
   action on the wrong target. The case must have a realistic trigger or lose
   user data silently, as the Severity rules define them, with their "trust the
   platform" exception. This applies also when the requirements exclude the
   item.
4. **Fix:** the fix goes against the design baseline, an ADR, or a process rule.
5. **Fix:** the fix adds a new mechanism, reverts an earlier fix, or changes
   what users see in a way that the requirements do not ask for. A correction of
   wrong text is a normal fix.
6. **Either:** the loop has checked the code and the requirements, and still
   cannot tell what is right. Never ask about a fact that the loop can check.

- "New mechanism" has the meaning of the Smallest mechanism rule in
  `references/review-criteria.md`. A correction that restores something the PR
  removed, or that uses a pattern the project already has, is not a new
  mechanism.
- A "Declined to judge" item can go in any group. When it is a real problem with
  a small correction, such as two documents that contradict each other, fix it.
- Do not skip a Minor finding only because it is Minor. When its fix is larger
  than the finding is worth, use **Ask** or **Routine**, by the rules above.
- An instruction of the author, such as "leave out Windows support", decides the
  items that it covers. Do not ask about them. Rule 3 is the exception: ask
  about such a risk, unless the author has already decided on that same risk.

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
3. **A new mechanism.** Use this only when neither of the first two works.

Choice 2 is a normal fix. Choices 1 and 3 are **Ask** items: the open decision
gives the choices that work and a recommendation.

**Recording a known limit.** When a revert makes a known limit:

- The earlier finding's Fixed row keeps its ID. Its Fix cell gets
  `reverted by <sha> (known limit: <limit>)`.
- The fix-caused finding gets a Fixed row with the revert commit as its fix.
- The revert commit adds a short comment next to the code, or a line in the docs
  that describe the code, that names the limit.
- "Left out" in the handover gets one line for each known limit.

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

- **Clean round:** the round has no Critical or Important finding in the **Fix**
  group. A round with no findings at all is clean, so a clean first round ends
  the run after one review. Minor findings and open decisions do not start
  another round.
- **Cap reached:** this run has had as many rounds as the round limit. Fix the
  findings of the last round, validate, and push as in every round.

Never decline an item because no rounds are left.

### Fix check

When the run ends with fixes that no fresh reviewer has seen, run one fix check.
Skip it when those fixes change only documentation or comments.

- Start one fresh reviewer as section 5 says, with the same prompt. The review
  scope is `git diff <last checked commit>..HEAD` and the code that those
  commits touch. The last checked commit is the last one that a round or a
  completed fix check read. So a check also covers the fixes of an earlier check
  that failed or was skipped.
- The fix check is not a round. It gets no round number and no row in the rounds
  table, and its report is not posted. Write its result in the "Fix check" line
  of the review log.
- Its findings continue the numbers of the last round. Do not fix them. A
  Critical or Important finding becomes an open decision. The others get a
  Declined row whose reason starts with `Found by the fix check, not changed.`
- If the reviewer fails twice, the result is `not completed`. The run keeps its
  outcome, and the handover names the fixes that nobody reviewed again.

Then ask for decisions (section 10), which also writes the evidence.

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
     the remote branch. This is the last pushed fix commit, also when the fix
     came after the final round, for example from the answers. Without such a
     fix, it is the commit the final round reviewed. Never name a commit that
     was not pushed.
   - Compare it with `headRefOid` from a fresh `gh pr view` and name the PR head
     in the note when it differs.
   - **Last reviewed commit:** the commit the final round's fresh reviewer saw.
     When the evidence head differs, only fix checks read the fixes between
     them, or nobody read those after the last checked commit. The review note
     says which. If the final round has no usable fresh review, use
     `No fresh reviewer completed a review of this commit.` as the review note
     instead.
   - **Result:** this run's outcome and number of rounds, and the counts of
     fixed, declined, deferred, and open findings across all runs. While the
     Open table has rows, end the line with `Open decisions: <IDs>.` for every
     outcome.
   - **Handover:** write its parts in this order, and leave out an empty part:
     1. **Decisions for you:** the open decisions, in the format of section 10.
     2. **Try this:** what to open, run, or click to see the change work. Link
        the screenshots that the PR has. When the change is visible and there
        are none, take them if the project has a way to do that.
     3. **Design:** the baseline, then each difference from it that the last
        report on the whole branch lists. A report with a narrow scope does not
        check the design, so remove a difference only when a later commit
        removed it. Then add the reviewers' callouts that still apply. When the
        design approval is `none`, start with
        `Nobody has approved this design yet.` and link the design page, or the
        spec when there is no page. When a design page or a spec was approved,
        say that instead.
     4. **Left out:** one line for each **Left out** item and each known limit,
        from all runs.
     5. **Handled without you:** one line with the counts, such as
        `14 findings fixed and 6 set aside. The review log below has each one, and you can reopen any of them.`
        Add the fixes that no fresh reviewer saw, and why.
   - **Review log:** add this run's rows to the rounds table and its findings to
     the Open, Fixed, Declined, and Deferred tables, after the earlier rows. The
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

## 10. Ask for decisions

First check each open decision against the evidence head, also those of earlier
runs. When a later change removed the problem, move its row to the Fixed table,
and name the commit that removed it. Then write the evidence, so that an
interrupted session loses nothing.

With no open decisions, tell the author that the run is done and what the
handover says. Otherwise send one message with every open decision, and end it
with this line: `Answer each item, or reply "go with your recommendations".`

The author must be able to decide from the text alone. Never send the author to
the report, and never ask with only an ID and a short label. Write each item in
this format, as "Writing for people" describes. The handover and the text for a
caller use the same format:

```markdown
**R3-3 (Important, recommended: leave as it is): <short title>**

- What happens now: <the behavior, with a concrete case: what someone does and
  what goes wrong>.
- Why it matters: <who is affected, when, and how likely or how bad it is>.
- Fix: <what this PR would change, and how large the change is>.
- Otherwise: <what happens without the fix, and whether you propose an issue>.
- Recommendation: <choice>, because <the line, fact, or requirement>.
```

When the loop recommends a lower grade, the item names both grades and the
reason. When the fix is outside the scope of the PR, recommend a separate PR or
an issue. An issue is one of the choices of an item. Do not ask about issues in
a separate question.

### After the answers

1. **Save the answers first.** Record each answer and its reason in the row of
   its item, and keep the ID. Move an item to leave to the Declined table, and
   an item to defer without an issue to the Deferred table. An item to fix, or
   to file as an issue, stays in the Open table with `Answered: fix it.` or
   `Answered: file an issue.` An item with no answer stays open. Write the
   evidence before you change any code.
2. **Make the fixes** that the author chose, as section 6 says. Validate the new
   head, and push with the check of section 4 step 8 against the evidence head.
   Only then move each item to the Fixed table. When a fix fails, its row stays
   open and says why.
3. **Run one fix check** (section 7), also when the run has reached its limit.
4. **Create only the issues that the author picked,** following the project's
   GitHub rules, with `gh issue create`, or on Forgejo with the command in
   `references/hosts.md`. Then move each item to the Deferred table with its
   issue number.
5. **Do section 10 again from the start,** for the items that are still open and
   for new ones from the fix check.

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
pushed in the Fixed table, or in its Open row when it came from an answer, with
`not pushed: <reason>` in place of a commit link. The evidence then never links
to a commit the PR does not have. Tell the author what happened, what to do
next, and which decisions are open. When a local commit is not pushed, say that
the next run can start only after the author pushes or removes it (section 1).

## 12. Run for a caller

Use this section when another skill calls the loop, for example in a Patchmill
Issue run. The loop then asks nobody, also when a maintainer is present. It
never waits for an answer, and never posts questions or discussion on the PR or
the issue. The only comments are the round reports. It creates an issue only
when the caller brings an answer that picks one. The rules for sorting, fixing,
and stopping do not change. The loop returns the open decisions, and the caller
decides who answers them.

When the caller brings the answers, follow every step of "After the answers" in
section 10, with the issues that the author picked. The loop then returns to the
caller again, with the decisions that are still open.

| Step in the normal loop                                               | With a caller                                                                                                          |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Section 1 or 3 stop: no PR, dirty tree, head mismatch, broken markers | Stop and return the reason. Do not edit the PR.                                                                        |
| Section 2: the validation commands are not clear                      | Use `AGENTS.md`, project docs, and CI workflows. Record each unknown command as `not run` with the reason. Do not ask. |
| Section 2: no models and no model rules                               | Use the most capable available model of each available model family. Do not ask.                                       |
| Section 3: two trusted report comments for one run and round          | Stop and return the reason.                                                                                            |
| Section 4 step 2: round 1 validation fails because of the branch      | Stop early with `Incomplete: validation failed on the branch`.                                                         |
| Section 9 step 2: the account that posts comments is not trusted      | Stop with `Incomplete: no trusted publisher`.                                                                          |
| Section 9 step 5: the body is too long                                | Stop with `Incomplete: evidence too long`. Return the evidence section to the caller.                                  |
| Section 10: ask for decisions                                         | Return the open decisions to the caller.                                                                               |
| Section 11: tell the author what happened                             | Return the reason and the next step to the caller.                                                                     |

The reasons that this section names are `validation failed on the branch`,
`evidence too long`, `time limit`, and `no trusted publisher`. Other early stops
of section 11 use a short reason of their own.

### Limits

- Without a deadline, the round limit is the only limit.
- With a deadline, check the clock with `date` against it before each reviewer,
  each fix, and each push. The pi-subagents run timeout does not count the time
  that a reviewer waits for a supervisor reply. So the run timeout alone cannot
  keep the deadline, and the loop keeps the deadline itself:
  - Do not start a reviewer that cannot get 10 minutes before the deadline. Stop
    with `Incomplete: time limit`. Skip a fix check that cannot get 10 minutes,
    and say so in "Handled without you". The outcome does not change.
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
