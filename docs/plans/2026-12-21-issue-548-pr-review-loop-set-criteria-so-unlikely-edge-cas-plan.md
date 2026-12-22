# pr-review-loop severity criteria Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement
> this plan task-by-task in this session. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** Give the `pr-review-loop` reviewer severity criteria (realistic
trigger, trust the platform, planned caller, cost if wrong, smallest mechanism),
and give the loop a fix order for fix-caused findings with recorded known
limits.

**Architecture:** Markdown only. A new `## Severity` section in
`references/review-criteria.md` holds the rules. The reviewer prompt points to
it and asks for two new issue fields. `SKILL.md` adds two terms, a regrade
ruling, a fix order for fix-caused findings, and the known-limit record. The
installed copy in `.patchmill/skills` is synced.

**Tech Stack:** Markdown, Prettier, markdownlint, `scripts/skill-pack.mjs`.

**Spec:**
[`docs/specs/2026-12-21-issue-548-pr-review-loop-set-criteria-so-unlikely-edge-cas-design.md`](../specs/2026-12-21-issue-548-pr-review-loop-set-criteria-so-unlikely-edge-cas-design.md)

**Inputs:** the spec above, including its "Visual explanation". It has no mockup
and no spec explainer. Issue #548 and, for alignment only, issue #534.

## Global Constraints

- Edit the sources in `skills/pr-review-loop/`. Never edit
  `.patchmill/skills/pr-review-loop/` by hand. Make it with
  `npm run skills:sync`.
- Write in the existing style of the skill: Simplified Technical English, short
  sentences, no "should".
- No change to the round cap, to the clean-round rule in section 7, or to the
  Planning review files.
- The Severity section uses general words ("the software under review", "the
  platform"), not Patchmill names, so that #534 can link to it.
- Keep `SKILL.md` under 1,000 lines.

## Review Focus

1. A reader who applies "trust the platform" reaches the spec's table: R4-2
   Minor, R2-3 and R6-1 Critical, R4-1 and R5-1 Minor only after a comparison
   with `git worktree remove`. A logic error of the code's own still blocks.
2. The data-loss rule and "trust the platform" do not contradict each other or
   the "Fail-closed" rule. One reading only.
3. Step 6 fixes without waiting only the findings that need no ruling. A
   regrade, choice 1 and choice 3 wait for the author, or become Agent rulings
   in an unattended run. Choice 2 is a normal fix. A missing field never lowers
   a grade.
4. The known-limit record uses the existing `reverted by <sha>` form, so the
   evidence template and section 9 keep one format.
5. `review-criteria.md` still governs the prompt where they overlap. The
   Calibration text must point to it, not repeat the rules.

The verification for each line is the direct inspection and the walkthroughs in
Task 4. These are text rules for agents, so the Testing Value Gate excludes
automated tests.

---

### Task 1: Severity section in `review-criteria.md`

**Files:**

- Modify: `skills/pr-review-loop/references/review-criteria.md`

**Interfaces:**

- Produces: the heading `## Severity` and the rule names **Required fields**,
  **Realistic trigger**, **Silent data loss**, **Trust the platform**, **Planned
  caller**, **Cost if wrong**, and **Smallest mechanism**. Tasks 2 and 3 refer
  to them by these names.

- [ ] **Step 1: Add `## Severity` after "Finding filters"**

Write the section from the spec's "Severity rules", in this order: required
fields (Trigger, Cost if wrong), realistic trigger (the three sources and the
unusual-setup examples), silent data loss with trust the platform (only for an
unusual-setup trigger; a realistic trigger with silent loss always keeps its
severity), planned caller, cost if wrong (fail-closed lowers one level; silent,
data-loss and security failures keep their level), smallest mechanism (new
mechanism question, documented limit as correction, earlier finding ID and the
revert question for a finding in an earlier fix). After "Required fields", add
the spec's sentence for structural findings: the trigger is the change that adds
the structure, and the cost is the maintenance work. End with the sentence that
an unusual-setup finding is a Minor finding, not a "Declined to judge" item.

- [ ] **Step 2: Link from "Finding filters"**

Add one sentence to the end of the first paragraph of "Finding filters": grade
each finding that passes these filters with the Severity rules below.

- [ ] **Step 3: Check and commit**

Run:
`npx prettier --write skills/pr-review-loop/references/review-criteria.md && npx markdownlint-cli2 skills/pr-review-loop/references/review-criteria.md`
Expected: `0 error(s)`.

```bash
git add skills/pr-review-loop/references/review-criteria.md
git commit -m "docs(pr-review-loop): add severity criteria for findings"
```

### Task 2: Reviewer prompt

**Files:**

- Modify: `skills/pr-review-loop/references/reviewer-prompt.md`

**Interfaces:**

- Consumes: the `## Severity` section and its rule names from Task 1.

- [ ] **Step 1: Make the four edits from the spec's "Reviewer prompt"**

- Calibration: after "Grade each issue by its real severity.", add that the
  Severity section of `review-criteria.md` decides the severity. Do not copy the
  rules.
- "The spec is a vision document": add one sentence that a deliberately unusual
  local setup is not something a reasonable person expects the software to
  handle, and that the Severity section grades it.
- Output format, Issues: add to the field list, for Critical and Important
  issues, "the trigger: who or what makes the bad input or state" and "the cost
  if wrong: the effect in production and the cost of a fix after merge". Add
  that an issue in an earlier round's fix names that earlier finding ID.
- Rules, "Do not": add "grade a trigger that needs an unusual setup as Critical
  or Important, unless the Severity rules keep its severity".

- [ ] **Step 2: Check and commit**

Run:
`npx prettier --write skills/pr-review-loop/references/reviewer-prompt.md && npx markdownlint-cli2 skills/pr-review-loop/references/reviewer-prompt.md`
Expected: `0 error(s)`.

```bash
git add skills/pr-review-loop/references/reviewer-prompt.md
git commit -m "docs(pr-review-loop): ask reviewers for trigger and cost"
```

### Task 3: Loop rules, evidence template, and README

**Files:**

- Modify: `skills/pr-review-loop/SKILL.md`
- Modify: `skills/pr-review-loop/assets/evidence-template.md`
- Modify: `skills/pr-review-loop/README.md`

**Interfaces:**

- Consumes: the Severity rule names from Task 1.
- Produces: the terms **Fix-caused finding** and **Known limit**, and the Fix
  cell form `reverted by <sha> (known limit: <limit>)`.

- [ ] **Step 1: `SKILL.md` changes from the spec's "Loop rules"**

- "Terms": add **Fix-caused finding** and **Known limit** with the spec's
  definitions.
- Section 4 step 5: add the regrade rule from the spec. Propose a regrade only
  when the full Severity rules, with the silent-data-loss rule, make the finding
  Minor. When a field is missing, find it in the code first. A missing field
  never lowers a grade. The proposal names the new grade and the disposition at
  that grade (fix, decline, or defer) in one item. Interactive: if the author
  approves, apply the disposition. If the author keeps the original grade, fix
  the finding before validation, with the fix-caused order when it applies.
  Unattended: an Agent ruling, then the usual Minor deferral. The clean-round
  check uses the grade after the ruling.
- Section 4 step 6: change the first bullet. Fix without waiting only the
  Critical and Important findings that need no ruling. A proposed regrade, and a
  fix-caused finding with proposed choice 1 or 3, go in the ruling request (item
  3 of the round message) and wait for the author.
- Section 4: add `### Fix-caused findings` after step 6's list and before "Ask
  the author for rulings". Give the three choices in order. Choice 1 (revert and
  record a known limit) needs all three conditions of the spec: the earlier
  finding is Minor, the revert removes the new finding, and the revert undoes no
  other accepted fix (check the finding IDs of the commit). Choice 2 is the
  smallest correcting change. Choice 3, a new mechanism, is last. The ruling
  request gives the choices and a recommendation. Then the four known-limit
  record rules from the spec.
