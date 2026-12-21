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
   picks the correction in a fixed order (see "Fix-caused findings"). In an
   interactive run, the author picks in the normal ruling request. In an
   unattended run, the agent picks and records an Agent ruling.
4. **Trust the platform.** The issue's data-loss exception alone keeps four of
   its own examples Critical (R2-3, R4-2, R4-1, R5-1): each one can make
   `cleanup` remove unmerged or changed work. The maintainer chose this rule: a
   setup that makes the platform itself report a wrong state is Minor, also for
   data loss, when the code does what the platform's own safe command does with
   that state. The exception still applies when the code is less safe than that
   command, or when the trigger is realistic.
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

A Critical or Important finding without these two fields is not complete.

**Realistic trigger.** A trigger is realistic when one of these can make it:

- the software under review, or a caller that the requirements name;
- a normal user setup, with default or common configuration;
- untrusted input that crosses a trust boundary.

A trigger that needs a deliberately unusual local setup is Minor. Examples are
Git replace objects or graft files, changed fetch ref mappings, hidden index
flags such as assume-unchanged or skip-worktree, `status.showUntrackedFiles=no`,
hard links into installed files, and control characters in paths. An input that
no caller makes is also Minor.

**Silent data loss.** If the trigger makes the software lose or overwrite user
data and tell nobody, the finding keeps its severity, also with an unusual
setup. One exception applies: **trust the platform**. Some setups make the
platform itself report a wrong state. For example, a graft can make Git report
an unmerged tip as merged. In that case, the finding is Minor when the code is
no less safe than the platform's own safe command for the same state, for
example `git branch -d` or `git worktree remove`. The reviewer names that
command in the finding. When the code is less safe than the command, or when it
has its own logic error, the exception does not apply.

**Planned caller.** For code that nothing calls yet, judge the trigger by the
planned caller that the requirements name. The lack of a caller does not lower
the severity by itself.

**Cost if wrong.** Fail-closed behavior lowers the severity by one level.
Fail-closed means that the software stops with a clear error and changes
nothing. A failure that is silent, loses data, or crosses a security boundary
keeps its level.

**Smallest mechanism.** For each correction, the reviewer says whether it adds a
new mechanism: a new branch, mode, flag, configuration check, or guard layer.
When the trigger is Minor, or a documented limit answers the finding, the
reviewer gives the documented limit as the correction. When a finding is in code
that an earlier round's fix added, the reviewer names that earlier finding ID.
It also says whether a revert of that fix, with a recorded known limit, is the
smaller correction.

The "Declined to judge" rules do not change. A finding with an unusual-setup
trigger is a Minor finding, not a "Declined to judge" item, because the reviewer
can grade it.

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
  Critical or Important, unless it loses user data silently".

### Loop rules in `SKILL.md`

`skills/pr-review-loop/SKILL.md` changes in these places.

**Terms.** Add two terms:

- **Fix-caused finding:** a Critical or Important finding in code that an
  earlier round's fix added or changed.
- **Known limit:** an edge case that the PR does not handle on purpose. The PR
  records it in the evidence and next to the code.

**Section 4 step 5 (propose a ruling).** Add: when a Critical or Important
finding has no trigger or cost, or its trigger is not realistic by the Severity
rules, propose a regrade to Minor with the reason. A regrade is a ruling. In an
interactive run, the author approves it. In an unattended run, it is an Agent
ruling, and the Minor finding is deferred as usual.

**Fix-caused findings.** Add a subsection to section 4 after step 6. Choose the
correction in this order:

1. **Revert the earlier fix and record a known limit.** Use this when the
   earlier finding is Minor by the Severity rules.
2. **The smallest change that corrects the fix.**
3. **A new mechanism.** Use this only when neither of the first two works.

In an interactive run, the agent can make choice 2 without waiting, as for other
Critical and Important fixes. A revert changes an earlier ruling, so the author
picks choice 1 or 3 in the ruling request. The request gives the choices and a
recommendation. In an unattended run, the agent picks and records the choice as
an Agent ruling on the finding's Fixed row.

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

| Finding                                         | Old grade | New grade | Reason                                                                            |
| ----------------------------------------------- | --------- | --------- | --------------------------------------------------------------------------------- |
| R2-3, R4-2: replace objects and graft files     | Critical  | Minor     | Unusual setup. Data loss, but trust the platform applies (`git branch -d`).       |
| R4-1, R5-1: hidden untracked files, index flags | Critical  | Minor     | Unusual setup. Data loss, but trust the platform applies (`git worktree remove`). |
| R5-2: configured fetch ref mappings             | Critical  | Minor     | Unusual setup, no data loss.                                                      |
| R6-1: hard link into the installed tree         | Critical  | Minor     | Unusual setup.                                                                    |
| R2-6: tab in a worktree path                    | Important | Minor     | Patchmill never makes such a path, and the scripts fail closed.                   |
| R1-8: apostrophe in `TMPDIR`                    | Important | Minor     | Unusual setup, no data loss.                                                      |

For R2-3 to R5-1, the Minor grade holds only when `cleanup` is no less safe than
the named Git command for the same state. The reviewer checks that in the
finding. A finding where `cleanup` removes unpushed work in a normal setup stays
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
- Direct inspection: each rule in "Design" is in the named file, and the #497
  examples grade as the table says when a reader applies the text.

## Visual explanation

How a finding moves through the new rules:

```mermaid
flowchart TD
    F[Reviewer finds a problem] --> T{Trigger realistic?<br/>own code, named caller,<br/>normal setup, untrusted input}
    T -- no --> D{Silent loss of user data?}
    D -- no --> M[Minor: does not block]
    D -- yes --> P{As safe as the platform's<br/>own safe command?}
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
    X -- yes --> O["1. Revert + known limit, if earlier finding is Minor<br/>2. Smallest correcting change<br/>3. New mechanism, last"]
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
