---
title: Skills configuration
description: Configure the three skill entry points and their supporting pack.
---

A skill is a reusable set of agent instructions. `patchmill init` installs
Patchmill skills and pinned upstream skill files into `.patchmill/skills`. The
installer copies resource files and records their sources, versions, and hashes
in `patchmill-skill-pack.json`. Repeated init leaves identical files unchanged.
It leaves valid configuration unchanged and does not migrate earlier versions.

## Entry points

See [Skills workflow](/reference/skills-workflow/) for diagrams of the skills
that each phase uses.

Four skill keys exist in `patchmill.config.json`, and a deprecated fifth,
`selection`:

```json
{
  "skills": {
    "triage": ".patchmill/skills/patchmill-issue-triage",
    "planning": ".patchmill/skills/patchmill-planning",
    "implementation": ".patchmill/skills/patchmill-implementation",
    "retro": ".patchmill/skills/patchmill-retro",
    "selection": null
  }
}
```

Each path names a directory with `SKILL.md`. To set the order in which Patchmill
starts issues, use the
[Selection hook](/getting-started/configuration/#selection-hook), which is a
script and not a skill. `selection` defaults to `null` and is deprecated. It
names a Selection skill, which ranks the issues in an agent session. Custom
entry points must preserve the result protocol and the kernel's ownership
boundaries. Put environment setup, review, and evidence instructions in skills
or `AGENTS.md`. They are not extra configuration hooks. The retro skill is the
one skill that may write to the host: it may create `retro` issues, comment on
them, and create the `retro` label.

## Installed pack

The fifteen bundled Patchmill skills are `patchmill-issue-triage`,
`patchmill-issue-selection`, `patchmill-planning`, `patchmill-implementation`,
`pr-review-loop`, `patchmill-retro`, `patchmill-visual-evidence`,
`patchmill-system-design-page`, `patchmill-frontend-review`, `frontend-design`,
`show-me`, `module-size`, `patchmill-plan`, `patchmill-label`, and
`patchmill-cleanup`. Patchmill adapts `patchmill-retro` from the Matt Pocock
`retro` skill, and vendors `frontend-design` from Anthropic and the frontend
review rules from Vercel at pinned commits. See `THIRD_PARTY_NOTICES.md` for
their sources and licenses.

`patchmill-system-design-page` builds the system design page of an issue from
data that the agent writes. See [System design page](#system-design-page).

The thirteen selected Superpowers skills are `brainstorming`, `writing-plans`,
`executing-plans`, `subagent-driven-development`, `test-driven-development`,
`systematic-debugging`, `verification-before-completion`,
`requesting-code-review`, `receiving-code-review`,
`dispatching-parallel-agents`, `using-superpowers`, `using-git-worktrees`, and
`finishing-a-development-branch`. SimpleEnglish supplies `simple-english`. Keep
supporting resource files and required sibling skills with these entries.

Matt Pocock supplies `domain-modeling` and `codebase-design` through the pinned
`mattpocock-skills` production dependency. Both come from version `1.3.2` at
commit `5863806dd4e15c63174bee4e7515a4256792ecfa`. The installer copies their
complete selected directories, including domain formats, `DEEPENING.md`,
`DESIGN-IT-TWICE.md`, and a root MIT license copy for each skill. The manifest
records `sources.mattPocock` and hashes every resource. The two upstream skills
remain unmodified. No planning session downloads them.

HumanLayer supplies `show-me` at commit
`4d69d20f6e9b57b4fcf0d501ccfb1be961f0f329`. Patchmill vendors the complete
`plugins/show-me/skills/show-me/` tree and root MIT license. The installer
copies `SKILL.md`, `agents/openai.yaml`, and `LICENSE` to the installed sibling
and records their hashes. The upstream files remain verbatim. Planning does not
use the skill. It is there for people who ask an agent for a visual explanation.
No runtime download or additional dependency is necessary.

## Planning and implementation

The planning skill reads sibling `brainstorming`, `writing-plans`, and
`simple-english` instructions. It writes the spec and plan at the envelope's
exact paths. Required Spec and Plan gates use separate planning branches and
ready planning pull requests in unattended runs. The agent stops at each gate
until its planning PR merges. Ungated documents accompany implementation.
Interactive Issue runs use the envelope's submit dialog for approval and the
available PR choice. Approval without a PR keeps documents on the pushed
implementation branch. Reviewer readiness does not satisfy a human gate.

Architectural specification work follows `domain-modeling` while the planner
clarifies terminology, inspects code, identifies context relationships, and
reads relevant ADRs. Module or interface design also follows `codebase-design`
and `DEEPENING.md`. The specification explains module ownership, caller
obligations, hidden implementation, seams, adapters, dependency entry, locality,
leverage, and observable tests. Non-architectural work records a short reason
and does not invent domain artifacts.

Terminology uses `GLOSSARY.md`, with `GLOSSARY-MAP.md` for multiple contexts.
Legacy `CONTEXT` documents remain inputs until an authorized rename preserves
their knowledge. Relevant domain companions can accompany a specification.
Narrower envelopes instead record the resolution and deferred destination. ADRs
require a real architectural trade-off, not ceremony.

Every new or revised spec and plan gets a fresh, read-only, adversarial Planning
review by the canonical `reviewer`, after planner self-review. One review can
examine the spec, the plan, or both. The maintainer can request one at any time
in an interactive session. Patchmill also checks each review boundary: a Spec
gate, a Plan gate, an interactive submission, or the start of implementation.
The gates that apply to the issue select the boundaries. With no gate, one
combined review examines the spec and plan before implementation. Planning
review replaces the upstream brainstorming builder check.

The local `patchmill-planning/planning-review.md` brief tells the reviewer to
inspect domain documents, ADRs, source, callers, and tests independently. Spec
checks cover requirement coverage, contradictions, claims about current
behavior, risky choices, and places where a builder must guess. Plan checks
verify every path, symbol, command, and code block against the inspected base. A
combined review also checks that the plan agrees with the spec. The architecture
rubric checks depth, interface size, seams, adapters, locality, leverage, and
test surfaces. Blocking findings require concrete codebase evidence and impact.

The planner accepts, rejects with evidence, records as an open assumption, or
escalates each finding. In unattended runs, a question that only a human can
answer becomes a conservative open assumption, and the run continues. One scoped
confirmation follows accepted blockers. Each reviewed document ends with a
`## Planning review` record with a body hash from
`patchmill-planning/scripts/body-hash.mjs` and an outcome: `ready`, `blocked`,
or `escalated`. A plan record also stores the spec hash it was reviewed against.
A material edit makes the record stale and requires a new review. A document
crosses a boundary only with a current, `ready` record. Unattended runs return
`needs-input` for `blocked` or `escalated` outcomes.

Missing required skills, resources, or reviewer capability prevent success.
Unattended planning returns `needs-input`. Interactive planning asks the
maintainer and waits, without installing substitutes or using self-review. The
local interactive helper follows these analysis and review requirements without
gaining publication authority.

The implementation skill prepares the environment, executes the approved plan,
validates the work, commits, pushes, and publishes a draft pull request with
`Refs #N`. It follows sibling `executing-plans` for inline work. An interactive
operator can ask for per-task review through the sibling
`subagent-driven-development` workflow. Their final whole-branch review is
skipped, because the review loop replaces it.

The implementation review is the sibling `pr-review-loop` skill, which runs on
the published pull request. Each round starts a fresh-context `reviewer`
subagent, not `code-reviewer`, with the loop's reviewer prompt and review
criteria. The agent fixes the findings and pushes them, so the next round's
fresh reviewer sees them. A run has at most `review.maxRounds` rounds (default
5). When the last fixes were not reviewed, one fresh reviewer checks only those
fixes. Each round's full report is one collapsed pull request comment. If no
reviewer is available, the run stops with `needs-input` rather than reviewing
its own work.

The reviewers also compare the change with its system design: the system design
page when a maintainer approved it, otherwise the spec, and otherwise the issue.

The loop does not ask for approval of its fixes. It holds only the items that
need a person, such as a serious finding that it wants to skip, a fix that goes
against the system design, or a fix that adds a new mechanism. The Review
evidence in the pull request body starts with a handover: these decisions, what
to try, the differences from the system design, what was left out, and a count
of everything else. The review log below it has every round, finding, and
validation result.

- **Interactive Issue run:** when there are decisions, the worker asks the
  maintainer before it marks the pull request ready. It continues with the
  answers.
- **Unattended Issue run:** the decisions stay at the top of the pull request,
  and the run finishes. If a Critical finding is still open and the loop
  recommends a fix, the run stops with `needs-input` and the pull request stays
  a draft.

The pull request stays in draft, with `Refs #N`, until the last loop run ends
`Clean` or `Cap reached`, its evidence head is the pull request head, and the
checks pass on that head. The agent ignores failures for older heads, makes at
most two repair passes for failures caused by the code, and reports base-branch
and operator failures instead of changing code for them. Each repair pass gets
its own loop run. Outside the Review evidence and the run-cost section, the body
then has only `Closes #N`, a short summary of the change, and the frontend
review decision.

`init` provisions `agents/reviewer.md` in the Pi agent directory. Run-once loads
`pi-subagents` through runtime `-e` arguments, not copied extension files. The
kernel does not observe child agents. Triage passes no explicit extension paths.
Pi can still load resources from its own environment and configuration.

## System design page

A system design page is an optional guide to the system design of one issue. A
developer opens it in a browser, and it helps them to read the spec, the plan,
and the code. Planning makes a page in these cases:

- **With the label:** the issue has the
  [`include-system-design-page` label](/reference/workflow-labels/#opt-in-label).
  This applies to each run mode.
- **Interactive run without the label:** Planning asks once when it writes a new
  spec, and makes a page if you select Yes. You can also ask for a page later in
  the chat.
- **Unattended run without the label:** Planning never makes a page.

Without a page, planning, its review, and implementation work as normal.

The page has five tabs:

- **System design:** a class diagram with each new, changed, and removed method
- **Domain model:** the terms and events that change
- **Business rules:** what happens today, what would happen instead, and the
  gaps you would accept
- **Files:** the files that the issue is expected to change, and why
- **Decisions:** the main choices, with the rejected options

A tab with nothing to show gives the reason. When planning changes the system
design after its approval, a red dot marks each changed tab, and the tab lists
the changes.

The page is one HTML file beside the spec. For a spec
`docs/specs/topic-design.md`, it is `docs/specs/topic-system-design-page.html`.
Older pages keep the name `topic-design-page.html`, and still open. The planning
agent writes the content as data, and a script checks the data and builds the
page, so all pages look the same. In the web app, open it with the **System
design** button on the issue. The button shows only when a page exists. GitHub
shows its source, not the page.

Planning can delete a page on the plan branch while the spec branch still has
it. The web app finds the deletion in the Git history. A shallow clone may not
have that history, and the web app can then show the old page. To correct this,
run `git fetch --unshallow`.

Planning builds the page with the spec, and updates it when the plan adds to the
system design. An existing page stays correct, with or without the label. If a
page cannot be built or updated, Planning deletes it, continues without it, and
gives the reason in the summary. When a page exists, Planning review compares
the page with the spec, the plan, and the code. A wrong or missing entry blocks
the review. The kernel does not check the page.

The page does not replace a UI mockup, which shows the proposed interface.

## Frontend design and review

The planning and implementation skills each decide whether frontend work applies
and record a brief reason. Layout, responsive behavior, styling, interaction,
motion, accessibility, navigation, and user-flow changes apply. Backend and
documentation work skip these steps. Copy-only work applies only when it
materially changes one of these areas. No configuration key is needed.

When frontend design applies, planning reads the `frontend-design` sibling while
it writes the spec. It adds a self-contained HTML mockup under `docs/mockups/`
that opens from disk without network access. The mockup shows the full page at
mobile and desktop widths. The spec links it from a `## Companion artifacts`
section, and the mockup is committed with the spec. Older approved specs need no
mockup. The kernel does not check mockups.

After it publishes the draft pull request, implementation follows
`patchmill-frontend-review` for applicable work, before the review loop. The
review uses pinned local rules and never fetches rules at runtime. A fresh
`reviewer` subagent performs it. Every valid finding is fixed and reviewed again
before the pull request is marked ready. The review loop reviews the repairs.
When a loop run changes frontend files, implementation runs at most two more
frontend passes and one more loop run. The pull request body records the
decision and a short result. The details go to the review loop as requirements.

## Results and evidence

Planning and implementation end with a fenced JSON block containing only
`status` and `summary`. Status is `done`, `needs-input`, or `failed`. Triage
instead returns only `label` and `comment`. Questions go in the summary or
triage comment. Interactive Issue run planning instead uses its submit tool and
dialog as directed by the envelope. The kernel alone changes issue labels and
posts issue comments.

Visual evidence and module size are skill advice. The kernel does not inspect
screenshots or enforce task lists. Use behavioral tests for meaningful changes
and direct inspection for static prose and configuration.

## Update and review

After upgrading Patchmill, run `patchmill skills update` to bring the managed
pack up to the installed version. The command compares each managed file with
the hash in `.patchmill/skills/patchmill-skill-pack.json`. It refuses to run if
any managed file was edited or deleted, and lists those files. Otherwise it
copies the shipped skills, removes files the new pack no longer ships, and
rewrites the manifest. Review the resulting diff and commit shared skills. Do
not hand-edit managed copies to disguise hash mismatches. Keep custom entry
points separate from managed files. See
[Interactive skills](/using-patchmill/interactive-skills/) for human-controlled
planning, labels, and cleanup.
