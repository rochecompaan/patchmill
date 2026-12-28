# Reject unknown subagent tools in the worker template

Issue: [#562](https://github.com/rochecompaan/patchmill/issues/562).

## Intent

The Issue runs of #336 and #549 stopped after the worker did all its work. The
worker agent file listed tools that the installed pi-subagents does not have. A
test must find such a tool name before a Patchmill release contains it.

The issue proposes a check when a run starts. The maintainer reduced the scope
to this test, because the check does not match the cause. See Approaches.

## Current state

- The **worker agent file** is, by default,
  `.patchmill/pi-agent/agents/patchmill-implementation.md`. Patchmill makes it
  from `IMPLEMENTATION_TEMPLATE` in `src/cli/commands/init/agent-dir.ts`.
- Each Console start and each web session writes the file when it is missing or
  different (`provisionAgentDir`). The file contains the Session cap, the skill
  folders, and the tools of the installed Patchmill version.
- pi-subagents 0.91.0 removed `bg_wait` and `subagent_supervisor`. The template
  still listed both. Each run therefore got a file with the two names.
- PR #561 removed the two names from the template. The bug is corrected on
  `main`.
- PR #561 also added `src/pi/subagent-instructions.test.ts`. This test rejects
  unknown subagent tool names in the skills, the envelope, and the Console tool
  text. It does not read the templates in `agent-dir.ts`.
- A contract test makes sure that `SUBAGENT_TOOLS` is equal to the tool list of
  the installed pi-subagents.

## Goals

- A test fails when a template in `agent-dir.ts` names a subagent tool that the
  installed pi-subagents does not have.

## Non-goals

- No check of the worker agent file when a run starts.
- No change to `doctor`, to `init`, or to when Patchmill writes the file.
- No check of tool names that do not match the pattern of the test. The pattern
  finds `bg_wait`, `subagents_enable`, and names of `subagent_` plus lowercase
  letters and underscores. The test ignores the message type
  `subagent_supervisor_request`. Built-in Pi tools, such as `read`, are not in
  scope.

## Design

`src/pi/subagent-instructions.test.ts` has a list of source files, `sources`.
Add `src/cli/commands/init/agent-dir.ts` to this list. The test then reads the
worker template and the reviewer template. No product code changes.

The two tests together give the protection:

1. An upgrade of pi-subagents changes its tool list. The contract test fails
   until `SUBAGENT_TOOLS` is equal to the new list.
2. When `SUBAGENT_TOOLS` loses a name that a template uses, the instructions
   test fails. It names the file and the tool.

## Approaches

1. **Extend the test (selected).** Patchmill pins an exact pi-subagents version.
   A test can therefore find a wrong template at the upgrade, before a release.
2. **Use the `doctor` check when a run starts, as the issue proposes.** This
   check compares the file with the template. In #336 and #549 the two were
   equal, so the check passes. `patchmill doctor --fix` writes the same wrong
   file again.
3. **Compare the file with the loaded tools when a run starts.** This finds the
   cause, but it adds a runtime check for a fault that the test finds earlier.

**Known limit.** A person or a different Patchmill version can change the file
while a run is in progress. The test does not find this. It did not cause the
two failures, and the next Console start writes the file again.

## Visual explanation

What an upgrade that removes a tool does, before and after this change:

```mermaid
flowchart TD
  U[pi-subagents removes a tool] --> C[Contract test fails]
  C --> L[Developer updates SUBAGENT_TOOLS]
  L --> T{Does a template still name the tool?}
  T -- no --> OK[Tests pass]
  T -- "yes, today" --> R[Release has a wrong template] --> W[Worker does its work, then the run stops]
  T -- "yes, with this change" --> F[Instructions test fails and names the tool]
```

## Architecture and domain

Domain modeling and codebase design do not apply. The change adds one entry to a
test. No term, module, or interface changes. Frontend design does not apply,
because no page changes.

## Testing and acceptance criteria

- The instructions test passes with the current templates.
- The instructions test fails when the worker template lists `bg_wait` and
  `subagent_supervisor`. Do this check by hand, then restore the template. The
  failure message names `src/cli/commands/init/agent-dir.ts` and both tools.
- `npm test` and `npm run lint` pass.

## Planning review

- **Scope:** the specification and the implementation plan of issue #562,
  together. This record is in the specification; the other document is the plan.
- **Reviewer:** agent `reviewer`, model `openai-codex/gpt-6.3-astra`, thinking
  `medium`, the configured model. Base revision
  `363a8bf46f1d4dff8063b553edd5fd76e8fb7851`.
- **Reviewed body SHA-256:** specification
  `ce50accae990fc667c1f175c7afe97b50f9b910f25a97cb197e5d979c11a2599`, plan
  `436ff95ece66362fd0af0814f99b483c92ac98dd1ec9c1f0a5a0a7e1efda8c30`.
- **Survey:** the reviewer confirmed the fault in the old template, the limit of
  the `doctor` check, and the gap in the test. No new module or interface is
  necessary.
- **Findings:** no blockers.
  - S1, the path of the worker agent file is a default: accepted. The
    specification says "by default".
  - S2, the test does not find each `subagent_…` name: accepted. The non-goals
    give the exact pattern and the exemption.
- **Confirmation:** not necessary, because there was no blocker.
- **Inspection limits:** read-only. The reviewer did not run the failing case,
  the full test suite, or lint, and did not read the sessions of #336 and #549.
- **Final body SHA-256:** specification
  `ab96f0d926eba7e58b88f7d2e4cfc82b9ad54b4d3d257583ba2ca7568f07ccf9`, plan
  `436ff95ece66362fd0af0814f99b483c92ac98dd1ec9c1f0a5a0a7e1efda8c30`.
- **Outcome:** `ready`.
