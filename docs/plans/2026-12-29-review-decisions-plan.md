# Review decisions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development or superpowers:executing-plans to
> implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** The PR review loop fixes findings without approval, asks only about
items that need a person, and ends with one short handover.

**Architecture:** The behaviour lives in two skills, `pr-review-loop` and
`patchmill-implementation`. The kernel only supplies facts: a new config key and
three envelope lines. Questions in an Interactive Issue run use the existing
Guidance wait, so the run loop does not change.

**Tech Stack:** TypeScript on Node.js 24, `node:test`, Markdown skills.

**Spec:** `docs/specs/2026-12-29-review-decisions-design.md`

## Global Constraints

- No new dependency, no new dialog, and no new stored state.
- `review.maxRounds`: a whole number from 1 to 20, default 5.
- Group names, exactly: **Ask**, **Fix**, **Left out**, **Routine**.
- Handover parts, exactly and in this order: **Decisions for you**, **Try
  this**, **Design**, **Left out**, **Handled without you**.
- The loop never offers "approve all" and asks nothing between rounds.
- A missing design page is never a finding.
- `src/kernel/run-once.ts` has 995 lines. Keep it below 1,000.
- After a change in `skills/`, run `npm ci` once in this checkout, then
  `npm run skills:sync`, and commit `.patchmill/skills`.
- Write documents and skill text with the `simple-english` skill. Add no tests
  that match skill or documentation text.

## Review Focus

- A run that pauses after a chat approval and resumes in a later Run attempt:
  the envelope still says `approved` (Task 2).
- A damaged or missing `result.json` from an earlier attempt: the run starts,
  and the approval is `none` (Task 2).
- Documents that an unattended run pushed and no person saw: `none`, also when
  an interactive run continues from them (Task 2).
- A session that stops before the author answers: the next run finds the open
  decisions on the pull request (Task 3).
- A pull request with old `Agent ruling, awaiting the author:` rows: the next
  run reads and sorts them (Task 3).

---

### Task 1: Add `review.maxRounds`

**Files:**

- Modify: `src/config/config.ts`
- Test: `src/config/config.test.ts`
- Modify: `README.md`, `site/src/content/docs/getting-started/configuration.md`,
  `site/src/content/docs/reference/configuration-example.md`

**Interfaces:**

- Produces: `PatchmillConfig["review"]: { maxRounds: number }`

- [ ] **Step 1: Write the failing tests**

```ts
test("review.maxRounds defaults to 5 and accepts 1 and 20", () => {
  assert.equal(parseConfig({}).review.maxRounds, 5);
  for (const value of [1, 20])
    assert.equal(
      parseConfig({ review: { maxRounds: value } }).review.maxRounds,
      value,
    );
});

test("review.maxRounds rejects 0, 21 and 1.5", () => {
  for (const value of [0, 21, 1.5])
    assert.throws(
      () => parseConfig({ review: { maxRounds: value } }),
      (error: unknown) =>
        error instanceof ConfigError &&
        error.message.includes("review.maxRounds"),
      String(value),
    );
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `node --test src/config/config.test.ts`. Expected: both new tests fail.

- [ ] **Step 3: Add the key**

Add `review` to the type, to `DEFAULT_CONFIG`, and to `schema` with kind
`number`. Check it beside `checkPi`, with this message:
`Invalid value for review.maxRounds: use a whole number from 1 to 20`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test src/config/config.test.ts`. Expected: PASS.

- [ ] **Step 5: Document the key**

Add `"review": { "maxRounds": 5 }` after `"retro"` in the three configuration
examples. Add this text to the key lists in the README and the configuration
page: "`review.maxRounds` (default 5) is the largest number of review rounds in
one run of the PR review loop. Use a whole number from 1 to 20."

- [ ] **Step 6: Commit**

`feat(config): add review.maxRounds`

---

### Task 2: Give the implementation agent the three review facts

**Files:**

- Create: `src/kernel/design-approval.ts`
- Test: `src/kernel/design-approval.test.ts`
- Modify: `src/kernel/approval.ts`, `src/kernel/envelope.ts`,
  `src/kernel/run-envelope.md`, `src/kernel/interactive-loop.ts`,
  `src/kernel/run-once.ts`
- Test: `src/kernel/approval.test.ts`, `src/kernel/envelope.test.ts`,
  `src/kernel/chat-approval.test.ts`

**Interfaces:**

