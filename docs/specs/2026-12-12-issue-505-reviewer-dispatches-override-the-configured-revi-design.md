# Use the configured reviewer model when skills dispatch a reviewer

Issue: [#505](https://github.com/rochecompaan/patchmill/issues/505)

## Intent

The operator configures the model of the `reviewer` subagent. Patchmill skills
must use that model. Today the skills tell the agent to choose a model and pass
it explicitly. The agent cannot see the configured model, so it guesses an ID. A
guessed ID can fail, or it can silently replace the operator's choice.

This change gives every Patchmill reviewer dispatch one rule, the **Reviewer
model rule**. The agent looks up the effective reviewer model first. When the
operator configured a model for the reviewer, the agent omits `model`. The agent
passes a model only when no reviewer model is configured, and then it copies the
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
- `subagent({ action: "models" })` lists every exact `provider/id` in the
  session's registry.
- The thinking level of a dispatch goes in a model suffix, such as
  `provider/id:high`. The `thinking` field is ignored on dispatch.

## Goals

- Each Patchmill-owned reviewer dispatch uses the configured reviewer model when
  one exists, and it does not pass `model`.
- When no reviewer model is configured, the agent passes an exact `provider/id`
  copied from the registry list.
- No skill tells the agent to compose or guess a model ID.
- The Planning review record and the review loop evidence name the model and
  thinking level that the reviewer actually used.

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
`Source`, and `Thinking`. It then chooses one of these cases:

1. **Configured.** `Source` ends with `override` or `agent config`, and the
   effective model is not marked unavailable. Dispatch the reviewer without
   `model`. Record the effective model and thinking level from the output.
2. **Not configured.** `Source` is `inherits current session model` or
   `<scope> defaultModel`. Run `subagent({ action: "models" })`. Choose the most
   capable model in the list. Copy its exact `provider/id` and add a thinking
   suffix, for example `:high`. Never compose an ID. Record the model and
   thinking level that you passed.
3. **Configured but unavailable.** The effective model has the suffix
   `(unavailable in the active model registry)`. Do not choose a substitute on
   your own:
   - When a maintainer can answer, ask the maintainer and wait.
   - When no maintainer can answer, use the orchestrator model: the
     `Current session model` from the same output, with the configured thinking
     level as a suffix. Record the fallback and its reason.

When project instructions, such as `AGENTS.md`, name reviewer models, they take
precedence. Copy each named model's exact `provider/id` from the
`subagent({ action: "models" })` list. This keeps the review loop's family
rotation (section 5 of `pr-review-loop`).

A `defaultModel` source counts as "not configured". `subagents.defaultModel` is
a default for all subagents, not a choice for the reviewer. The issue asks for
the most capable model when no reviewer override exists.

The lookup runs once per session. Repeat it when a dispatch fails with "Unknown
subagent model", then apply the rule again.

### Who can answer in case 3

| Session                                                              | Case 3 behavior              |
| -------------------------------------------------------------------- | ---------------------------- |
| Interactive planning (the maintainer is in the chat)                 | Ask the maintainer and wait. |
| Unattended planning                                                  | Use the orchestrator model.  |
| Implementation review loop (it always runs with "No author present") | Use the orchestrator model.  |
| Frontend review inside implementation                                | Use the orchestrator model.  |
| `pr-review-loop` in its normal interactive mode, such as the Console | Ask the author and wait.     |

The implementation agent runs the review loop in unattended mode, also in an
Interactive Issue run. So implementation uses the fallback, as the maintainer
decided for unattended runs.

### Where the rule goes

| File                                                                | Change                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills/patchmill-planning/SKILL.md`                                | Add a `### Reviewer model` subsection under "Planning review" with the full rule. "Running a review" refers to it instead of "Select the most capable available review model...". The record entry names the model source: configured, chosen, or fallback. |
| `skills/patchmill-implementation/SKILL.md`                          | Add a `## Reviewer model` section with the full rule. The review loop's reviewer rule "Choose the model and pass the model and thinking level explicitly" becomes a reference to that section.                                                              |
| `skills/patchmill-implementation/SKILL.md` ("Execute and validate") | Add one sentence: when you follow `subagent-driven-development`, the Reviewer model section replaces its Model Selection for each reviewer and re-reviewer dispatch. Implementer model choice is unchanged.                                                 |
| `skills/patchmill-frontend-review/SKILL.md`                         | "Pass explicitly resolved model and thinking values" becomes "Choose the model as the implementation skill's Reviewer model section says".                                                                                                                  |
| `skills/pr-review-loop/references/agent-notes.md` ("Pi")            | Replace "Pass the model explicitly" with the generic form of the rule: the lookup, omit `model` for a configured reviewer, and exact IDs from the registry list otherwise.                                                                                  |
| `skills/pr-review-loop/SKILL.md`                                    | Section 2, item 3: name the agent-notes lookup as the way to read the reviewer setting. Section 12 table: add a row for a configured reviewer model that is unavailable, with the orchestrator-model fallback.                                              |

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

After the `skills/` edits, run `npm ci`, then `npm run skills:sync`, and commit
the changes in `.patchmill/skills`.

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
- A manual check in a Pi session with the repository's agent directory:
  `subagent({ action: "models", agent: "reviewer" })` shows `Source:` ending
  with `override` and the configured model. The next Planning review of a
  Patchmill run then records `openai-codex/gpt-6.2-sol` with `xhigh` as the
  reviewer model. This planning session dispatches its own Planning review by
  the new rule and records the result.

## Visual explanation

The flow below shows how a skill chooses the reviewer model.

```mermaid
flowchart TD
    A["Before the first reviewer dispatch"] --> B["subagent action models, agent reviewer"]
    B --> P{"Project instructions name reviewer models?"}
    P -- yes --> Q["Copy each exact provider/id from action models"]
    P -- no --> C{"Source"}
    C -- "override or agent config" --> D{"Marked unavailable?"}
    D -- no --> E["Dispatch without model; record effective model and thinking"]
    D -- yes --> F{"Can a maintainer answer?"}
    F -- yes --> G["Ask and wait"]
    F -- no --> H["Use Current session model with configured thinking; record fallback"]
    C -- "defaultModel or inherits" --> I["subagent action models"]
    I --> J["Copy the most capable exact provider/id, add :thinking"]
```

The dispatch argument changes like this:

```diff
-subagent({ agent: "reviewer", model: "anthropic/claude-opus-5-5:high", task })
+subagent({ action: "models", agent: "reviewer" })
+  Source: user override → subagent({ agent: "reviewer", task })
```
