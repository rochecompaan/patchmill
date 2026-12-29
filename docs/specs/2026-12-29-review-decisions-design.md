# Ask the maintainer only about review items that need a decision

## Intent

The PR review loop asks the maintainer to approve almost every finding. The
maintainer nearly always agrees, so the questions cost time and hide the few
items that matter. In an Issue run the loop does the opposite: it never asks,
also when the maintainer is present. The maintainer then finds open rulings on
pull requests that are already merged.

The loop must fix what it finds without approval, ask only about items that need
a person, and end with one short handover.

## Evidence

The numbers come from sessions between 20 November and 28 December 2026, sorted
by hand, so they are approximate.

- The maintainer ruled on about 335 findings and changed about 10 outcomes (3%).
- 41 replies were "approve all". They covered about 250 findings.
- No change overturned a Critical or Important fix that the loop had made.
- 8 of the 10 changes were items that the loop wanted to skip and the maintainer
  wanted done.
- 13 of 16 pull requests from Issue runs were merged with open Agent rulings.
- 9 of those 16 reached the limit of three rounds.

## Decisions already made by the maintainer

1. The loop fixes findings without approval.
2. The limit is five rounds, and it is configurable.
3. In interactive work, the design review happens before the code. In unattended
   runs, it happens when the pull request is ready for the maintainer.
4. The review must not assume that a design review or its artifacts exist.
   Without them, it measures the design against the spec.

This spec changes the existing `pr-review-loop` skill. It does not add a second
review skill.

## Behaviour

### 1. What the loop does with each finding

The loop sorts each finding and each "Declined to judge" item into one group.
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
4. **Fix:** the fix goes against the design baseline (section 3), an ADR, or a
   process rule.
5. **Fix:** the fix adds a new mechanism, reverts an earlier fix, or changes
   what users see in a way that the requirements do not ask for. A correction of
   wrong text is a normal fix.
6. **Either:** the loop has checked the code and the requirements, and still
   cannot tell what is right. Never ask about a fact that the loop can check.

A "Declined to judge" item can go in any group, also **Fix**.

A Minor finding whose fix is larger than the finding is worth goes to **Ask** or
**Routine** by the same rules. The loop does not defer a Minor finding only
because it is Minor.

A held item does not stop the loop. The loop continues with the other findings,
and tells each later reviewer which items are held.

### 2. When the loop stops

- **Clean:** a round has no Critical or Important finding that the loop will
  fix. The existing severity rules already make a finding Minor when its trigger
  is not realistic, so unlikely edge cases do not cause another round.
- **Cap reached:** the run has had the maximum number of rounds.

When a run ends with fixes that no reviewer has seen, a fresh reviewer does one
**fix check**. It reads only those fixes and the code they touch. It is not a
round. The loop skips it when the fixes change only documentation or comments.

The loop does not fix what the fix check finds. An open Critical or Important
finding from the fix check goes to **Ask**, and the others go to the review log.

### 3. The design check

Each reviewer also compares what was built with the **design baseline**. The
baseline is the first of these that exists:

1. the design page, when a maintainer approved it;
2. the spec;
3. the issue, or the pull request description when there is no issue.

The report gets a "Differences from the design" section. It lists differences in
public interfaces, configuration, stored data, user-visible behaviour, domain
terms, new modules, and new dependencies. A missing design page is normal and is
not a finding. The section names the baseline that the reviewer used.

A difference that breaks a requirement is a finding. Any other difference goes
in the handover, so that the maintainer sees it.

### 4. The handover

The handover replaces "For you to check" at the top of the review evidence. It
has these parts, and leaves out an empty one:

1. **Decisions for you:** the **Ask** items. Each one says what happens now, why
   it matters, what the fix would change, and what the loop recommends. A reader
   who has not seen the review can decide from the text alone.
2. **Try this:** what to open, run, or click to see the change, with screenshots
   when the change is visible.
3. **Design:** the baseline, and the differences from it. When no person has
   approved the design, this part says so and links the design page, or the spec
   when there is no page.
4. **Left out:** one line for each **Left out** item, so that the maintainer can
   ask for one.
5. **Handled without you:** one line with counts and a link to the review log,
   for example "14 findings fixed and 6 set aside". The maintainer can reopen
   any item.

### 5. Who answers, and when

| Where the loop runs                                    | What happens to **Decisions for you**                                       |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| In a chat with the author, without Patchmill           | The loop asks once, after the last round                                    |
| Interactive Issue run, in the Console or a Web session | The worker asks through the Guidance wait. The pull request stays a draft   |
| Unattended Issue run                                   | Nobody is asked. The handover is on the pull request and in the run summary |

There are no questions between rounds. The loop sends all questions in one
message and never offers "approve all". The author can still answer in one line,
for example "go with your recommendations".