- Section 4 step 6, last bullet ("Fix what the author changed to a fix"): add
  that the agent then acts on the approved regrades and fix-caused choices. An
  approved regrade follows the Minor rules. An approved choice 1 or 3 is made as
  a fix, with its own commit.
- Section 6: add the rule "Prefer the smallest fix. Do not add a new mechanism
  for a Minor trigger when a documented limit answers it."
- Section 3, "Open Agent rulings": add the spec's rule for a changed choice 1
  or 3. Make and validate a new commit. Push it before round 1, with the step 8
  guard against the PR head from section 1. If the push fails, stop early and
  keep the ruling open. The fix-caused finding's Fixed row gets the new fix
  commit. When the change undoes a revert, the earlier finding's Fix cell adds
  `restored by <sha>`, and its known-limit line and code comment go. When the
  change makes a new revert, apply the known-limit rules.
- Section 9 step 2, "For you to check": add one line for each known limit, after
  the open Agent rulings.
- Section 12, "Rulings": add that a regrade, choice 1 and choice 3 are Agent
  rulings. Choice 2 is a normal fix. The Agent ruling for choice 1 or 3 goes on
  the fix-caused finding's Fixed row.

- [ ] **Step 2: `evidence-template.md`**

Add `reverted by <sha> (known limit: <limit>)` and `restored by <sha>` to the
`{{FIX_SHORT}}` forms and to the log's `{{FIX}}` cell. Add a `{{KNOWN_LIMIT}}`
value, "one line for each known limit, as `<ID> known limit: <limit>.`", and put
it in "For you to check" after the Agent ruling lines. Add it to the list of
parts to leave out when empty.

- [ ] **Step 3: `README.md`**

Under "What it does", item 2, add one sentence: reviewers grade each finding by
its trigger and its cost if wrong, and fixes prefer the smallest mechanism.

- [ ] **Step 4: Check and commit**

Run:
`npx prettier --write skills/pr-review-loop && npx markdownlint-cli2 "skills/pr-review-loop/**/*.md" && wc -l skills/pr-review-loop/SKILL.md`
Expected: `0 error(s)`, and fewer than 1,000 lines.

