# Reviewer model rule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Make every Patchmill-owned reviewer dispatch use the configured
reviewer model. Pass a model only from a maintainer list in the session, or as
an exact registry ID when no reviewer model is configured.

**Architecture:** Skill prose only. `patchmill-planning` and
`patchmill-implementation` each get a Reviewer model section with the full rule
from the spec. `patchmill-frontend-review` refers to the implementation copy.
`pr-review-loop` gets a generic form of the rule. Each commit carries the synced
`.patchmill/skills` copy.

**Tech Stack:** Markdown skills, `npm run skills:sync`, Prettier, markdownlint.

**Spec:**
[`docs/specs/2026-12-12-issue-505-reviewer-dispatches-override-the-configured-revi-design.md`](../specs/2026-12-12-issue-505-reviewer-dispatches-override-the-configured-revi-design.md)

**Inputs:** the spec above and its inline Visual explanation. The spec has no
mockup and no Spec explainer.

## Global Constraints

- Lookup: `subagent({ action: "models", agent: "reviewer" })`. Fields:
  `Effective model`, `Source`, `Thinking`, `Current session model`.
- Registry list: `subagent({ action: "models" })`. It shows at most 80 IDs.
- Configured: `Source` ends with `override` or `agent config`. Not configured:
  `inherits current session model` or `<scope> defaultModel`. Classify the
  source before you check the unavailable marker.