- Consumes: `config.review.maxRounds` from Task 1.
- Produces:
  - `Approval.merged?: true`, set by `completed(approval, "merged")`.
  - `designApproved(input: { approvals: Approvals; issueDir: string; sessions: readonly { planningApproval?: PhaseRun["planningApproval"] }[] }): Promise<boolean>`
  - `RunEnvelopeInput.review?: { maxRounds: number; designApproved: boolean }`
  - Envelope lines, which Task 4 reads:

```text
- Review rounds: 5
- Run mode: interactive
- Design approval: approved
```

`Run mode` is `interactive` or `unattended`. `Design approval` is `approved` or
`none`.

- [ ] **Step 1: Write the failing `designApproved` tests**

Use a temporary issue directory. Each case is one test:

| Case                                                                                       | Result  |
| ------------------------------------------------------------------------------------------ | ------- |
| No merged planning PR, no sessions, empty issue directory                                  | `false` |
| `approvals.spec.merged` is true                                                            | `true`  |
| `approvals.plan.merged` is true                                                            | `true`  |
| A session of this attempt has `planningApproval: "no-pr"`                                  | `true`  |
| An earlier attempt's `result.json` has a planning session with `planningApproval: "pr"`    | `true`  |
| An earlier `result.json` has only sessions without `planningApproval`                      | `false` |
| An earlier `result.json` is not valid JSON, and another attempt directory has no such file | `false` |

- [ ] **Step 2: Write the failing envelope and wiring tests**

In `envelope.test.ts`:

- With `phase: "implementation"`,
  `review: { maxRounds: 5, designApproved: false }`, and no `interactive`, the
  text has the three lines in the order above, with `unattended` and `none`.
- With `interactive: true` and `designApproved: true`, it has `interactive` and
  `approved`.
- With `phase: "planning"` and the same `review`, it matches none of
  `/Review rounds|Run mode|Design approval/`.

In `chat-approval.test.ts`, extend
`an ungated review pushes the committed documents, then implements`: the
implementation envelope contains `- Design approval: approved`. Add a test in
which the documents are already on the pushed issue branch and nobody approved
them: the interactive implementation envelope contains
`- Design approval: none`.

In `approval.test.ts`: `completed(x, "merged").merged` is `true`, and
`completed(x, "written")` has no `merged` key.

- [ ] **Step 3: Run them and see them fail**

Run:
`node --test src/kernel/design-approval.test.ts src/kernel/envelope.test.ts src/kernel/chat-approval.test.ts src/kernel/approval.test.ts`

- [ ] **Step 4: Implement**

- `designApproved` checks the approvals, then `sessions`, then
  `<issueDir>/*/result.json`. A file that is missing, unreadable, or malformed
  counts as no approval. It never throws for such a file.
- `preparePhasePrompt` gets one new last parameter, `sessions`, and sets
  `review` only for the implementation phase. The issue directory is
  `dirname(runDir)`, as for `readStallBlock`. `run-once.ts` passes its
  `sessions` array.
- `run-envelope.md` gets `{{review}}` directly after `{{handoff}}`. The value is
  empty when `review` is absent or the phase is planning. The existing envelope
  fixtures therefore do not change.

- [ ] **Step 5: Run the kernel tests**

Run: `node --test "src/kernel/*.test.ts"` and `npm run check:types`. Expected:
PASS. If a test compares whole approvals of a merged planning PR, add
`merged: true` to its expected value.

- [ ] **Step 6: Commit**

`feat(kernel): give the implementation agent the review facts`

---

### Task 3: Change `pr-review-loop`

**Files:**

- Modify: `skills/pr-review-loop/SKILL.md`, `README.md`,
  `assets/evidence-template.md`, `assets/pr-review-guidance.md`,
  `references/reviewer-prompt.md`, `references/agent-notes.md`,
  `references/writing-for-people-examples.md`
- Modify by sync: `.patchmill/skills/`

**Interfaces:**

- Consumes these caller facts: the round limit, `Run mode`, and
  `Design approval`. With no caller, a chat is interactive, and the design
  approval is `none` unless the author says otherwise.
- Returns to the caller: the outcome, the evidence head, the open decisions
  (full text), the fixes that no reviewer saw, and whether a Critical finding is
  still open with a recommended fix.

- [ ] **Step 1: Load `writing-skills` and `simple-english`**

