# Reviewer model rule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Make every Patchmill-owned reviewer dispatch use the configured
reviewer model, and pass a model only as an exact registry ID when no reviewer
model is configured.

**Architecture:** Skill prose only. `patchmill-planning` and
`patchmill-implementation` each get a Reviewer model section with the full rule.
`patchmill-frontend-review` refers to the implementation copy. `pr-review-loop`
gets a generic form of the rule in its Pi agent notes and an unattended fallback
row. The installed pack in `.patchmill/skills` is synced.

**Tech Stack:** Markdown skills, `npm run skills:sync`, Prettier, markdownlint.

**Spec:**
[`docs/specs/2026-12-12-issue-505-reviewer-dispatches-override-the-configured-revi-design.md`](../specs/2026-12-12-issue-505-reviewer-dispatches-override-the-configured-revi-design.md)

**Inputs:** the spec above and its inline Visual explanation. The spec has no
mockup and no Spec explainer.

## Global Constraints

- Lookup call: `subagent({ action: "models", agent: "reviewer" })`. Fields read:
  `Effective model`, `Source`, `Thinking`, `Current session model`.
- Registry list call: `subagent({ action: "models" })`.
- Configured: `Source` ends with `override` or `agent config`. Not configured:
  `Source` is `inherits current session model` or `<scope> defaultModel`.
- Unavailable marker, verbatim: `(unavailable in the active model registry)`.
- Thinking goes in a model suffix, such as `provider/id:high`.
- Configured and available: omit `model`. Never compose a model ID.
- Configured but unavailable: ask when a maintainer can answer. Otherwise use
  the `Current session model` with the configured thinking level, and record the
  fallback and its reason.
- Project instructions that name reviewer models take precedence. Copy their
  exact IDs from the registry list.
- Do not edit the vendored superpowers files in `.patchmill/skills` by hand.
- Write skill prose by the `simple-english` rules (pragmatic mode).
- `pr-review-loop` text stays generic: no Patchmill terms such as Planning
  review or Interactive Issue run.

## Review Focus

- A reviewer override exists: no Patchmill skill still tells the agent to pass
  `model` for the `reviewer`. Check every match of `most capable`, `explicitly`,
  and `provider/id` in `skills/`.
- Only `subagents.defaultModel` is set: the rule treats it as not configured and
  chooses from the registry list.
- The configured model is unavailable in an unattended implementation run: the
  rule falls back to the session model and records it, and it does not ask.
- `AGENTS.md` names reviewer models of two families: the review loop still
  rotates families with exact registry IDs.
- The installed `.patchmill/skills` copy matches `skills/` after sync.

No task adds automated tests. Each item above is checked by direct inspection in
Task 4, because the changes are prose (Testing Value Gate).

---

### Task 1: Reviewer model rule in the planning skill

**Files:**