```bash
git add skills/pr-review-loop
git commit -m "docs(pr-review-loop): prefer the smallest fix for fix-caused findings"
```

### Task 4: Walk through the rules, sync, and verify

**Files:**

- Modify, only for gaps that the walkthrough finds: the files of Tasks 1 to 3
- Modify: `.patchmill/skills/pr-review-loop/**`,
  `.patchmill/skills/patchmill-skill-pack.json` (made by the sync)

- [ ] **Step 1: Direct inspection against the Review Focus**

Read the final `review-criteria.md`, `reviewer-prompt.md`, `SKILL.md`, and
`evidence-template.md`. Apply the Severity rules to each row of the spec's
"Examples from #497" table and to the "unpushed work in a normal setup" case.
Each row must reach the grade and the reason of the table.

- [ ] **Step 2: Trace four cases**

Trace each of the four cases through `SKILL.md` and `evidence-template.md`. The
expected result is given for each case.

1. **Interactive revert.** Round 3 finds Important R3-1 in the fix for R2-4.
   R2-4 is Minor by the Severity rules, and its fix commit fixes nothing else.
   Expected: R3-1 waits in the ruling request with choice 1 recommended. After
   approval, one revert commit. The R2-4 Fixed row gets
   `reverted by <sha> (known limit: <limit>)`. An R3-1 Fixed row has the revert
   commit. "For you to check" has one known-limit line. The round has an
   accepted Important fix, so it is not clean.
2. **Unattended regrade and revert.** Round 2 has R2-1, Critical with an unusual
   trigger and no data loss, and R2-2, Important in the fix for R1-3, where R1-3
   is Minor. Expected: no question. R2-1 has a Deferred row that starts with
   `Agent ruling, awaiting the author:` and ends with `Follow-up: not filed`.
   R2-2 has a Fixed row with an Agent ruling for choice 1, and R1-3 gets the
   "reverted by" form. "For you to check" has an Agent ruling line for each and
   one known-limit line. The Result line ends with
   `Awaiting a ruling: R2-1, R2-2.` Then a later interactive run: the author
   confirms R2-1 and changes R2-2 to choice 2. Expected: a new commit restores
   the R1-3 fix and corrects it, and the agent pushes it before round 1. Round 1
   reviews it. If round 1 is clean, the evidence head is that pushed commit. The
   R2-2 Fixed row has the new commit and no Agent ruling prefix. The R1-3 Fix
   cell has `reverted by <sha> (known limit: <limit>)` and `restored by <sha>`.
   "For you to check" has no known-limit line. The Result line has no
   `Awaiting a ruling:` part.
3. **Mixed interactive round.** Round 1 has R1-1, Important with a realistic
   trigger and not fix-caused, and R1-2, Critical with an unusual trigger and no
   data loss. Expected: R1-1 is fixed before the round message. R1-2 waits in
   the ruling request as one item: regrade to Minor, defer. After approval, R1-2
   has a Deferred row with severity Minor. No row uses the "reverted by" form,
   and "For you to check" has no known-limit line. The round is not clean
   because of R1-1.
4. **Rejected regrade.** As case 3, but without R1-1, and the author keeps R1-2
   Critical. Expected: R1-2 is fixed before validation and push, and has a Fixed
   row with severity Critical. The round is not clean, so the loop starts
   another round.

- [ ] **Step 3: Correct gaps and commit them**

If a step finds a gap, correct the text in the file of Tasks 1 to 3. Then repeat
Steps 1 and 2. Commit each correction with its source file:

```bash
git add skills/pr-review-loop
git commit -m "docs(pr-review-loop): <correction>"
```

Record the results of Steps 1 and 2 as validation evidence in the PR
description.

- [ ] **Step 4: Sync**

Run: `npm ci && npm run skills:sync && npm run skills:check`

Expected: the check passes. `git status` shows changes only under
`.patchmill/skills/`.

- [ ] **Step 5: Repository checks**

Run: `npm run lint && npm test`

Expected: both pass.

- [ ] **Step 6: Commit**

```bash
git add .patchmill/skills
git commit -m "chore(skills): sync pr-review-loop severity criteria"
```

## Visual explanation

Task order and the files that each task owns:

```mermaid
flowchart LR
    T1["Task 1<br/>review-criteria.md<br/>Severity section"] --> T2["Task 2<br/>reviewer-prompt.md<br/>pointer + fields"]
    T1 --> T3["Task 3<br/>SKILL.md, evidence-template.md,<br/>README.md"]
    T2 --> T4["Task 4<br/>walk through, correct,<br/>then sync, lint, test"]
    T3 --> T4
```

## Planning review

### Review 1 (combined pass: spec and plan)

- Scope: this document, together with
  `docs/specs/2026-12-21-issue-548-pr-review-loop-set-criteria-so-unlikely-edge-cas-design.md`.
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
  `docs/specs/2026-12-21-issue-548-pr-review-loop-set-criteria-so-unlikely-edge-cas-design.md`.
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