- [ ] **Step 2: Change the rules in `SKILL.md`**

| Section                  | Change                                                                                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Description and Terms    | Replace "three rounds" with the round limit. Define **open decision**, **fix check**, **design baseline**, and **handover**. Keep "Agent ruling" only as the name of the old row format.                                                                                                      |
| Rules that always apply  | Replace "never decline or defer without approval" with: never skip an **Ask** item without an answer or an open decision.                                                                                                                                                                     |
| Caller facts             | The facts and return values under Interfaces.                                                                                                                                                                                                                                                 |
| 2, project rules         | The order for the round limit, from section 6 of the spec.                                                                                                                                                                                                                                    |
| 3, existing evidence     | Read the Open table. Carry open decisions to the end of this run. Sort old Agent ruling rows, and findings of a report comment without a row, into the four groups. When the author starts the skill only to answer open decisions, go directly to "After the answers".                       |
| 4 steps 5 and 6          | Replace rulings and round messages with the four groups and the six **Ask** rules, word for word from section 1 of the spec. Keep the rules for repeated items and for the order of fixes. An **Ask** item gets an Open row and does not stop the round. Give later reviewers the Open table. |
| 4, fix-caused findings   | Choice 2 is a normal fix. Choices 1 and 3 are **Ask** items.                                                                                                                                                                                                                                  |
| 4, ask the author        | Replace with "Ask for decisions": one message after the last round, every item in the existing item format, and this last line: `Answer each item, or reply "go with your recommendations".` Remove the one-by-one choice and "approve all".                                                  |
| 7, stop                  | The two stop rules and the fix check, from section 2 of the spec.                                                                                                                                                                                                                             |
| 9, evidence              | Write the handover. Write the evidence before asking, so that an interrupted session loses nothing.                                                                                                                                                                                           |
| 10, follow-up issues     | An issue is one of the options in an open decision. Create only those that the author picks. Ask no separate question.                                                                                                                                                                        |
| New: "After the answers" | Move each answered item from Open to Fixed, Declined, or Deferred with the same ID. Make the chosen fixes, validate, push, run one fix check, and write the evidence again.                                                                                                                   |
| 12, unattended mode      | Remove the subsection "Rulings". Use the same groups, leave the open decisions in the handover, and ask nobody. Keep the deadline rules.                                                                                                                                                      |

Details that the spec leaves open:

- **Fix check:** one fresh reviewer, started as section 5 says, with
  `git diff <last reviewed commit>..HEAD` as the review scope. It gets no round
  number and no report comment, because a second comment with the same run and
  round stops recovery. Its result is one line in the review log. Its findings
  continue the numbers of the last round.
- **Fix check near a deadline:** skip it when the reviewer cannot get 10
  minutes, and say so in **Handled without you**.
- **Known limits** go in **Left out**. **Unreviewed fixes** go in **Handled
  without you**.
- The finished `SKILL.md` must not be longer than it is now (813 lines).

- [ ] **Step 3: Change the reviewer prompt**

- Add `{{OPEN_DECISIONS}}` under "Earlier rounds", with the instruction not to
  raise those items again without new evidence.
- Add `{{DESIGN_BASELINE}}`: the kind of baseline and its path or text.
- Add a "Differences from the design" output section before "Structure", with
  the list of differences and the rules from section 3 of the spec. When the
  caller gives a narrow review scope, the section says
  `Not checked: narrow scope.`, and the handover keeps the last full result.

- [ ] **Step 4: Change the evidence template**

- Replace "For you to check", the visible fix table, "Declined", and "Deferred"
  with the five handover parts. Leave out an empty part.
- Put the reviewer's callouts, such as migrations and permission changes, in
  **Design**.
- With `Design approval: none`, **Design** starts with
  `Nobody has approved this design yet.` and a link to the design page, or to
  the spec when there is no page.
- Add an **Open** table to the review log: ID, Severity, Finding,
  Recommendation. End the Result line with `Open decisions: <IDs>.` while the
  table has rows.

- [ ] **Step 5: Update the README, the guidance, and the examples**

Describe the new behaviour. Find old text with:
`rg -n -i 'three rounds|approve all|agent ruling|for you to check|awaiting' skills/`
Every remaining hit must be about old rows on existing pull requests.

- [ ] **Step 6: Sync and check**

Run: `npm run skills:sync && npm run skills:check && npm run lint`. Expected:
PASS.