- Modify: `skills/patchmill-planning/SKILL.md` ("Planning review" → "Running a
  review", "Review record")

- [ ] **Step 1:** Add a `### Reviewer model` subsection directly after "Running
      a review". It states the spec's rule: the lookup, the three cases, the
      project-instructions precedence, the `defaultModel` decision, and the
      repeat after "Unknown subagent model". For case 3: interactive runs ask
      the maintainer and wait; unattended runs use the orchestrator model.
- [ ] **Step 2:** In "Running a review", replace "Select the most capable
      available review model and pass its model and thinking settings
      explicitly." with "Choose the reviewer model as Reviewer model says."
- [ ] **Step 3:** In "Review record", change "The reviewer agent, model,
      thinking level, and base revision." so that it also names the model
      source: `configured`, `chosen`, or `fallback` with its reason.
- [ ] **Step 4:** Run `npx prettier --check skills/patchmill-planning/SKILL.md`
      and `npx markdownlint-cli2 skills/patchmill-planning/SKILL.md`. Expected:
      no findings.
- [ ] **Step 5:** Commit:
      `fix(skills): use the configured reviewer model in planning review`.

### Task 2: Reviewer model rule in implementation and frontend review

**Files:**

- Modify: `skills/patchmill-implementation/SKILL.md` ("Execute and validate",
  the review loop's "Reviewer rules")
- Modify: `skills/patchmill-frontend-review/SKILL.md` ("Reviewer")

**Interfaces:**

- Produces: the section heading `## Reviewer model` in
  `patchmill-implementation`, which the frontend review refers to by name.

- [ ] **Step 1:** Add `## Reviewer model` to `patchmill-implementation`, after
      "Wait for your own subagents". It states the same rule as Task 1. Case 3
      always uses the orchestrator-model fallback here, because the review loop
      runs with "No author present", also in an Interactive Issue run.
- [ ] **Step 2:** In the review loop's reviewer rules, replace "Choose the model
      and pass the model and thinking level explicitly." with "Choose each
      reviewer's model as Reviewer model says."
- [ ] **Step 3:** In "Execute and validate", after the sentence that names
      `subagent-driven-development`, add: when you follow it, the Reviewer model
      section replaces its Model Selection for each reviewer and re-reviewer
      dispatch; implementer model choice does not change.
- [ ] **Step 4:** In `patchmill-frontend-review` "Reviewer", replace "Pass
      explicitly resolved model and thinking values." with "Choose its model as
      the implementation skill's Reviewer model section says."
- [ ] **Step 5:** Run Prettier and markdownlint on both files. Expected: no
      findings.
- [ ] **Step 6:** Commit:
      `fix(skills): use the configured reviewer model in implementation`.

### Task 3: Generic rule in pr-review-loop

**Files:**

- Modify: `skills/pr-review-loop/references/agent-notes.md` ("Pi")
- Modify: `skills/pr-review-loop/SKILL.md` (section 2 item 3, section 12 table)

- [ ] **Step 1:** In agent-notes "Pi", replace the bullet "Pass the model
      explicitly as `provider/id`..." with: run
      `subagent({ action: "models", agent: "reviewer" })`. When the chosen model
      is the reviewer's configured model (`Source` ends with `override` or
      `agent config`), omit `model`. Otherwise pass an exact `provider/id` from
      `subagent({ action: "models" })`, with a thinking suffix. Never compose an
      ID. Keep the existing warning that an omitted model with no configuration
      inherits the session model.
- [ ] **Step 2:** In `SKILL.md` section 2, item 3, add that
      `references/agent-notes.md` says how to read the reviewer setting in
      specific agents.
- [ ] **Step 3:** In the section 12 table, add the row "Section 5: the
      reviewer's configured model is unavailable" with the behavior "Use the
      session's own model with the configured thinking level. Say so in the
      Result line. Do not ask." In normal mode, the existing ask-once rule
      applies; add one sentence to section 5 that says to ask the author before
      round 1 in that case.
- [ ] **Step 4:** Run Prettier and markdownlint on both files. Expected: no
      findings.
- [ ] **Step 5:** Commit:
      `fix(skills): read the reviewer setting before choosing a model`.

### Task 4: Sync the pack and verify

**Files:**

- Modify: `.patchmill/skills/**` (generated by sync)

- [ ] **Step 1:** Run `npm ci`, then `npm run skills:sync`.
- [ ] **Step 2:** Run `npm run skills:check`. Expected: exit 0.
- [ ] **Step 3:** Run `git diff --stat .patchmill/skills`. Expected: only
      `patchmill-planning`, `patchmill-implementation`,
      `patchmill-frontend-review`, `pr-review-loop` files and the manifest
      hashes change. No vendored superpowers file changes.
- [ ] **Step 4:** Run `rg -n "most capable|explicitly|provider/id" skills`.
      Check each match against the Review Focus list. Expected: no match tells
      the agent to pass a model for the `reviewer` without the lookup.
- [ ] **Step 5:** Run `npm run lint` and `npm test`. Expected: both pass.
- [ ] **Step 6:** Commit: `chore(skills): sync the installed skill pack`.
- [ ] **Step 7:** In the final summary, name the possible pi-subagents
      follow-up: a warning when an explicit `model` replaces a configured
      override.

## Visual explanation

Tasks 1 to 3 edit separate files and can run in any order. Task 2 owns the
section that the frontend review refers to. Task 4 depends on all three.

```mermaid
flowchart LR
    T1["Task 1: planning skill"] --> T4["Task 4: sync and verify"]
    T2["Task 2: implementation + frontend review"] --> T4
    T3["Task 3: pr-review-loop"] --> T4
```