- Unavailable marker, verbatim: `(unavailable in the active model registry)`.
- Thinking suffix values: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`,
  `max`. Never write `:default`.
- Configured and available: omit `model`. Never compose a model ID.
- In Patchmill-owned dispatches, the configured reviewer model is authoritative.
  Only a list that the maintainer gives in the current session replaces it.
  `AGENTS.md` lists do not. Pass a maintainer list's IDs exactly. When such a
  list applies, case 3 (unavailable configured model) does not apply.
- `pr-review-loop` keeps its own section 2 order outside Patchmill. A caller's
  model-selection rule replaces that order. The implementation skill's caller
  rule is: (1) maintainer-named models in the session; (2) the configured
  reviewer model without `model`, over `AGENTS.md` lists; (3) with no configured
  model, only IDs that `subagent({ action: "models" })` shows, with `AGENTS.md`
  rules as a filter or order, never as a source of IDs; (4) an unavailable
  configured model: unattended mode falls back to the session model unless
  excluded, else `Incomplete: no allowed reviewer model`; normal mode asks the
  author. The implementation skill gives this rule in both modes, including the
  Console's normal-mode loop during a Review wait.
- In no-pin selection, only a maintainer's current-session list may pass an ID
  that the registry output does not show. The unattended fallback is separate:
  it copies `Current session model` from the lookup exactly, subject to
  exclusions, also when the 80-ID list does not show it.
- Exclusions never permit a substitute model.
- Case 3 and exclusions ask when someone can answer: interactive planning, the
  normal `pr-review-loop` mode, and SDD task reviews. Unattended planning, the
  implementation review loop, and the frontend review cannot ask.
- The fallback model must pass the exclusion check (`pr-review-loop` section 2).
- Excluded model or no allowed model: ask when a maintainer can answer;
  otherwise Planning returns `needs-input` and the review loop stops with
  `Incomplete: no allowed reviewer model`.
- Failure bound: one repeat lookup after "Unknown subagent model". A second
  failure asks or stops (`Incomplete: reviewer model failed`).
- Record what ran: the `model` field of the run's metadata file, found by run
  ID: `find "$(dirname "$PI_SESSION_FILE")" -name '<run id>_*_meta.json'`, then
  up to three parent folders. Never search relative to the worktree. When
  `PI_SESSION_FILE` is unset or empty, do not search. Without the file, record
  the requested values, marked `requested`.
- The section-by-section text of the rule is the spec's "The Reviewer model
  rule" section. Copy its decisions, not its wording, into each skill.
- Do not edit the vendored superpowers files in `.patchmill/skills` by hand.
- Write skill prose by the `simple-english` rules (pragmatic mode).
- `pr-review-loop` text stays generic: no Patchmill terms such as Planning
  review or Interactive Issue run.
- Each commit includes the `skills/` edit and its synced `.patchmill/skills`
  copy, so `npm run skills:check` passes on every commit.

## Review Focus

- A reviewer override exists: no Patchmill skill, and no SDD template that the
  wrapper uses, still makes the agent pass `model` for the `reviewer`.
- Only `subagents.defaultModel` is set, and its model is unavailable: the rule
  goes to case 2, not to the fallback.
- A reviewer override with no thinking level: the lookup prints
  `Thinking: default`, and the fallback adds no suffix.
- `AGENTS.md` names reviewer models and a reviewer override exists, in a
  Patchmill run: every Patchmill dispatch, the review loop included, omits
  `model` and uses the override.
- No reviewer model is configured, in a Pi run of the review loop: the loop
  rotates families among the IDs that `subagent({ action: "models" })` shows,
  and it does not ask in unattended mode.
- The fallback model is excluded by a project rule: unattended runs stop with
  `Incomplete: no allowed reviewer model`, and they do not dispatch.
- An async reviewer run: the record finds the metadata file by run ID, not
  through the `bg_wait` result path.
- No reviewer override, and `AGENTS.md` names a stale reviewer ID that the
  registry output does not show, in a Patchmill run: the loop does not pass it.
- The Console runs the normal-mode loop during a Review wait, with a reviewer
  override and an `AGENTS.md` list: the loop omits `model` and uses the
  override.

No task adds automated tests. The changes are prose (Testing Value Gate). Task 4
checks each item above by direct inspection, and it observes one real async
dispatch.

## Prerequisite

Run `npm ci` once in the worktree after the first skill edit and before the
first sync, as `AGENTS.md` says. Every task runs `npm run skills:sync`, which
reads upstream skills from `node_modules`.

---

### Task 1: Reviewer model rule in the planning skill

**Files:**

- Modify: `skills/patchmill-planning/SKILL.md` ("Planning review" → "Running a
  review", "Review record")
- Modify: `.patchmill/skills/**` (sync)

- [ ] **Step 1:** Add a `### Reviewer model` subsection directly after "Running
      a review". It states the spec's full rule: classification, the three
      cases, maintainer model lists (`AGENTS.md` lists do not replace the
      configured model), exclusions, the failure bound, and "Record what ran".
      Case 3 and exclusions: interactive runs ask the maintainer and wait;
      unattended runs use the fallback or return `needs-input`.
- [ ] **Step 2:** In "Running a review", replace "Select the most capable
      available review model and pass its model and thinking settings
      explicitly." with "Choose the reviewer model as Reviewer model says."
- [ ] **Step 3:** In "Review record", change "The reviewer agent, model,
      thinking level, and base revision." to take the model and thinking level
      from "Record what ran", and to name the model source.
- [ ] **Step 4:** Run `npm run skills:sync`, `npm run skills:check`,
      `npx prettier --check skills/patchmill-planning/SKILL.md`, and
      `npx markdownlint-cli2 skills/patchmill-planning/SKILL.md`. Expected: all
      pass.
- [ ] **Step 5:** Commit the source and the synced copy:
      `fix(skills): use the configured reviewer model in planning review`.

### Task 2: Reviewer model rule in implementation and frontend review

**Files:**

- Modify: `skills/patchmill-implementation/SKILL.md` ("Execute and validate",
  the review loop's reviewer rules)
- Modify: `skills/patchmill-frontend-review/SKILL.md` ("Reviewer")
- Modify: `.patchmill/skills/**` (sync)

**Interfaces:**

- Produces: the heading `## Reviewer model` in `patchmill-implementation`. The
  frontend review refers to it by that name.

- [ ] **Step 1:** Add `## Reviewer model` to `patchmill-implementation`, after
      "Wait for your own subagents". It states the same rule as Task 1. For the
      review loop and the frontend review, case 3 uses the fallback, and
      exclusions or a second failure stop with `needs-input`. Say why: the
      review loop runs with "No author present", also in an Interactive Issue
      run. For SDD task reviews, case 3, exclusions, and a second failure ask
      the operator, through the supervisor channel in an Interactive Issue run,
      because SDD runs only when an interactive operator asked for it.
- [ ] **Step 2:** In the review loop's reviewer rules, replace "Choose the model
      and pass the model and thinking level explicitly." with "Choose each
      reviewer's model as Reviewer model says." Give the loop the four-step
      model-selection rule from Global Constraints as a caller fact, and the
      record rule for the `Model` cell. In the paragraph "When an agent works
      directly in a chat with the maintainer", add that the normal-mode loop
      gets the same caller rule; there, case 4 asks the author.
- [ ] **Step 3:** In "Execute and validate", after the sentence that names
      `subagent-driven-development`, add a paragraph: when you follow it,
      dispatch its task reviews and re-reviews to the canonical `reviewer`
      agent. The Reviewer model section replaces its Model Selection for those
      dispatches. It also replaces the `model: [MODEL — REQUIRED ...]` field of
      its `task-reviewer-prompt.md` and `re-review-prompt.md`: omit `model` when
      the rule says so. Implementer model choice does not change.
- [ ] **Step 4:** In `patchmill-frontend-review` "Reviewer", replace "Pass
      explicitly resolved model and thinking values." with "Choose its model as
      the implementation skill's Reviewer model section says."
- [ ] **Step 5:** Run `npm run skills:sync`, `npm run skills:check`, and
      Prettier and markdownlint on both files. Expected: all pass.
- [ ] **Step 6:** Commit the sources and the synced copy:
      `fix(skills): use the configured reviewer model in implementation`.

### Task 3: Generic rule in pr-review-loop

**Files:**

- Modify: `skills/pr-review-loop/references/agent-notes.md` ("Pi")
- Modify: `skills/pr-review-loop/SKILL.md` (sections 2, 4, 5, 11, 12)
- Modify: `.patchmill/skills/**` (sync)

- [ ] **Step 1:** In agent-notes "Pi", replace the bullet "Pass the model
      explicitly as `provider/id`..." with the generic rule: run
      `subagent({ action: "models", agent: "reviewer" })` before section 2
      decides. When the chosen model is the reviewer's configured model
      (`Source` ends with `override` or `agent config`), omit `model`. Pass a
      model that section 2 names exactly as named. Otherwise choose from the IDs
      that `subagent({ action: "models" })` shows. Never compose an ID. Never
      add `:default`. After the run, find `<run id>_*_meta.json` by name, from
      the folder of `$PI_SESSION_FILE` and up to three parent folders, and read
      its `model` field for the `Model` cell.
- [ ] **Step 2:** In `SKILL.md` section 2, item 3, add that
      `references/agent-notes.md` tells how to read the reviewer setting in
      specific agents. Read it before you decide that there are no models and no
      rules. The normal-mode ask stays. Add: a model-selection rule that the
      caller gives replaces the section 2 order.
- [ ] **Step 3:** In section 5, add: the candidates are the allowed models that
      the agent can pass by `references/agent-notes.md`; apply exclusions before
      you rank them. When no author-named or `AGENTS.md` list applies and the
      reviewer's configured model is unavailable, or when no allowed model is
      left, ask the author before round 1. Add: the `Model` cell holds the
      launched model and thinking level, for example `provider/id:xhigh`.
- [ ] **Step 4:** In section 4 (the retry after a reviewer failure) and section
      11, add: for an "Unknown subagent model" failure, run the lookup again
      before the one retry.
- [ ] **Step 5:** In section 12, make the "Section 2: no models and no model
      rules" row and the "Models" subsection take their candidates from
      `references/agent-notes.md` when the agent has a lookup. Agents without
      one keep today's behavior. Add two table rows: "Section 5: no section 2
      list applies and the reviewer's configured model is unavailable" → "Use
      the session's own model when section 2 allows it, with the configured
      thinking level when it is a level. Say so in the Result line. Do not ask."
      and "Section 5: no allowed reviewer model, or the session model is
      excluded" → "Stop with `Incomplete: no allowed reviewer model`."
- [ ] **Step 6:** Run `npm run skills:sync`, `npm run skills:check`, and
      Prettier and markdownlint on both files. Expected: all pass.
- [ ] **Step 7:** Commit the sources and the synced copy:
      `fix(skills): read the reviewer setting before choosing a model`.

### Task 4: Verify

**Files:** none changed, unless a check fails.

- [ ] **Step 1:** Run
      `git diff --stat "$(git merge-base main HEAD)" HEAD -- .patchmill/skills`.
      Do not compare with the current tip of `main`: it can contain later
      vendored updates. Expected: only `patchmill-planning`,
      `patchmill-implementation`, `patchmill-frontend-review`, `pr-review-loop`
      files and the manifest hashes change. No vendored superpowers file
      changes.
- [ ] **Step 2:** Run
      `rg -n "most capable|explicitly|provider/id|MODEL" skills .patchmill/skills/subagent-driven-development/*-prompt.md`.
      Check each match against the Review Focus list and the wrapper paragraph.
      Expected: no reviewer dispatch passes a model without the rule.
- [ ] **Step 3:** Run `npm run lint` and `npm test`. Expected: both pass.
- [ ] **Step 4:** Observed dispatch: follow the edited "Reviewer model" text of
      `patchmill-implementation`. Run the lookup, dispatch one short `reviewer`
      task with `async: true` (for example "Reply with the word ready"), wait
      with `bg_wait`, and find the metadata file from
      `$(dirname "$PI_SESSION_FILE")` and its parent folders, as the rule says.
      Expected: the dispatch passed no `model`, and the metadata `model` is the
      configured `provider/id:thinking`. Record the value in the pull request
      body.
- [ ] **Step 5:** In the final summary, name the possible pi-subagents
      follow-up: a warning when an explicit `model` replaces a configured
      override.

## Visual explanation

Tasks 1 to 3 edit separate files and can run in any order. Each one syncs the
pack in its own commit. Task 2 owns the section that the frontend review refers
to. Task 4 depends on all three.

```mermaid
flowchart LR
    T1["Task 1: planning skill + sync"] --> T4["Task 4: verify + observed dispatch"]
    T2["Task 2: implementation + frontend review + sync"] --> T4
    T3["Task 3: pr-review-loop + sync"] --> T4
```

## Planning review

### Pass 1: combined spec and plan review

- **Scope:** combined; spec and plan
  (`docs/plans/2026-12-12-issue-505-reviewer-dispatches-override-the-configured-revi-plan.md`
  and
  `docs/specs/2026-12-12-issue-505-reviewer-dispatches-override-the-configured-revi-design.md`).
- **Reviewer:** canonical `reviewer`, `openai-codex/gpt-6.2-sol`, thinking
  `xhigh` (source: configured, `user override`; dispatched without `model`; run
  metadata `openai-codex/gpt-6.2-sol:xhigh`). Base revision `9403b30`.
- **Reviewed body SHA-256:** spec
  `233bd7cd5fb46de2292ce97a9e871464042228dc7d4715009039414ddad0d861`, plan
  `2cd63eb954a38ed53a0fbe86e84195fde794020a886888ea810155002506a4b7` (commit
  `8217c7c`). The plan was compared with the spec at that hash.
- **Survey:** reviewer selection belongs to pi-subagents; the skills own the
  dispatch policy. No new module, seam, or adapter. The installed 0.90.0
  `models` action exposes the effective model, source, and thinking.
- **Findings:**
  - B1 (blocker) — named project models could replace the pin, and the fallback
    could select an excluded model. **Accepted:** added "Explicit model lists"
    and the exclusion check, and aligned the diagram.
  - B2 (blocker) — the `models` list shows only 80 IDs. **Accepted:** case 2
    chooses only shown IDs; named IDs pass exactly as named.
  - B3 (blocker) — the fallback could append `:default`; the marker on a
    `defaultModel` was misclassified. **Accepted:** classify the source first,
    suffix only real levels, and add a failure bound.
  - B4 (blocker) — SDD reviewer templates require `[MODEL]`. **Accepted:** the
    wrapper paragraph names the canonical `reviewer` and replaces that field.
  - B5 (blocker) — the record must show what ran. **Accepted:** added "Record
    what ran" from the run metadata, and an observed dispatch in Task 4.
  - S1 (suggestion) — intermediate commits fail the pack check. **Accepted:**
    each task syncs and commits the pack.
- **Inspection limits:** no live Pi launch with the edited skills; edge cases
  were probed with an in-memory registry.
- **Confirmation (commit `a3b90f8`; spec
  `d1b2f716477315d85755bffb227e81e0d887bd7ebf9faf70664bab3e079096fe`, plan
  `a04b31ef1d81974f41f3aeb474845babe46f2ca721250f786ea9d09668b22a7d`):** B2, B4,
  and S1 corrected. B1, B3, and B5 still had gaps, and N1 was new:
  - B1 — an unavailable pin could displace a valid list, and the fallback did
    not need to pass section 2. **Accepted:** case 3 applies only when no list
    applies, and the fallback must pass the exclusion check. Intent and Goals
    name the list exception.
  - B3 — the retry rule was not reconciled with `pr-review-loop` sections 4
    and 11. **Accepted:** a fresh lookup runs before that one retry, and the
    interactive mode asks.
  - B5 — async runs do not expose the Transcript path. **Accepted:** async runs
    read `metadataPath` from the terminal `bg_wait` result. Task 4 observes an
    async dispatch.
  - N1 — interactive SDD task reviews were treated as unattended. **Accepted:**
    SDD task reviews ask the operator.
  - Suggestion — `npm ci` only in Task 1. **Accepted:** moved to a Prerequisite
    section.
- **Final body SHA-256:** spec
  `d1b2f716477315d85755bffb227e81e0d887bd7ebf9faf70664bab3e079096fe`, plan
  `a04b31ef1d81974f41f3aeb474845babe46f2ca721250f786ea9d09668b22a7d` (the
  confirmed state).
- **Outcome:** `blocked`. Blockers remained after the confirmation. The
  corrections after the confirmation are not reviewed, so this record is not
  current for the documents.

### Pass 2: combined spec and plan review (maintainer request)

- **Scope:** combined; spec and plan. The maintainer asked for this new review
  after pass 1 ended `blocked`.
- **Reviewer:** canonical `reviewer`, `openai-codex/gpt-6.2-sol`, thinking
  `xhigh` (source: configured, `user override`; dispatched without `model`).
  Base revision `9403b30`.
- **Reviewed body SHA-256:** spec
  `baf16556418c53e3b681bb29b89f06e823876e2d8f1ddc3490d8c676b2368f59`, plan
  `2afe4c738d1391148d198d8cef3c7459d18142e49dee238eded9af8d7b2adb2c` (commit
  `4e999a1`). The plan was compared with the spec at that hash.
- **Survey:** the skills choose dispatch arguments; pi-subagents resolves the
  model. The SDD wrapper is needed because the vendored templates require a
  model. Direct inspection and one observed dispatch fit the Testing Value Gate.
- **Findings:**
  - B1 (blocker) — an `AGENTS.md` list could replace an available pin in
    Patchmill dispatches. **Accepted:** the configured model is authoritative.
    Only a list that the maintainer gives in the session replaces it.
  - B2 (blocker) — `pr-review-loop` §2, the §12 "no models" row, and the
    "Models" subsection competed with the new rule. **Accepted:** all of them
    now take candidates from the agent-notes lookup. Agents without a lookup
    keep today's behavior.
  - B3 (blocker) — `metadataPath` from `bg_wait` is not visible to the model.
    **Accepted:** find the metadata file by run ID.
  - S1 (suggestion) — diagram order. **Accepted:** "Prepare arguments without
    model".
  - S2 (suggestion) — `npm ci` order. **Accepted:** after the first skill edit,
    before the first sync.
- **Inspection limits:** no live launch with the edited skills; an in-memory
  probe checked precedence and the async result reference.
- **Confirmation (commit `b9476c4`; spec
  `d17149368636738f7dcc53e8b572c2318ced11f7f7fe52396d3ff8eb7a5fe7cb`, plan
  `c9a1d88db8bf1582e28e8d215c294e90d6234640f4701048c4ee8fced6b38eab`):** B2 was
  corrected. B1 and B3 still had gaps:
  - B1 — the caller rule did not replace the §2 order, and "only allowed model"
    conflicted with the maintainer list and the fallback. **Accepted:** §2
    honors a caller's model-selection rule. The Patchmill caller gives a
    four-step order: maintainer list, configured model, the loop's own order,
    fallback.
  - B3 — `find .patchmill/runs` fails from the issue worktree, because run files
    are in the runner checkout. **Accepted:** search from
    `$(dirname "$PI_SESSION_FILE")` and up to three parent folders, never
    relative to the worktree.
- **Final body SHA-256:** spec
  `d17149368636738f7dcc53e8b572c2318ced11f7f7fe52396d3ff8eb7a5fe7cb`, plan
  `c9a1d88db8bf1582e28e8d215c294e90d6234640f4701048c4ee8fced6b38eab` (the
  confirmed state).
- **Outcome:** `blocked`. The corrections after the confirmation are not
  reviewed.

### Pass 3: combined spec and plan review (maintainer request)

- **Scope:** combined; spec and plan. The maintainer asked for this new review
  after pass 2 ended `blocked`.
- **Reviewer:** canonical `reviewer`, `openai-codex/gpt-6.2-sol`, thinking
  `xhigh` (source: configured, `user override`; dispatched without `model`).
  Base revision `9403b30`.
- **Reviewed body SHA-256:** spec
  `ff6d37b3dbebc90ec950b1df46cfcec16072f684866a056d9a1efa2164c9b329`, plan
  `39138c254a03bb4a92c81f28ab76bf3dca7c44dd31db8d302aefb9e062e12310` (commit
  `35b49a7`). The plan was compared with the spec at that hash.
- **Survey:** the skills own the dispatch policy; the kernel does not choose
  reviewer models. Omitting `model` keeps the configured choice. No new module
  or adapter. The SDD wrapper targets the vendored templates correctly.
- **Findings:**
  - B1 (blocker) — the Console's normal-mode loop during a Review wait did not
    get the Patchmill caller rule. **Accepted:** the implementation skill gives
    the same rule in both modes. The mode only decides ask or fall back.
  - B2 (blocker) — with no pin, an unchecked `AGENTS.md` ID could reach launch.
    **Accepted:** `AGENTS.md` rules only filter or order the shown IDs.
  - B3 (blocker) — Task 4 compared with the moving `main` tip. **Accepted:**
    compare with `git merge-base main HEAD`.
  - S1 (suggestion) — unset `PI_SESSION_FILE`. **Accepted:** do not search;
    record requested values.
- **Inspection limits:** no full test suite and no live launch with the edited
  skills.
- **Confirmation (commit `5dcbb39`; spec
  `84f08386d7e9b8c49a156d05013648ef0aca9ad77e7cd800d379bb320e37eb75`, plan
  `fd4a492965804a9051321e7f81d72687872c45e2d018d9debdd9ac2e3a2d42cb`):** B1, B2,
  B3, and S1 corrected. One new finding:
  - N1 — "only a maintainer list may pass an unlisted ID" conflicted with the
    unattended fallback, because the session model can be outside the 80-ID
    list. **Accepted:** the restriction applies to no-pin selection only. The
    fallback copies `Current session model` exactly, subject to exclusions.
- **Maintainer ruling:** the maintainer reviewed the N1 correction (commit
  `922bf42`, one plan Global Constraints line) and accepted it without a further
  review pass. N1 disposition: **Accepted**, settled by the maintainer.
- **Final body SHA-256:** spec
  `84f08386d7e9b8c49a156d05013648ef0aca9ad77e7cd800d379bb320e37eb75`, plan
  `8004ba6649e0c716168e7691fee95dd30269875f49f38a1466ffd1d2d383a728`.
- **Outcome:** `ready`. Every finding has a disposition.