**Interactive Issue run.** After the loop ends and the checks pass, the worker
ends its turn with `needs-input` when there are decisions. Its `summary` holds
them. This is before the worker writes `Closes #N` or marks the pull request
ready. The existing Guidance wait then shows the questions, and the same worker
session resumes with the answers. With no decisions, the worker finishes as it
does today.

**After the answers.** The loop makes the fixes that the author chose, validates
them, and pushes. It runs one fix check on them, also when the run has reached
its limit. It records each answer in the evidence.

**Unattended Issue run.** Open decisions do not stop the handoff, with one
exception: when a Critical finding is still open and the loop recommends a fix,
the worker stops with `needs-input` and the pull request stays a draft.

### 6. The round limit

`patchmill.config.json` gets a new setting:

```json
{ "review": { "maxRounds": 5 } }
```

The value is a whole number from 1 to 20. The default is 5. Patchmill puts it in
the implementation envelope as `Review rounds: 5`, and the implementation skill
gives it to the loop.

Without a caller, the loop uses the first of these: the number that the author
gives in the chat, `review.maxRounds` in `patchmill.config.json`, a number in
`AGENTS.md`, and 5. The limit applies to each run of the loop, as today.

## Changes

- `skills/pr-review-loop`: the groups, the fix check, the design check, the
  handover, and the round limit. Unattended mode uses the same groups, so its
  separate ruling rules go away.
- `skills/patchmill-implementation`: gives the round limit, the run mode, and
  the design approval to the loop. It asks through the Guidance wait.
- `src/config/config.ts`: `review.maxRounds` with its check and default.
- `src/kernel/envelope.ts` and `run-envelope.md`: three facts for implementation
  sessions.
  - `Review rounds`: the limit.
  - `Run mode`: `interactive` or `unattended`.
  - `Design approval`: `approved` when the maintainer approved the planning
    documents in this Issue run or merged a planning pull request. Otherwise,
    and when Patchmill cannot tell, it is `none`.
- `GLOSSARY.md`, the README, and the site: the new terms, setting, and handover.
- `.patchmill/skills`: updated with `npm run skills:sync`.

**Existing pull requests.** A row that starts with
`Agent ruling, awaiting the author:` stays readable. The next run on that pull
request sorts it into one of the four groups.

## Check against past reviews

The groups were applied by hand to the 89 findings that the loop skipped on 15
pull requests from Issue runs.

| Result                                           | Count                    |
| ------------------------------------------------ | ------------------------ |
| Items skipped by the loop                        | 89                       |
| Questions with these rules                       | 10                       |
| Pull requests with no question                   | 8 of 15                  |
| Most questions on one pull request               | 2 (#511, #545, and #546) |
| Minor findings that would be fixed, not deferred | 11                       |

The same rules were applied to the 10 outcomes that the maintainer changed:

- 6 would be questions: ds4-py R5-2, satyrn-agent R1-21, satyrn-evals R1-4, the
  satyrn-evals ADR, #373 I1, and patchmill R1-5.
- 2 would be fixed at once, as the maintainer wanted: satyrn-evals R31-31 and
  R31-32.
- 1 would be a **Left out** line and not a question: satyrn-agent R1-18, a
  reasoning-effort control. The spec had postponed it, and the maintainer still
  wanted it. This is why the handover lists these items.
- 1 could not be placed, because its original text was not found: the
  satyrn-evals Fence sandbox path.

Limits of this check: one agent applied the rules, and it knew the outcomes. It
covers only skipped items. The old records do not show which fixes would become
questions under rules 4 and 5, so the real number of questions will be higher.

## Approaches that were rejected

- **Continue until no finding is left.** Each fix gives the next reviewer new
  code, so the loop might not end. #545 had 48 findings in six rounds.
- **A separate design review skill after the loop.** It adds another reviewer
  that reads the same change. The reviewers of the loop already read the spec.
- **Ask during each round.** The questions interrupt the author several times,
  and a later round can change the answer.
- **A new decision dialog in the Console.** The Guidance wait already asks a
  question, keeps the run open, and resumes the same worker.

## Out of scope

- Changes to the design page or to planning approval.
- Triage that decides whether an issue needs a design review (#556).
- The limits of the frontend review (#541) and the Planning review (#533).
- The skill copy in Croprun. It gets this change with its next Patchmill update.

## Verification

- Config tests: the default, a valid value, and the rejected values 0, 21, and
  1.5.
- Envelope tests: the three facts in interactive and unattended implementation
  sessions, and no such facts in planning sessions.
- `npm run skills:check`, `npm run lint`, and `npm test`.
- A trial of the changed skill on one real pull request, in a chat and in an
  interactive Issue run. The trial must show no questions between rounds, one
  handover, and a worker that resumes after the answers.

Skill text gets no new text-matching tests.