- [ ] **Step 7: Test the groups with an agent that does not know the answers**

The spec's own check was done by an agent that knew the outcomes. Repeat it
blind:

1. Collect the 89 skipped findings from the review evidence of these pull
   requests: #507, #511, #517, #518, #519, #524, #525, #531, #532, #540, #545,
   #546, #551, #557, and #561. Leave out the recorded decisions.
2. Give them, the linked specs, and the new skill to one fresh agent. Do not
   give it this plan or the spec of this change. Ask for a group and a reason
   for each finding.
3. Pass: at most 3 **Ask** items on each pull request, and #511 R1-1 is an
   **Ask** item. If it fails, correct the skill text, not the expected result,
   and repeat with a new agent.
4. Record the counts in the pull request description.

- [ ] **Step 8: Commit**

`feat(review): ask only about findings that need a decision`

---

### Task 4: Change `patchmill-implementation`

**Files:**

- Modify: `skills/patchmill-implementation/SKILL.md`
- Modify by sync: `.patchmill/skills/`

**Interfaces:**

- Consumes: the envelope lines of Task 2, and the return values of Task 3.

- [ ] **Step 1: Pass the facts to the loop**

In "Review loop", replace "No author present" and "three rounds" with the
envelope's `Run mode`, `Review rounds`, and `Design approval`. Without these
lines, use `unattended`, 5, and `none`. The loop itself never asks in an Issue
run: it returns its open decisions to the worker.

- [ ] **Step 2: Add the section "Decisions" between "Pull request checks" and
      "Pull request body"**

It says:

- Collect the open decisions of every loop run in this session, and ask once.
- **Interactive, with open decisions:** keep `Refs #N` and the draft. End with
  `needs-input`. `summary` has every decision in full under `**Question**`. A
  pull request that is already ready stays ready.
- **When the answers arrive:** follow "After the answers" of the loop. Then wait
  for the checks and continue with the body. A deadline counts from the time
  when the answers arrive.
- **Unattended:** continue to the body. `summary` names each open decision with
  its recommendation. Exception: when a Critical finding is open and the loop
  recommends a fix, stop with `needs-input` and keep the draft.
- **No open decisions:** continue.

- [ ] **Step 3: Remove the old rules**

Remove the paragraphs that say that open Agent rulings do not block the handoff,
and that the loop is always unattended. Update "Final result" to match.

- [ ] **Step 4: Sync, check, and commit**

Run: `npm run skills:sync && npm run skills:check && npm run lint`. Commit:
`feat(implementation): ask the maintainer about open review decisions`

---

### Task 5: Update the terms and the site

**Files:**

- Modify: `GLOSSARY.md`, `site/src/content/docs/guides/skills-configuration.md`,
  `site/src/content/docs/reference/skills-workflow.md`, and any page that
  `rg -n -i 'agent ruling|three rounds|3 rounds|unattended mode' README.md site/src docs/agents`
  finds

- [ ] **Step 1: Glossary**

Add **Open decision**, **Handover**, **Fix check**, and **Design baseline**.
Change **Implementation review**, **Guidance wait** (it also asks open
decisions), and **Agent ruling** (the old row format).

- [ ] **Step 2: Site**

Change the review paragraph and the workflow diagram: configurable rounds, one
handover, and questions through the Guidance wait in interactive runs.

- [ ] **Step 3: Check and commit**

Run: `npm run lint`, and the site build command from `site/package.json`.
Commit: `docs(review): describe open decisions and the handover`

---

### Task 6: Verify the whole change

- [ ] **Step 1: Run everything**

Run: `npm test`, `npm run lint`, `npm run build`, and `npm run skills:check`.
Expected: PASS. No npm dependency changes, so the Nix build is not needed.

- [ ] **Step 2: Trial in a chat**

Push the branch and open a draft pull request. Run the changed skill from this
worktree on it. Check: no question between rounds, one message with decisions or
none, and a handover with no empty parts.

- [ ] **Step 3: Trial in an Interactive Issue run, with the maintainer**

The maintainer picks a small issue. Start the Console with this worktree's
`bin/patchmill`. Check: the envelope has the three facts, the pull request stays
a draft while a decision is open, the Guidance wait shows the full decisions,
and the same worker continues after the answers.

If the review finds nothing to decide, say so in the pull request description.
Do not claim that the question path was tried.

- [ ] **Step 4: Record the results in the pull request description**
