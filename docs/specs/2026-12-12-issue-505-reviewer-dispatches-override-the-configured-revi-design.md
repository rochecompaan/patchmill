# Use the configured reviewer model when skills dispatch a reviewer

Issue: [#505](https://github.com/rochecompaan/patchmill/issues/505)

## Revision after pull request review

> The maintainer reviewed pull request #518 and found the Design below too long
> for what it fixes, and duplicated across skills. The maintainer decided to
> ship a short core rule now and make the rest deterministic later.
>
> What this pull request now ships:
>
> - One rule, in `skills/pr-review-loop/references/agent-notes.md` (section
>   "Pi"): look up the reviewer with
>   `subagent({ action: "models", agent: "reviewer" })`. When it has a
>   configured model, dispatch without `model`. When that model is unavailable,
>   ask, or use the `Current session model` when nobody can answer. Copy any
>   other model ID exactly from `subagent({ action: "models" })`. Never compose
>   an ID or add `:default`.
> - `patchmill-planning`, `patchmill-implementation` (review loop and
>   `subagent-driven-development` task reviews), and `patchmill-frontend-review`
>   refer to that rule in one sentence each. The configured model wins over
>   model lists in project instructions.
>
> The detailed cases in "Design" (exclusion handling, failure bound, the
> metadata record, and the 80-ID cutoff) are not shipped as skill prose. A
> follow-up issue moves the decision into code: the kernel resolves the reviewer
> model and gives it to each session as an envelope fact. The Planning review
> records at the end of this document reviewed the longer design, before this
> revision.

## Intent

The operator configures the model of the `reviewer` subagent. Patchmill skills
must use that model. Today the skills tell the agent to choose a model and pass
it explicitly. The agent cannot see the configured model, so it guesses an ID. A
guessed ID can fail, or it can silently replace the operator's choice.

This change gives every Patchmill reviewer dispatch one rule, the **Reviewer
model rule**. The agent looks up the effective reviewer model first. When the
operator configured a model for the reviewer, the agent omits `model`. The agent
passes a model in two cases only. The maintainer names reviewer models in the
current session, or no reviewer model is configured and the agent copies the
exact ID from the registry list. It never composes an ID.

## Current behavior

- The operator's `.patchmill/pi-agent/settings.json` sets
  `subagents.agentOverrides.reviewer` to `openai-codex/gpt-6.2-sol` with
  thinking `xhigh`. This file is local to the checkout and is not committed.
- `skills/patchmill-planning/SKILL.md`, "Running a review", says: "Select the
  most capable available review model and pass its model and thinking settings
  explicitly."
- `skills/patchmill-implementation/SKILL.md`, the reviewer rules for the review
  loop, say: "Choose the model and pass the model and thinking level
  explicitly."
- `skills/patchmill-frontend-review/SKILL.md`, "Reviewer", says: "Pass
  explicitly resolved model and thinking values."
- `skills/pr-review-loop/references/agent-notes.md`, section "Pi", says: "Pass
  the model explicitly as `provider/id`." Section 2 of
  `skills/pr-review-loop/SKILL.md` lists "the project's own reviewer agent
  settings, such as a project subagent override" as a model source, but it does
  not say how the agent can read that setting.
- The vendored `executing-plans` and `subagent-driven-development` skills are
  byte-for-byte copies of upstream superpowers v7.0.2. They tell the agent to
  use the most capable model and to always pass the model explicitly. Patchmill
  copies them without changes and cannot edit them.
- pi-subagents precedence, strongest first, is: per-run `model` →
  provider-scoped role override → `agentOverrides.<name>.model` → agent
  frontmatter `model` → `subagents.defaultModel` → parent session model
  (`docs/models.md` in pi-subagents 0.90.0). So an explicit `model` always wins
  over the override.

Evidence from #378: the first Planning review dispatch used
`anthropic/claude-opus-5-5:high` and failed with "Unknown subagent model". All
later dispatches used `claude-bridge/claude-opus-5-5:high`. None used the
configured `openai-codex/gpt-6.2-sol` with `xhigh`.

### The lookup already exists

pi-subagents 0.90.0, the pinned version, already has the lookup that the issue
asks for upstream:

- `subagent({ action: "models", agent: "reviewer" })` prints the agent's
  `Effective model`, its `Source`, and its `Thinking`, with overrides applied
  (`handleModels` in
  `node_modules/pi-subagents/src/agents/agent-management.js`).
- `Source` is one of: `project override` or `user override`,
  `<scope> defaultModel`, `<source> agent config`, or
  `inherits current session model` (`formatModelSource`).
- An effective model that the registry cannot resolve has the suffix
  `(unavailable in the active model registry)`.
- The output also prints `Current session model:` and its `provider/id`.
- `subagent({ action: "models" })` lists the exact `provider/id` of available
  models, sorted, but only the first 80. Later IDs show as `... and N more`.
- The thinking level of a dispatch goes in a model suffix, such as
  `provider/id:high`. The `thinking` field is ignored on dispatch. When no
  thinking is set, the lookup prints `Thinking: default`. `default` is not a
  valid suffix: `provider/id:default` fails with "Unknown subagent model".
- After a run, pi-subagents writes a metadata file
  `<run id>_reviewer_<n>_meta.json` in the session's `subagent-artifacts`
  folder. It has a `model` field with the launched `provider/id:thinking`, and a
  `requestedModel` field. The model-visible result of an async run does not name
  this file reliably: `bg_wait` puts a `Result [<run id>]: <path>` line in the
  text, and the path can be a raw result or a completion archive. The run ID is
  always known, so a search by file name finds the file. The Planning review of
  this spec shows `"model": "openai-codex/gpt-6.2-sol:xhigh"` for a dispatch
  without `model`.

## Goals

- Each Patchmill-owned reviewer dispatch uses the configured reviewer model when
  one exists, and it does not pass `model`. The only exception is a list of
  reviewer models that the maintainer gives in the current session.
- When no reviewer model is configured, the agent passes an exact `provider/id`
  copied from the registry list.
- No skill tells the agent to compose or guess a model ID.
- The Planning review record and the review loop evidence name the model and
  thinking level of each reviewer. They use the run metadata when the agent
  finds it, and mark the value `requested` when it does not.

## Non-goals

- Changes to the vendored superpowers files. Patchmill does not control them.
- Changes to pi-subagents. The lookup exists. A warning when an explicit `model`
  replaces a configured override is a possible upstream follow-up, outside this
  change.
- Changes to implementer or worker model choice in
  `subagent-driven-development`. Only reviewer dispatches change.
- Kernel code changes. The kernel does not dispatch reviewers.

## Anti-goals

- Do not hard-code a model ID, a provider, or the operator's settings path in a
  skill.
- Do not make the agent read `settings.json` files. The `models` action applies
  every precedence rule, so the agent reads the result, not the inputs.

## Approaches

1. **Look up, then omit (chosen).** The agent runs the `models` action for
   `reviewer`. A configured reviewer model means "omit `model`". pi-subagents
   then applies the override itself, with its thinking level. This uses the tool
   that the agent already has, and it has no copy step that can go wrong.
2. **Look up, then copy.** The agent copies the effective model and thinking
   into an explicit `model` argument. This gives the same result when the copy
   is correct. But it keeps the explicit argument that hides the override, and a
   copy mistake replaces the operator's choice again. Rejected.
3. **Always omit `model`.** With no configured model, the reviewer then inherits
   the session model, which can be a mid-tier model. The issue asks for the most
   capable model in that case. Rejected.

## Design

### The Reviewer model rule

Before the first reviewer dispatch of a session, the agent runs
`subagent({ action: "models", agent: "reviewer" })` and reads `Effective model`,
`Source`, and `Thinking`. It first classifies `Source`, then chooses one case:

- **Configured** sources end with `override` or `agent config`. The operator
  chose a model for the reviewer.
- **Not configured** sources are `inherits current session model` and
  `<scope> defaultModel`. `subagents.defaultModel` is a default for all
  subagents, not a choice for the reviewer. The issue asks for the most capable
  model when no reviewer override exists.

The cases:

1. **Configured and available.** The effective model has no unavailable marker.
   Dispatch the reviewer without `model`. pi-subagents applies the configured
   model and thinking level.
2. **Not configured.** Run `subagent({ action: "models" })`. Choose the most
   capable model among the IDs that the output shows. Copy its exact
   `provider/id`. Add a thinking suffix, for example `:high`, only when you want
   a level other than the agent default. Never compose an ID. A model that the
   list does not show is not a candidate in this case.
3. **Configured but unavailable.** No maintainer list applies, and the effective
   model has the suffix `(unavailable in the active model registry)`. Do not
   choose a substitute on your own:
   - When a maintainer can answer, ask the maintainer and wait.
   - When no maintainer can answer, use the orchestrator model: copy the
     `Current session model` from the same output exactly. Add the `Thinking`
     value as a suffix only when it is a level (`off`, `minimal`, `low`,
     `medium`, `high`, `xhigh`, or `max`). Never add `:default`. The fallback
     must pass the exclusion check below. Record the fallback and its reason.

The unavailable marker applies only to case 3. A not-configured source always
goes to case 2, also when its effective model has the marker. When a maintainer
list applies, the cases do not apply: the list selects the reviewer, and a
broken configured model does not matter.

#### Explicit model lists

In a Patchmill-owned dispatch, the configured reviewer model is authoritative.
Only the maintainer can replace it, by naming reviewer models in the current
session. Model lists in project instructions, such as `AGENTS.md`, do not
replace it. This is the issue's requirement: when a reviewer override exists, do
not pass `model`.

With a maintainer list, pass each model as an explicit `provider/id`. Copy the
ID from the `subagent({ action: "models" })` output when it shows the ID. When
the output does not show it, because the list stops at 80 IDs, pass the ID
exactly as the maintainer wrote it. Never pass a model that no list names.

`pr-review-loop` is a portable skill. Outside Patchmill, its own section 2 order
stays: author-named models, then `AGENTS.md` rules, then the reviewer setting.
The loop's section 2 gets one new sentence: a model-selection rule that the
caller gives replaces the section 2 order. In Patchmill, the implementation
skill gives a model-selection rule as a caller fact, in this order:

1. models that the maintainer names in the current session, passed exactly as
   named;
2. the configured reviewer model, dispatched without `model`, which replaces
   `AGENTS.md` lists;
3. when no reviewer model is configured, IDs that
   `subagent({ action: "models" })` shows. `AGENTS.md` rules only filter or
   order those IDs. They never supply an ID that the output does not show;
4. for a configured model that is unavailable: in unattended mode, the session
   model when no exclusion forbids it, else
   `Incomplete: no allowed reviewer model`; in normal mode, ask the author.

The implementation skill gives this same rule in both loop modes: the unattended
loop of an implementation run, and the normal interactive loop that the Console
runs during a Review wait (`src/console/tools.ts` sends the Console to the
implementation skill, and its "When an agent works directly in a chat" paragraph
starts the normal mode). The mode only decides whether case 4 asks or falls
back.

With a configured reviewer model, the loop then runs one family and says so in
the Result line, as its "Models" subsection already describes. When no reviewer
model is configured, the loop keeps its family rotation. Its candidates are the
most capable IDs of each family that `subagent({ action: "models" })` shows.

Exclusions are separate from substitution. A rule that excludes a model never
permits another model in its place. A rule that excludes a model or a provider
always applies. When the configured model, the chosen model, or the fallback
model is excluded, do not dispatch:

- When a maintainer can answer, ask the maintainer and wait.
- When no maintainer can answer, stop. Planning returns `needs-input`. The
  review loop stops with `Incomplete: no allowed reviewer model`.

#### Failure bound

The lookup runs once per session. When a dispatch fails with "Unknown subagent
model", run the lookup again and apply the rule one more time. When the second
dispatch also fails, do not guess another ID. Ask when a maintainer can answer.
Otherwise stop: Planning returns `needs-input`, and the review loop stops with
`Incomplete: reviewer model failed`. Give the error text in both cases.

`pr-review-loop` already allows one more reviewer after a failure (section 4)
and stops early when a reviewer fails twice (section 11). Its one retry is this
same retry: for an "Unknown subagent model" failure, run the lookup again before
it. Its interactive mode then asks the author instead of stopping.

#### Record what ran

After the reviewer finishes, find its metadata file by name. The run ID is in
the launch receipt, the `bg_wait` result, and `subagent({ action: "status" })`.
Pi sets `PI_SESSION_FILE` to the absolute path of the current session file, when
the session has a file. When the variable is unset or empty, do not search:
record the requested values. Otherwise search its folder for
`<run id>_*_meta.json`:
`find "$(dirname "$PI_SESSION_FILE")" -name '<run id>_*_meta.json'`. When the
file is not there, search the parent folders, one level at a time, up to three
levels. Do not search relative to the worktree: Patchmill keeps run files in the
runner checkout, not in the issue worktree. When the file exists, read its
`model` field. Record that `provider/id:thinking` as the model and thinking
level. Also record the model source: `configured`, `chosen`, `named`, or
`fallback` with its reason. When the metadata file does not exist, record the
values that you requested and mark them `requested`. A dispatch without `model`
then records the `Effective model` and `Thinking` from the lookup.

The Planning review record uses this for its "model, thinking level" entry. The
review loop puts it in the `Model` cell of its rounds table, for example
`openai-codex/gpt-6.2-sol:xhigh`.

### Who can answer in case 3

| Session                                                              | Case 3 behavior                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Interactive planning (the maintainer is in the chat)                 | Ask the maintainer and wait.                                               |
| Unattended planning                                                  | Use the orchestrator model.                                                |
| Implementation review loop (it always runs with "No author present") | Use the orchestrator model.                                                |
| SDD task reviews (only when an interactive operator asked for them)  | Ask the operator and wait.                                                 |
| Frontend review inside implementation                                | Use the orchestrator model.                                                |
| `pr-review-loop` in its normal interactive mode, such as the Console | Ask the author and wait. The Console still gets the Patchmill caller rule. |

The implementation agent runs the review loop in unattended mode, also in an
Interactive Issue run. So the review loop and the frontend review use the
fallback, as the maintainer decided for unattended runs. SDD task reviews are
different: implementation uses SDD only when an interactive operator asks for
per-task review, so that operator can answer. In an Interactive Issue run, the
implementation agent asks through its supervisor channel.

### Where the rule goes

| File                                                                | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills/patchmill-planning/SKILL.md`                                | Add a `### Reviewer model` subsection under "Planning review" with the full rule. "Running a review" refers to it instead of "Select the most capable available review model...". The record entry takes the model and thinking from "Record what ran" and names the model source.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `skills/patchmill-implementation/SKILL.md`                          | Add a `## Reviewer model` section with the full rule. The review loop's reviewer rule "Choose the model and pass the model and thinking level explicitly" becomes a reference to that section, plus the four-step model-selection rule as a caller fact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `skills/patchmill-implementation/SKILL.md` ("Execute and validate") | Add a short paragraph: when you follow `subagent-driven-development`, dispatch its task reviews and re-reviews to the canonical `reviewer` agent. The Reviewer model section replaces its Model Selection for those dispatches, and it replaces the `model: [MODEL — REQUIRED ...]` field of `task-reviewer-prompt.md` and `re-review-prompt.md`. Omit that field when the rule says so. Implementer model choice is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `skills/patchmill-frontend-review/SKILL.md`                         | "Pass explicitly resolved model and thinking values" becomes "Choose the model as the implementation skill's Reviewer model section says".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `skills/pr-review-loop/references/agent-notes.md` ("Pi")            | Replace "Pass the model explicitly" with the generic form of the rule: run the lookup before section 2 decides. Omit `model` when the chosen model is the reviewer's configured model. Pass named models exactly. Otherwise choose from the IDs that `subagent({ action: "models" })` shows. No `:default` suffix. Find the run metadata by run ID for the `Model` cell.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `skills/pr-review-loop/SKILL.md`                                    | Section 2: a caller's model-selection rule replaces the section 2 order. Read the reviewer setting (item 3) with the agent-notes lookup before you decide that there are no models and no rules. The existing ask in normal mode stays. Section 5: candidates are the allowed models that the agent can pass by the agent notes; apply exclusions before you rank them. When the configured model is the selected source and is unavailable, or no allowed model is left, ask the author before round 1. Sections 4 and 11: run the lookup again before the one retry after "Unknown subagent model". Section 12: the "no models and no model rules" row and the "Models" subsection take their candidates from the agent notes when the agent has a lookup; add rows for an unavailable configured model when no section 2 list applies (the session model, only when section 2 allows it) and for no allowed reviewer model (stop). Rounds table: the `Model` cell holds the launched `provider/id:thinking`. Agents without a lookup keep today's behavior. |

The full rule exists in two Patchmill entry skills: planning and implementation.
Planning does not depend on the implementation skill, so it carries its own
copy. The frontend review already refers to sections of the implementation
skill, so it refers to that copy. `pr-review-loop` is a portable skill that
projects use outside Patchmill. It keeps its own generic wording, without
Patchmill terms. The implementation skill gives the loop reviewer rules as
caller facts, and agent-notes already says that caller rules replace its advice.

The vendored `executing-plans` final review is already skipped by
`patchmill-implementation`. Only `subagent-driven-development` reviewer
dispatches need the override sentence.

After each `skills/` edit, run `npm run skills:sync` and commit the source and
the synced `.patchmill/skills` copy together. Then every commit passes the CI
pack check. Run `npm ci` once before the first sync.

### Reporting upstream

The issue asks to report the pi-subagents part. The lookup exists in 0.90.0, so
nothing is missing for this fix. The warning for an explicit `model` that
replaces a configured override stays a possible upstream request. This change
does not file it. The implementation summary names it as a follow-up for the
maintainer.

## Domain and architecture

Domain modeling and codebase design do not apply. The change edits skill prose
for one dispatch rule. It adds no module, interface, seam, or adapter, and no
code. It uses the existing terms **Planning review**, **reviewer**, and
**Interactive Issue run**. "Reviewer model rule" is a section name in two
skills, not a new domain term, so `GLOSSARY.md` does not change.

## Frontend design

Frontend design does not apply. The change has no browser-visible part.

## Proof

The change is skill prose. Under the Testing Value Gate, tests that assert
document text are not added. Verification is:

- Direct inspection: no Patchmill-owned skill under `skills/` tells the agent to
  pass a guessed model or "the most capable model" without the lookup. Search
  `skills/` for `most capable`, `explicitly`, and `provider/id`, and check each
  match against the rule.
- `npm run skills:check` passes after `npm run skills:sync`.
- `npm run lint` passes (Prettier and markdownlint).
- `npm test` passes, so the skill installer tests still accept the pack.
- Direct inspection of the SDD wrapper paragraph against
  `.patchmill/skills/subagent-driven-development/task-reviewer-prompt.md` and
  `re-review-prompt.md`: the paragraph replaces their required `model` field.
- Observed dispatch evidence: this spec's own Planning review applied the rule
  in the Console session. The lookup showed `Source: user override`. The
  dispatch passed no `model`. The run's `_meta.json` shows
  `"model": "openai-codex/gpt-6.2-sol:xhigh"`. The implementation repeats this
  check with one async reviewer dispatch after the edits, by the edited skill
  text. It finds the metadata file by run ID and records its `model` value in
  the pull request.

## Visual explanation

The flow below shows how a skill chooses the reviewer model.

```mermaid
flowchart TD
    A["Before the first reviewer dispatch"] --> B["subagent action models, agent reviewer"]
    B --> P{"Maintainer named reviewer models this session?"}
    P -- yes --> Q["Pass each named provider/id exactly"]
    P -- no --> C{"Source"}
    C -- "override or agent config" --> D{"Marked unavailable?"}
    D -- no --> E["Prepare arguments without model"]
    D -- yes --> F{"Can a maintainer answer?"}
    F -- yes --> G["Ask and wait"]
    F -- no --> H["Use Current session model; level suffix only, never :default"]
    C -- "defaultModel or inherits" --> I["subagent action models"]
    I --> J["Copy the most capable shown provider/id"]
    Q --> X{"Excluded by a project rule?"}
    E --> X
    H --> X
    J --> X
    X -- yes --> Y["Ask, or stop with needs-input / Incomplete"]
    X -- no --> R["Dispatch; record model from run _meta.json, found by run ID"]
```

The dispatch argument changes like this:

```diff
-subagent({ agent: "reviewer", model: "anthropic/claude-opus-5-5:high", task })
+subagent({ action: "models", agent: "reviewer" })
+  Source: user override → subagent({ agent: "reviewer", task })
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
