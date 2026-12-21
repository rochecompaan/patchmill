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

1. A reader can apply "trust the platform" to R2-3, R4-2, R4-1 and R5-1 and
   reach Minor, but a logic error of the code's own still blocks. Check by
   reading the final text against the spec's example table.
2. The data-loss rule and "trust the platform" do not contradict each other or
   the "Fail-closed" rule. One reading only.
3. An interactive run asks before a revert, and an unattended run records the
   revert as an Agent ruling. The two paths match section 12's rulings table.
4. The known-limit record uses the existing `reverted by <sha>` form, so the
   evidence template and section 9 keep one format.
5. `review-criteria.md` still governs the prompt where they overlap. The
   Calibration text must point to it, not repeat the rules.

The verification for each line is the direct inspection in Task 4. These are
text rules for agents, so the Testing Value Gate excludes automated tests.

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
unusual-setup examples), silent data loss with trust the platform, planned
caller, cost if wrong (fail-closed lowers one level; silent, data-loss and
security failures keep their level), smallest mechanism (new mechanism question,
documented limit as correction, earlier finding ID and the revert question for a
finding in an earlier fix). End with the sentence that an unusual-setup finding
is a Minor finding, not a "Declined to judge" item.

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
- Section 4 step 5: add the regrade rule. A Critical or Important finding with
  no trigger or cost, or with a trigger that is not realistic by the Severity
  rules, gets a proposed regrade to Minor with the reason. Interactive: the
  author approves it. Unattended: an Agent ruling, then the usual Minor
  deferral.
- Section 4: add `### Fix-caused findings` after step 6's list and before "Ask
  the author for rulings". Give the three choices in order (revert and record a
  known limit when the earlier finding is Minor by the Severity rules; the
  smallest correcting change; a new mechanism last). Interactive: choice 2
  without waiting, choices 1 and 3 in the ruling request with a recommendation.
  Unattended: the agent picks and records an Agent ruling on the Fixed row. Then
  the four known-limit record rules from the spec.
- Section 6: add the rule "Prefer the smallest fix. Do not add a new mechanism
  for a Minor trigger when a documented limit answers it."
- Section 9 step 2, "For you to check": add one line for each known limit, after
  the open Agent rulings.
- Section 12, "Rulings": add that a regrade and a fix-caused choice are Agent
  rulings.

- [ ] **Step 2: `evidence-template.md`**

Add `reverted by <sha> (known limit: <limit>)` to the `{{FIX_SHORT}}` forms. Add
a `{{KNOWN_LIMIT}}` value, "one line for each known limit, as
`<ID> known limit: <limit>.`", and put it in "For you to check" after the Agent
ruling lines. Add it to the list of parts to leave out when empty.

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

### Task 4: Sync the installed copy and verify

**Files:**

- Modify: `.patchmill/skills/pr-review-loop/**`,
  `.patchmill/skills/patchmill-skill-pack.json` (made by the sync)

- [ ] **Step 1: Sync**

Run: `npm ci && npm run skills:sync && npm run skills:check` Expected: the check
passes. `git status` shows changes only under `.patchmill/skills/`.

- [ ] **Step 2: Repository checks**

Run: `npm run lint && npm test` Expected: both pass.

- [ ] **Step 3: Direct inspection against the Review Focus**

Read the final `review-criteria.md`, `reviewer-prompt.md`, and `SKILL.md`. Apply
them to each row of the spec's "Examples from #497" table, and to the "unpushed
work in a normal setup" case. Each row must reach the grade that the table
gives. Record the result in the PR description.

- [ ] **Step 4: Commit**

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
    T2 --> T4["Task 4<br/>sync .patchmill/skills,<br/>lint, test, inspect"]
    T3 --> T4
```
