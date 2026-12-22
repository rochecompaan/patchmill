# pr-review-loop: severity criteria for unlikely edge cases

Issue: [#548](https://github.com/rochecompaan/patchmill/issues/548). Related:
[#534](https://github.com/rochecompaan/patchmill/issues/534) (the same problem
in Planning reviews), source issue #497 (PR #545).

## Intent

The implementation review of #497 ran six rounds in two loop runs. Most rounds
had Critical or Important findings, so no round was clean. Many findings had a
trigger that needs a hostile or unusual local setup, for example Git replace
objects, graft files, or hidden index flags. Others had an input that Patchmill
never makes. Each fix added a mechanism, and the next round found new problems
in that mechanism.

The reviewer grades by "real severity", but nothing tells it how likely a
trigger must be before a finding blocks the review. This change gives the
reviewer severity criteria and gives the loop a fix rule for findings in earlier
fixes. Unlikely edge cases then become Minor findings. Minor findings do not
block a round, so the loop can reach a clean round.

## Goals

- A Critical or Important finding states its trigger and its cost if wrong.
- A trigger that needs a deliberately unusual setup, or an input that no caller
  makes, is Minor by default.
- Silent loss of user data keeps its severity, unless the code is as safe as the
  platform's own safe command for the same state ("trust the platform").
- Fail-closed behavior lowers the severity.
- For a finding in an earlier round's fix, the loop prefers the smallest
  correction. That correction can be a revert of the earlier fix with a recorded
  known limit.
- The criteria live in one section that the Planning review of #534 can link to
  later.

## Non-goals

- No change to the round cap (three rounds for each run) or to the definition of
  a clean round (section 7 of the loop).
- No change to the Planning review. #534 owns that, including its
  `contract`/`local` split and its "split the issue" signal.
- No new evidence tables or outcome values.
- No code or test change. The loop is a skill made of Markdown files.

## Anti-goals

- Real bugs must not become "known limits". A finding whose trigger is realistic
  keeps its severity, also when it is in an earlier fix.
- Security findings must not drop to Minor. Untrusted input that crosses a trust
  boundary is a realistic trigger.
- Code that has no caller yet must not get a lower bar for good. The later pull
  request that wires it in reviews only its own diff.

## Decisions

The maintainer made these decisions in the planning conversation.

1. **Criteria from the issue.** The rules use criterion 1 (realistic trigger),
   criterion 2 (cost if wrong), and criterion 5 (smallest mechanism) from the
   issue.
2. **No separate reach criterion.** Criterion 3 (reach) is dropped. For code
   with no caller yet, the reviewer judges the trigger by the planned caller
   that the requirements name. The lack of a caller does not lower the severity
   by itself.
3. **Fix-caused findings use option (c).** Criterion 4 becomes part of the
   smallest-mechanism rule. There is no special stop. The loop continues up to
   the cap, with the new grading. For a finding in an earlier fix, the loop
   picks the correction in a fixed order (see "Fix-caused findings"). The
   smallest correcting change is a normal fix. A revert or a new mechanism needs
   a ruling: in an interactive run, the author picks in the normal ruling
   request, and in an unattended run, the agent picks and records an Agent
   ruling.
4. **Trust the platform.** The issue's data-loss exception alone keeps four of
   its own examples Critical (R2-3, R4-2, R4-1, R5-1): each one can make
   `cleanup` remove unmerged or changed work. The maintainer chose this rule: a
   setup that makes the platform itself report a wrong state is Minor, also for
   data loss, when the code does what the platform's own safe command does with
   that state. The finding keeps its severity when the code is less safe than
   that command, when the code has a logic error of its own, or when the trigger
   is realistic.
5. **#548 goes before #534.** The shared criteria live in
   `references/review-criteria.md` of `pr-review-loop`. #534 can link to that
   section from `planning-review.md`, as the planning skill already links to
   `../pr-review-loop/references/agent-notes.md` for its reviewer model.

## Approaches

1. **Rules in Calibration only** (as the issue says). This is the smallest edit.
   But `review-criteria.md` says that its rules govern where they overlap with
   the prompt. Its "Finding filters" ask only for "proven impact", and a
   hostile-setup trigger is a proven path. A rule in Calibration alone loses to
   the criteria file.
2. **A new "Severity" section in `review-criteria.md`, with a pointer from
   Calibration.** The governing file holds the rules. The prompt points to them
   and asks for the new fields in the report. #534 can link to the one section.
   **Chosen.**
3. **A separate `severity.md` reference file.** This adds a file that each
   caller must pass to the reviewer. The loop gives the reviewer only the prompt
   and `review-criteria.md`, so this adds a step for no gain.

For fix-caused findings, the conversation compared three options. (a) The author
or an Agent ruling picks stop, revert, or continue. (b) Unattended runs stop and
record a known limit. (c) The loop continues to the cap with stricter grading
and the smallest-mechanism rule. Option (b) can ship a realistic bug that a fix
introduced, labeled as a known limit. The new grading already removes most of
the chain, and the cap already limits the cost. The maintainer chose (c).

## Domain and architecture analysis

This change is not an architecture change. It changes the text of one skill. No
module, interface, seam, or persisted format changes. `GLOSSARY.md` mentions the
review evidence but does not define severity or findings, so no glossary entry
is necessary. No ADR applies.

Frontend design does not apply. The change has no browser-visible part.

## Design

### Severity rules

A new `## Severity` section in
`skills/pr-review-loop/references/review-criteria.md` holds these rules. It
comes after "Finding filters". The wording is general, so that a Planning review
can also use it.

**Required fields.** Each Critical or Important finding states:

- **Trigger:** who or what makes the bad input or state, and whether the
  software under review or its callers can make it in normal use.
- **Cost if wrong:** what goes wrong in production, and the cost of a fix after
  merge.

A Critical or Important finding without these two fields is not complete. For a
structural finding, the trigger is the change that adds the structure, and the
cost if wrong is the maintenance work that it causes. This keeps the existing
structural rules of `review-criteria.md` as they are.

**Realistic trigger.** A trigger is realistic when one of these can make it:

- the software under review, or a caller that the requirements name;
- a normal user setup, with default or common configuration;
- untrusted input that crosses a trust boundary.

A trigger that needs a deliberately unusual local setup is Minor by default,
when none of the realistic sources above can also make it. Untrusted input that
crosses a trust boundary is always realistic, so a security finding keeps its
severity also in an unusual setup. The silent-data-loss rule below can also keep
the severity. Examples are Git replace objects or graft files, changed fetch ref
mappings, hidden index flags such as assume-unchanged or skip-worktree,
`status.showUntrackedFiles=no`, hard links into installed files, and control
characters in paths. An input that no caller makes is also Minor by default,
under the same condition: none of the realistic sources above can make it.

**Silent data loss.** If the trigger makes the software lose or overwrite user
data and tell nobody, the finding keeps its severity, also with an unusual
setup. One exception applies: **trust the platform**. Some setups make the
platform itself report a wrong state. For example, a graft can make Git report
an unmerged tip as merged. In that case, the finding is Minor when the trigger
is an unusual setup and the code is no less safe than the platform's own safe
command for the same state, for example `git branch -d` or
`git worktree remove`. The reviewer names that command in the finding. When the
code is less safe than the command, or when it has its own logic error, the
exception does not apply. A realistic trigger that loses data silently always
keeps its severity.

**Planned caller.** For code that nothing calls yet, judge the trigger by the
planned caller that the requirements name. The lack of a caller does not lower
the severity by itself.

**Cost if wrong.** Fail-closed behavior lowers the severity by one level.
Fail-closed means that the software stops with a clear error and changes
nothing. This lowering does not apply to a failure that is silent, loses data,
or crosses a security boundary. Such a failure keeps the grade that the rules
above give it.

**Smallest mechanism.** For each correction, the reviewer says whether it adds a
new mechanism: a new branch, mode, flag, configuration check, or guard layer.
When the trigger is Minor, or a documented limit answers the finding, the
reviewer gives the documented limit as the correction. When a finding is in code
that an earlier round's fix added, the reviewer names that earlier finding ID.
It also says whether a revert of that fix, with a recorded known limit, is the
smaller correction.

The "Declined to judge" rules do not change. Report a finding with an
unusual-setup trigger in Issues, with the grade that these rules give it. It is
not a "Declined to judge" item, because the reviewer can grade it.

### Reviewer prompt

`skills/pr-review-loop/references/reviewer-prompt.md` changes in four places:

- **Calibration** points to the Severity section of `review-criteria.md` and
  says that it decides the severity.
- **The spec is a vision document** gets one sentence: a deliberately unusual
  local setup is not something a reasonable person expects the software to
  handle. The Severity section grades it.
- **Output format, Issues** adds two fields to each Critical and Important
  issue: the trigger, and the cost if wrong. For a finding in an earlier fix,
  the issue names the earlier finding ID.
- **Rules, Do not** adds: "grade a trigger that needs an unusual setup as
  Critical or Important, unless the Severity rules keep its severity".

### Loop rules in `SKILL.md`

`skills/pr-review-loop/SKILL.md` changes in these places.

**Terms.** Add two terms:

- **Fix-caused finding:** a Critical or Important finding in code that an
  earlier round's fix added or changed.
- **Known limit:** an edge case that the PR does not handle on purpose. The PR
  records it in the evidence and next to the code.

**Section 4 step 5 (propose a ruling).** Add a regrade rule. When the full
Severity rules make a Critical or Important finding Minor, propose a regrade to
Minor with the reason. The full rules include the silent-data-loss rule, so a
finding that keeps its severity there is never regraded. When a finding has no
trigger or no cost, the agent finds them in the code before it rules. A missing
field is never a reason for a lower grade.

A regrade is a ruling, and it always comes with a disposition. The proposal
names the new grade and what happens to the finding at that grade: fix, decline,
or defer, as for any Minor finding.

- In an interactive run, the author rules on the grade and the disposition in
  one item. If the author approves, the agent applies that disposition. If the
  author keeps the original grade, the finding is an accepted Critical or
  Important finding. The agent fixes it before validation, with the fix-caused
  order when it applies.
- In an unattended run, the regrade is an Agent ruling, and the Minor finding is
  deferred as usual.

The clean-round check of section 7 uses the grade after the ruling. A finding
that the author regraded to Minor does not stop a clean round. A finding whose
regrade the author rejected does. The clean-round rule itself does not change.

**Fix-caused findings.** Add a subsection to section 4 after step 6. Choose the
correction in this order:

1. **Revert the earlier fix and record a known limit.** Use this only when all
   of these are true:
   - the earlier finding is Minor by the Severity rules;
   - the revert removes the new finding;
   - the revert undoes no other accepted fix. One commit can fix several
     findings (section 6), so check the finding IDs of the commit. If the commit
     also fixes another accepted finding, revert only the part for the Minor
     finding, or use choice 2.
2. **The smallest change that corrects the fix, inside the existing mechanism.**
   A change that adds a new mechanism, as the Smallest mechanism rule defines
   it, is choice 3.
3. **A new mechanism.** Use this only when neither of the first two works.

**Step 6 (fix and ask) changes.** Today, step 6 fixes the proposed Critical and
Important findings before it asks the author. After this change, step 6 fixes
without waiting only the findings that need no ruling. Choice 2 needs no ruling.
These items wait for the author's ruling before the agent acts on them:

- a proposed regrade;
- a fix-caused finding where the agent proposes choice 1 or choice 3. A revert
  changes an earlier ruling, and a new mechanism is the costly choice.

The ruling request lists these items with the other items, in the existing
format. For a fix-caused finding, it gives the three choices and a
recommendation.

In an unattended run, the agent picks. Only the choices that need an interactive
ruling become Agent rulings: a regrade, choice 1, and choice 3. Choice 2 is a
normal fix. The Agent ruling for choice 1 or 3 goes on the fix-caused finding's
Fixed row, in the existing Fixed form of Agent rulings.

**Changing an applied Agent ruling.** Section 3 ("Open Agent rulings") gets one
rule. An unattended choice 1 or 3 already changed the code. When the author
confirms it, remove the prefix only, as today. When the author changes it, the
agent makes the change in a new commit. When the author changes several of these
rulings, the agent makes all their commits first. It validates the new head once
and pushes all the commits in one push before round 1 starts, with the guard of
section 4 step 8 against the PR head from section 1. Round 1 then reviews them.
If the push fails, the run stops early, and the evidence keeps each of these
rulings open. After the push, and before round 1 starts, the agent writes the
evidence with outcome `In progress`, so a later session sees the new rulings.
For example, the author can ask for choice 2 in place of a revert. The agent
then updates the evidence for every finding the choice touched:

- The fix-caused finding's Fixed row keeps its ID and gets the new fix commit.
- When the change undoes a revert, the earlier finding's Fix cell keeps its
  "reverted by" text and adds `restored by <sha>`. Its known-limit line leaves
  "For you to check", and the code comment or docs line for the limit goes.
- When the change makes a new revert, the known-limit rules below apply.

**Recording a known limit.** When a revert makes a known limit:

- The earlier finding's Fixed row keeps its ID. Its Fix cell gets
  `reverted by <sha> (known limit: <limit>)`. This uses the existing "reverted
  by" form of the evidence template.
- The fix-caused finding gets a Fixed row with the revert commit as its fix.
- The revert commit adds a short comment next to the code, or a line in the docs
  that describe the code, that names the limit.
- "For you to check" gets one line for each known limit.

**Section 6 (make fixes).** Add one rule: prefer the smallest fix. Do not add a
new mechanism for a Minor trigger when a documented limit answers it.

**Section 9 (evidence).** "For you to check" lists the known limits, after the
open Agent rulings.

### Other files

- `assets/evidence-template.md`: the `{{FIX_SHORT}}` value list names the
  `reverted by <sha> (known limit: <limit>)` form. Add a known-limit check item
  to "For you to check".
- `README.md` of the skill: one line under "What it does" says that reviewers
  grade by trigger and cost, and that fixes prefer the smallest mechanism.
- `.patchmill/skills/pr-review-loop/`: the installed copy, made with
  `npm run skills:sync`.

### Examples from #497

These show the expected grades under the new rules.

These show how the new rules grade some #497 findings. The grade is not fixed in
advance for the data-loss cases. The reviewer must compare the code with the
named safe command, and the grade follows from that comparison.

| Finding                                     | Old grade | New grade          | Reason                                                                                                                         |
| ------------------------------------------- | --------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| R4-2: graft file changes Git's ancestry     | Critical  | Minor              | Unusual setup. Git reports the wrong state, and `git branch -d` trusts the same answer.                                        |
| R2-3: replace objects fool a tree compare   | Critical  | Critical           | The squash-tree compare is `cleanup`'s own logic. `git branch -d` refuses a squash-only proof, so `cleanup` is less safe.      |
| R4-1, R5-1: hidden untracked files or edits | Critical  | Minor, if it holds | Unusual setup. Minor only if the reviewer shows that `git worktree remove` also treats that state as clean.                    |
| R6-1: write in place through a hard link    | Critical  | Critical           | Silent change to a file outside the tree. Git does not report a wrong state here, so trust the platform does not apply.        |
| R5-2: configured fetch ref mappings         | Critical  | Minor              | Unusual setup. Git reports the ref update in its output, so the change is not silent.                                          |
| R2-6: tab in a worktree path                | Important | Minor              | Needs an unusual checkout or configured worktree path. The scripts refuse to reuse or remove the worktree, so no work is lost. |
| R1-8: apostrophe in `TMPDIR`                | Important | Minor              | Unusual setup, no data loss.                                                                                                   |

A finding where `cleanup` removes unpushed work in a normal setup stays
Critical. That is silent data loss with a realistic trigger.

## Proof

This change is Markdown text for agents. It has no runtime behavior that a test
can call, so no new automated test is added. Text-only tests are excluded by the
Testing Value Gate. The checks are:

- `npm run skills:sync`, then `npm run skills:check`: the installed copy in
  `.patchmill/skills` matches `skills/`.
- `npm run lint`: Prettier and markdownlint pass.
- `npm test`: the existing skill installer tests pass. They list the
  `pr-review-loop` files.
- Direct inspection: each rule in "Design" is in the named file. A reader who
  applies the text to the #497 examples reaches the grades and the reasons in
  the table.
- Walkthroughs: a reader traces four cases through the final `SKILL.md` and
  `evidence-template.md`. They are an interactive revert, an unattended regrade
  and revert that a later author changes, a mixed round with one accepted
  blocker and one regrade, and a rejected regrade. Each walkthrough checks the
  fix order, who rules, and the outcome. It also checks which evidence rows and
  lines exist, and which must be absent. The plan lists the expected result of
  each case.

## Visual explanation

How a finding moves through the new rules:

```mermaid
flowchart TD
    F[Reviewer finds a problem] --> T{Trigger realistic?<br/>own code, named caller,<br/>normal setup, untrusted input}
    T -- no --> D{Silent loss of user data?}
    D -- no --> M[Minor: does not block]
    D -- yes --> P{Platform reports the wrong state,<br/>the code is as safe as the<br/>platform's own safe command,<br/>and has no logic error of its own?}
    P -- yes --> M
    P -- no --> K[Keep severity]
    T -- yes --> K
    K --> C{Fail-closed?}
    C -- yes --> L[One level lower]
    C -- no --> S[Severity stays]
    L --> B{Critical or Important?}
    S --> B
    B -- no --> M
    B -- yes --> X{In an earlier round's fix?}
    X -- no --> FIX[Smallest fix]
    X -- yes --> O["1. Revert + known limit: earlier finding Minor,<br/>revert removes the finding, undoes no other fix<br/>2. Smallest correcting change<br/>3. New mechanism, last"]
```

Where the rules live:

```text
skills/pr-review-loop/
├── SKILL.md                     # terms, regrade ruling, fix-caused order, known limits
├── README.md                    # one line
├── assets/evidence-template.md  # "known limit" fix form and check item
└── references/
    ├── review-criteria.md       # NEW "Severity" section (shared with #534 later)
    └── reviewer-prompt.md       # Calibration pointer, report fields, Do-not rule
```

## Planning review

### Review 1 (combined pass: spec and plan)

- Scope: this document, together with
  `docs/plans/2026-12-21-issue-548-pr-review-loop-set-criteria-so-unlikely-edge-cas-plan.md`.
- Reviewer: canonical `reviewer` agent, model `openai-codex/gpt-6.2-sol`,
  thinking `xhigh`, configured (user override in
  `.patchmill/pi-agent/settings.json`). Base revision `b585fda`.
- Reviewed body SHA-256: spec
  `e986f4f9ad71164be991ccbd09ce26450aeaeca4fba873015e14de01ab8cf532`, plan
  `6f9f93b52152a45505ac79bad03192bcbca168dd1003e4931faec8cf5049f774`. The plan
  was compared with that spec.
- Survey: the loop owns grading, rulings and evidence. The Severity section
  improves locality. No module, seam or adapter changes. Packaging tests cover
  the installed files, not the rules.
- Findings:
  - B1 (blocker, accepted): the example table contradicted the data-loss rule.
    The table now keeps R2-3 and R6-1 Critical and makes R4-1 and R5-1
    conditional.
  - B2 (blocker, accepted): a regrade could undo the exceptions. Regrades now
    use the full rules, and a missing field never lowers a grade.
  - B3 (blocker, accepted): the new rulings were not wired into step 6. Step 6
    now waits for a regrade, choice 1 and choice 3.
  - B4 (blocker, accepted): a revert could undo another accepted fix. Choice 1
    now has three conditions.
  - B5 (blocker, accepted): the verification missed the ruling paths. Task 4 now
    has walkthroughs.
  - S1 (suggestion, accepted): fields for structural findings.
- Confirmation (body SHA-256 spec
  `81fbe6a0489c9bf71cfd12bd72388cf969c98370782ed40b909ed8641156ad8d`, plan
  `c4bf79c463ea2028d95deb98320b7f8f1035c4b7a03a4187b0f7fb8a5ea8b790`): B1, B4
  and S1 resolved. B2, B3 and B5 partly open, and N1 (walkthrough after the
  sync) was new. All four were corrected after the confirmation.
- Inspection limits: Mermaid read as source. No live loop run.
- Outcome: `blocked`. The maintainer asked for a new Planning review.

### Review 2 (combined pass: spec and plan, on maintainer request)

- Scope: this document, together with
  `docs/plans/2026-12-21-issue-548-pr-review-loop-set-criteria-so-unlikely-edge-cas-plan.md`.
- Reviewer: canonical `reviewer` agent, model `openai-codex/gpt-6.2-sol`,
  thinking `xhigh`, configured. Base revision `b585fda`.
- Reviewed body SHA-256: spec
  `1b868245782b558748d39910ffe2094cfcfaa11f77f6e7152ba999fbe7478f91`, plan
  `28af15d3447b386b3766105c8165b1c9be2af239abc7f953d1b3e4e21d32e127`. The plan
  was compared with that spec.
- Survey: the grading policy and file ownership are sound. The earlier
  corrections are present.
- Findings:
  - B1 (blocker, accepted): an interactive regrade had no disposition. The
    regrade item now carries its disposition, and a rejected regrade is fixed.
  - B2 (blocker, accepted): a later change to an applied revert was not defined.
    The spec now has "Changing an applied Agent ruling" and `restored by <sha>`.
  - S1 (suggestion, accepted): the R2-6 reason now cites the real trigger.
  - S2 (suggestion, accepted): the short prompt rule defers to the Severity
    rules.
- Confirmation (body SHA-256 spec
  `5b300e7588357a80456706cea444643b15e50aed48580cd8950186831b2256d9`, plan
  `bca0bbb492f60d9d2c1af16a5ca71e4af24bb45b151ae15e4a623242d301b070`): B1 and S1
  resolved. N1 (blocker, accepted): push the changed-ruling commit before
  round 1. N2 (blocker, accepted): trust the platform only for an unusual
  trigger. One suggestion (accepted): `restored by` in the log's Fix cell. All
  were corrected after the confirmation.
- Maintainer ruling: the maintainer ruled that the corrections after the
  confirmation settle N1 and N2, without a further review.
- Inspection limits: Mermaid read as source. No live loop run.
- Final body SHA-256: spec
  `f09a5869949e36ee6696a16db4998beca940c3c95bc096d1bd87a22d0d63c322`, plan
  `90c10f9877396726af74a730354bee2f58b38936eda2282550c542d4559e8b85`.
- Outcome: `ready`.
