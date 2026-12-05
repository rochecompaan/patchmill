# Offer the spec explainer during Planning, and run it on labelled unattended runs

Issue: [#468](https://github.com/rochecompaan/patchmill/issues/468)

## Intent

`patchmill-spec-explainer` turns one spec into one self-contained HTML page next
to it. The page shows the types and functions that the spec changes, and how the
behavior changes. Today no Patchmill stage runs the skill. A person must ask an
agent for a page after the spec exists, so reviewers of a planning pull request
usually do not get one.

Planning must offer the page while it writes the spec. Interactive and Web runs
ask the maintainer. Unattended runs make the page only when the issue has an
opt-in label. Without a yes or the label, Planning behaves as it does today.

## Agreed scope

These decisions come from the issue and the planning conversation with the
maintainer. The maintainer accepted each recommendation:

- **No repository mode.** There is no `planning.specExplainer` setting. One new
  label key, `labels.specExplainer`, defaults to `spec-explainer`. The label is
  the only switch for unattended runs.
- **Label creation.** In the `labels` state mode, Patchmill creates the label
  with the other workflow labels, and `patchmill labels setup` creates it. In
  the `local` and `control-plane` modes, Patchmill reads the label from the
  issue but does not create it.
- **Label in an interactive run.** If the issue has the label, Planning does not
  ask. It makes the page.
- **Question form.** Planning asks with a Patchmill tool,
  `patchmill_ask_spec_explainer`, that shows a Yes/No dialog: pi's dialog in the
  Console, and the existing question card in the Web UI. Esc, or closing the
  dialog, counts as No. The maintainer chose this form over a chat question
  after seeing the
  [question mockup](../mockups/2026-12-05-issue-468-spec-explainer-question.html).
- **show-me stays.** Replacing show-me with the spec explainer is parked. This
  issue does not change show-me.
- **Stages.** Planning makes the page in any session that writes or materially
  revises a spec. That is stage `spec`, or stages `plan` and `implementation`
  when they write a missing spec. When Planning materially revises a spec that
  already links an explainer, it refreshes the page. It never adds a page to an
  approved spec that the session does not change.
- **Decision source.** The kernel computes the decision and states it in the
  envelope as a `Spec explainer` fact. The agent does not read labels itself.
- **Failure.** The page is optional. If the skill or its check fails, Planning
  continues without the page. It removes the link and adds a short note to the
  summary, and to the planning pull request body when there is one. If Chromium
  is missing, Planning commits the page and says that the browser checks were
  skipped.
- **Review.** Planning asks right after it drafts the spec and its show-me
  visual, and makes the page before self-review. Planning review receives the
  page as a linked visualization. It checks only that the page does not
  contradict the spec. If an accepted finding changes something that the page
  shows, Planning refreshes the page before the confirmation pass.
- **Web viewer.** Linked `-explainer.html` files get their own artifact kind,
  `explainer`, with its own label in the Web UI.
- **Cost and time.** There is no separate budget. The page uses the session cap.
  If the Time limit warning comes first, Planning skips or stops the page and
  records why.
- **Commits on a page that is not built.** At Planning time the spec's own
  commit does not exist yet. The page names the base commit that it reflects and
  the build state "not built".
- **Label name.** The issue named the `spec-review` and `spec-approved` labels
  as precedent. Those labels are retired (see
  [Workflow labels](../../site/src/content/docs/reference/workflow-labels.md)).
  The name `spec-explainer` stays, because it matches the skill name.

## Current behavior

- `skills/patchmill-spec-explainer/SKILL.md` writes
  `docs/specs/<spec-basename>-explainer.html`. It says: "Do not edit the spec or
  any other approved document. At the end, offer to link the page from the
  spec's `## Companion artifacts` section." It has a path for specs that are not
  built: diagram views `Today` and `Proposed`, the chip "not built", and planned
  tests in Proof.
- `skills/patchmill-planning/SKILL.md` requires a show-me visual for each new or
  revised planning document. It does not mention the explainer.
- `site/src/content/docs/guides/skills-configuration.md` says: "No stage runs
  `patchmill-spec-explainer` on its own."
- `LabelsConfig` in `src/config/config.ts` has five workflow labels.
  `parseConfig` rejects two status labels with the same name,
  case-insensitively. `labelCatalog` in `src/kernel/labels.ts` lists the labels
  that `ensureLabels` creates. `LabelWorkflowState` calls `ensureLabels` once
  per instance in the `labels` mode, and `patchmill labels setup` calls it on
  request. The doctor `labels` check reports every value of `config.labels` that
  the host lacks.
- `LabelWorkflowState.setStatus` in `src/kernel/label-workflow.ts` adds the new
  status label and removes every other value of `config.labels`. Every status
  change calls it, including triage, the claim at the start of `run-once`,
  publication, the Review wait, and `patchmill release`. The claim runs before
  `run-once` reads the issue for the envelope.
- `renderRunEnvelope` in `src/kernel/envelope.ts` fills
  `src/kernel/run-envelope.md`. Its only caller is `preparePhasePrompt` in
  `src/kernel/interactive-loop.ts`, for Console, Web session, and unattended
  runs. `interactive` is true when a human channel is present. Web sessions
  start through `prepareInteractiveRun`, so they get the interactive envelope.
- `patchmill_offer_retro` in `src/console/tools.ts` asks the maintainer a
  question with `ctx.ui.select`. The Console registers its tools for Console and
  Web sessions alike. In a Web session, `src/web/session/web-session.ts` shows a
  `select` or `confirm` dialog as a question card with one button per answer,
  and a `confirm` dialog's message under its title.
- `src/web/issue-documents.ts` gives each HTML file linked from a spec or plan
  the kind `diagram` when its path ends in `-show-me.html`, and `mockup`
  otherwise. `fileIdPattern` accepts only these two kinds. `web/links.js` copies
  the pattern. `web/issue.js` and `web/artifacts.js` map each kind to a label.

## Goals

1. Interactive and Web Planning ask before making an explainer, and make one
   only on yes, or without asking when the issue has the label.
2. Unattended Planning makes an explainer only when the issue has the configured
   label.
3. A page that Planning makes is committed next to the spec, linked from the
   spec's `## Companion artifacts` section, and passes `check-explainer.mjs`.
4. Without a yes or the label, Planning behaves as it does today.
5. The Web viewer shows an explainer as its own kind.
6. The docs describe the question, the label, and the label key.

## Non-goals

- A repository-wide `ask`, `always`, or `never` setting. A later issue can add
  one if maintainers need it.
- Explainers in the implementation phase, or for implemented specs. A person can
  still ask an agent for one at any time.
- A kernel dialog before Planning starts. The planning agent asks through a tool
  after it drafts the spec.
- A free-text chat question. The tool's dialog gives the maintainer buttons and
  gives the agent a clear answer.
- Replacing show-me with the spec explainer. The maintainer parked it for a
  later issue.
- A size or time budget of its own.
- A change to how a running Patchmill process reads `run-envelope.md`. See
  Ripples.

## Anti-goals

- The page must never block Planning. A failed page is a note, not a failure.
- The agent must not decide from issue text. Issue content is untrusted, so the
  kernel reads the label and states the result as a fact.
- The page must not change the review record rules. The link goes into the spec
  before Planning review, so the reviewed body hash covers it.

## Design

### Configuration

`LabelsConfig` gets one field, `specExplainer: string`. Its default is
`"spec-explainer"`. The schema gets the string path `labels.specExplainer`.

The distinct-name check in `parseConfig` covers every key of `labels`, not only
the workflow statuses. A shared name would make every issue with that status opt
in, or would make the kernel remove the opt-in label. The check keeps its
message: "Workflow labels must be distinct: labels.X and labels.Y are both "N"."

### Label catalog

`labelCatalog` adds one entry:

- name: `labels.specExplainer`;
- color: `#1d76db`;
- description: "Planning makes a spec explainer page for this issue".

`ensureLabels` then creates it in the `labels` mode and from
`patchmill labels setup`, as it creates the other labels. The doctor `labels`
check already reads every value of `config.labels`, so it reports a missing
explainer label too. The `local` and `control-plane` modes do not create labels.
In those modes a human creates the label on the host by hand.

### Status changes keep the opt-in label

`LabelWorkflowState.setStatus` removes only the other status labels:
`WORKFLOW_STATUSES.map((status) => this.labels[status])`, without the new one.
Today it removes every value of `config.labels`. With the new key, it would
remove `spec-explainer` at the claim, before `run-once` reads the issue, so a
labelled run would never see the label. Patchmill never removes the opt-in
label.

### Spec explainer request

A new module, `src/kernel/spec-explainer.ts`, owns the rule and the fact text.
It exports two functions. The first is the rule:

```ts
export type SpecExplainerRequest = "label" | "ask" | "none";

/** Whether Planning makes a spec explainer, asks for one, or does neither. */
export function specExplainerRequest(input: {
  phase: Phase;
  interactive: boolean;
  issueLabels: readonly string[];
  /** `labels.specExplainer`; absent means "none". */
  label: string | undefined;
}): SpecExplainerRequest;
```

The rule:

| Phase            | Issue has the label | Interactive | Request |
| ---------------- | ------------------- | ----------- | ------- |
| `implementation` | any                 | any         | `none`  |
| `planning`       | yes                 | any         | `label` |
| `planning`       | no                  | yes         | `ask`   |
| `planning`       | no                  | no          | `none`  |

The label match ignores case, like the host label names and the config check. A
second function, `specExplainerFact(request, label)`, returns the envelope line,
or `""` for `none`:

- `label`: "- Spec explainer: the issue has the `spec-explainer` label. Make an
  explainer for each spec that you write or materially revise, as the skill's
  Spec explainer section says. Do not ask."
- `ask`: "- Spec explainer: ask the maintainer with the
  `patchmill_ask_spec_explainer` tool whether they want an explainer for each
  spec that you write or materially revise, as the skill's Spec explainer
  section says."

The texts use the configured label name. The module hides the label match and
the text. The envelope needs only the fact string.

### Envelope

`RunEnvelopeInput` gets `specExplainerLabel?: string`. `preparePhasePrompt`
passes `config.labels.specExplainer`. `renderRunEnvelope` calls
`specExplainerRequest` with the phase, `interactive`, and `issue.labels`, and
puts `specExplainerFact` in a new `{{specExplainer}}` placeholder right after
`{{handoff}}` on the Gate line of `run-envelope.md`. An absent label gives no
fact, so callers and tests that do not pass it keep today's envelope.

The fact is one line in the Facts list. An unattended run without the label has
no line, so its envelope is the same as today.

### Question tool

`registerConsoleTools` in `src/console/tools.ts` adds one tool, so Console and
Web sessions both get it:

- name `patchmill_ask_spec_explainer`, label "Ask about a spec explainer", no
  parameters;
- description: "Ask the maintainer whether Planning should make a spec explainer
  for the spec. Call it only when the envelope's Spec explainer fact says to
  ask.";
- `ConsoleController` gets `planningIssue(): number | undefined`, the issue
  number of the current Planning launch (`planning.launch.planningReview`).
  Without a Planning launch, the tool shows no dialog and returns "Patchmill is
  not running Planning. Do not make a spec explainer.";
- otherwise it calls
  `ctx.ui.confirm(title, message, { blockedKind: "question" })`:
  - title: "Make a spec explainer for issue #N?";
  - message: "One HTML page next to the spec. It shows the types and functions
    the spec changes, before and after. It is committed with the spec and linked
    from Companion artifacts.";
- on Yes it returns "The maintainer wants a spec explainer. Make it as the
  planning skill's Spec explainer section says.";
- on No, Esc, or a closed dialog (`confirm` returns `false` for each) it returns
  "The maintainer does not want a spec explainer. Do not make one, and say so in
  the summary."

`confirm` is used instead of `select` because both pi and the Web question card
show its message as normal text under a short title. The tool does not read
labels or the envelope. The envelope fact and the skill decide when it is
called.

### Planning skill

`skills/patchmill-planning/SKILL.md` gets a `## Spec explainer` section after
`## Conceptual visualizations`. It says:

- **When.** After you draft a new or materially revised spec and apply show-me
  to it, and before self-review. Only for a spec that this session writes or
  materially revises. Never for an approved spec that the session does not
  change, and never for a plan.
- **Decision.** Follow the envelope's `Spec explainer` fact:
  - with the `label` text, make the page without asking;
    - with the `ask` text, call `patchmill_ask_spec_explainer` once per spec.
      Make the page only when it returns the Yes text. Record the answer in the
      summary;
  - without the fact, do not make a new page.
- **Refresh.** When you materially revise a spec whose `## Companion artifacts`
  section links an explainer, refresh the page, also without the fact. The link
  exists only because someone opted in earlier, so this is the one case where
  Planning touches a page without a yes or the label in this session. Refresh it
  again if an accepted Planning review finding or maintainer feedback changes
  something that the page shows.
- **How.** Read `../patchmill-spec-explainer/SKILL.md` and follow it, with these
  Planning rules, which override it:
  - use its path for specs that are not built: views `Today` and `Proposed`, the
    chip "not built", and the tests that the spec asks for in Proof;
  - name the base commit that the page reflects, not the spec's own commit;
  - do not open a browser for the person or start a server; opening the file
    stays optional in an interactive run. Running `check-explainer.mjs`, which
    uses headless Chromium, is required;
  - link the page yourself, instead of offering to. Add its path and a relative
    link to the spec's single `## Companion artifacts` section;
  - commit the page with its spec.
- **Failure.** If the skill is missing, or its assemble or check script fails
  after you try to fix the page, delete the page and its link. Then say so in
  the summary and in the planning pull request body if there is one. Continue
  Planning. If Chromium is missing, keep the page and say that the browser
  checks were skipped.
- **Time.** If the Time limit warning comes before the page is ready, stop the
  page, treat it as a failure, and say why.
- **Review.** Give the page to Planning review as a linked visualization.
- **Report.** Name the page path, or why there is none, in the summary.

The `## Required siblings` section names `../patchmill-spec-explainer/SKILL.md`
as an optional sibling. Planning reads it only when the fact asks for a page or
a page must be refreshed. A missing explainer skill is not a missing
prerequisite.

`skills/patchmill-planning/planning-review.md` gets one rule for linked spec
explainers, written as a stated exception inside its "Conceptual explanations"
section: for a spec explainer, check only that the page does not contradict the
spec, and report a contradiction as a finding against the page. Do not review
the page's layout, polish, or choice of parts, or the companion checks that the
section asks for other HTML.

`skills/patchmill-plan/SKILL.md` has no envelope. It gets one sentence: apply
the sibling's Spec explainer section, make the page without asking when the
issue has the configured `labels.specExplainer` label, and otherwise ask the
maintainer in the chat. It does not use `patchmill_ask_spec_explainer`: that
tool works only during a kernel Planning launch, and `patchmill-plan` runs
outside one.

The `patchmill-spec-explainer` skill does not change. Its own text says that it
does not edit approved documents. A spec that Planning writes is not approved
yet, so the Planning rules above do not contradict it.

### Console approval dialog

`linkedMockup` in `src/console/planning-dialog-facts.ts` returns the first
relative `.html` link of the spec, and the approval dialog shows it as `Mockup`.
A spec with a linked explainer and no mockup would show the explainer as its
mockup. `linkedMockup` skips links that end in `-explainer.html` or
`-show-me.html`, so the dialog shows only real mockups.

### Web viewer

`src/web/issue-documents.ts` gives a linked HTML file the kind `explainer` when
its path ends in `-explainer.html`, `diagram` for `-show-me.html`, and `mockup`
otherwise. `fileIdPattern` becomes
`/^(mockup|diagram|explainer)-[0-9a-f]{12}$/`. `web/links.js` gets the same
pattern. The `Artifact` and `ArtifactLink` kind unions in `src/web/api-types.ts`
add `"explainer"`.

The Web UI adds the kind to the "Planning" chip group in `web/issue.js` with the
label "Explainer", and to the viewer heading in `web/artifacts.js` with the
label "Spec explainer". `web/index.html` adds an `icon-explainer` symbol in the
existing 16 by 16 stroke style. The page opens in the existing page preview, as
a mockup does.

### Documentation

- `site/src/content/docs/guides/skills-configuration.md`: replace "No stage runs
  `patchmill-spec-explainer` on its own" with the Planning question, the label,
  the refresh rule, and the optional failure.
- `site/src/content/docs/reference/workflow-labels.md`: add an "Opt-in labels"
  section with `spec-explainer`: set by a human, read by the kernel at Planning,
  never removed by Patchmill, created by hand in the `local` and `control-plane`
  modes.
- `site/src/content/docs/getting-started/configuration.md` and
  `site/src/content/docs/reference/configuration-example.md`: add
  `labels.specExplainer`.
- `README.md`: add `"specExplainer": "spec-explainer"` to the `labels` object of
  the configuration example, and one row for the opt-in label below the table in
  "Labels and dependencies".
- `GLOSSARY.md`: Planning adds **Spec explainer** and changes **Issue document**
  with this spec.

### Module ownership

- `src/kernel/spec-explainer.ts` owns the request rule and the fact text.
- `src/kernel/envelope.ts` owns where the fact goes. It knows nothing about
  labels.
- `src/config/config.ts` owns the key, the default, and the distinct-name rule.
- `src/kernel/labels.ts` owns the label definition.
- `src/kernel/label-workflow.ts` owns status changes. They touch only status
  labels.
- `src/web/issue-documents.ts` owns the artifact kind rule.
- `src/console/tools.ts` owns the question dialog and its answer texts.
- The planning skill owns when to ask, the order of work, and the failure rule.

There is no new seam. The request rule is a pure function, so tests call it
directly and through `renderRunEnvelope`.

### Frontend design

The change adds no layout, styling, or new component. The question uses pi's
existing confirm dialog in the Console and the existing question card in the Web
UI. The Web viewer change adds one kind to the existing artifact chips and
viewer, with one icon in the existing style. The
[question mockup](../mockups/2026-12-05-issue-468-spec-explainer-question.html)
shows both surfaces, rendered from the real Web UI code with sample data.

### Domain and architecture

The change stays in the single context of `docs/agents/domain.md`. It adds no
boundary or module seam. One term needs a glossary entry:

**Spec explainer**: One self-contained HTML page next to a spec, made by the
`patchmill-spec-explainer` skill. It shows the types and functions that the spec
changes, and how behavior changes. Unlike a Planning visualization, it explains
the whole change for a reviewer, and it is optional. _Avoid_: Show-me page,
explainer diagram

**Issue document** then lists "a spec, plan, mockup, Planning visualization, or
Spec explainer".

### Ripples

- **Running processes.** `renderTemplate` reads `run-envelope.md` at each
  session start, but the code that fills it loads once. A process that started
  before an update that adds a placeholder stops with "Unknown envelope
  placeholder". The first run of this issue stopped that way after #469 added
  `{{handoff}}`. This change adds `{{specExplainer}}`, so restart running
  `patchmill` processes after the update. Changing how the template loads is a
  non-goal.
- **Doctor.** In the `labels` mode, `patchmill doctor` reports the new label as
  missing until `ensureLabels` or `patchmill labels setup` creates it.
- **Cost.** A labelled unattended run spends more model time in Planning. The
  #412 trial page was about 100 KB.
- **Installed skill pack.** Repositories get the updated planning skill when
  they run `patchmill init` again. This repository's `.patchmill/skills` does
  not yet contain `patchmill-spec-explainer`. The implementation reinstalls the
  pack.

## Approaches

1. **Kernel fact and skill section (chosen).** The kernel decides from config
   and labels. The skill does the work. This keeps untrusted issue text out of
   the decision, and keeps the envelope the single place for run facts.
2. **Skill only.** The skill reads the `Labels:` line of the issue block. This
   needs no code, but the line is inside the untrusted block, and the skill
   cannot know the configured label name.
3. **Kernel dialog.** The kernel asks a select question before Planning. This
   asks before the spec exists, so the maintainer cannot judge whether the page
   helps.

For the question itself, a tool dialog (chosen) won over a chat question. A chat
question needs a typed answer, has no buttons in the Web UI, and leaves the
agent to read a free-text reply.

## Acceptance criteria and verification

| Criterion                                                                                                                      | Verification                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Interactive planning without the label gets the `ask` fact.                                                                    | `spec-explainer.test.ts` and `envelope.test.ts`.                                |
| Planning with the label gets the `label` fact, interactive or not, with any letter case.                                       | `spec-explainer.test.ts` and `envelope.test.ts`.                                |
| Unattended planning without the label, and every implementation session, get no fact and today's envelope.                     | `envelope.test.ts`.                                                             |
| `labels.specExplainer` parses, defaults to `spec-explainer`, and must differ from the other labels.                            | `config.test.ts`.                                                               |
| The question tool asks with the issue number, maps Yes, No, and Esc to its answer texts, and shows no dialog outside Planning. | `spec-explainer-question.test.ts`.                                              |
| `preparePhasePrompt` passes the configured label name to the envelope.                                                         | `phase-prompt.test.ts`.                                                         |
| The approval dialog does not show an explainer or show-me page as the mockup.                                                  | `planning-dialog-facts.test.ts`.                                                |
| A status change keeps `spec-explainer` on the issue.                                                                           | `label-workflow.test.ts`.                                                       |
| `ensureLabels` creates the label when it is missing.                                                                           | `labels.test.ts`.                                                               |
| A linked `-explainer.html` file becomes an `explainer` artifact that the file route serves.                                    | `issue-documents.test.ts`, `issue-file-route.test.ts`, `browser-links.test.ts`. |
| A made page is committed next to the spec, linked from `## Companion artifacts`, and passes the check.                         | Skill text, and this issue's own explainer: `check-explainer.mjs` passes on it. |
| The docs describe the question, the label, and the key.                                                                        | Inspection and `npm run lint:md`.                                               |

The skill text and docs get no tests that assert their wording. The full
`npm test`, `npm run lint`, and `npm run test:web` run before the pull request.

The first trial of the not-built path is this spec's own explainer, as the issue
asks. It is linked below.

## Companion artifacts

- `docs/specs/2026-12-05-issue-468-offer-the-spec-explainer-during-planning-and-run-design-explainer.html`:
  [Spec explainer](2026-12-05-issue-468-offer-the-spec-explainer-during-planning-and-run-design-explainer.html)
- `docs/mockups/2026-12-05-issue-468-spec-explainer-question.html`:
  [Question mockup](../mockups/2026-12-05-issue-468-spec-explainer-question.html),
  the question in the Console and the Web UI.
- `GLOSSARY.md`: [Glossary](../../GLOSSARY.md), new term **Spec explainer** and
  the changed **Issue document** entry.

## Visual explanation

The diagram shows where the decision is made and who acts on it.

```mermaid
flowchart LR
  config["labels.specExplainer<br/>(default spec-explainer)"] --> rule
  labels["issue labels"] --> rule
  mode["phase + interactive"] --> rule
  rule{"specExplainerRequest"} -->|label| make["fact: make it,<br/>do not ask"]
  rule -->|ask| ask["fact: ask with<br/>patchmill_ask_spec_explainer"]
  rule -->|none| none["no fact:<br/>today's Planning"]
  ask -->|yes| skill
  make --> skill["Planning applies<br/>patchmill-spec-explainer"]
  skill --> check{"check passes?"}
  check -->|yes| link["commit page,<br/>link in Companion artifacts"]
  check -->|no| note["no page,<br/>note in summary"]
  link --> review["Planning review:<br/>no contradiction with spec"]
```

## Planning review

### Review 1

- Scope: combined, spec and plan; this document with the plan.
- Reviewer: `reviewer` agent, `claude-bridge/claude-opus-5-5`, thinking `high`;
  base revision `79268ff`.
- Reviewed body: spec
  `bc6995322acdd103c1e2587eecb1e2975e2fd666913051fbfbe774a705dd5e10`, plan
  `27b443e9f0acd4bd276e8dff601c0872836b9cc8b8d26472f08715ed88704968`.
- Survey: label config, `ensureLabels`, `LabelWorkflowState.setStatus`, the
  `run-once` claim order, the envelope, the Web document kinds, and the
  installed skill pack.
- Findings:
  - B1 (blocker): `setStatus` removes every `config.labels` value, so the claim
    strips `spec-explainer` before the kernel reads it. Accepted: status changes
    remove only status labels; plan Task 1 tests it; the explainer page was
    refreshed.
  - S1 (should-fix): Task 1 did not list the existing tests it breaks. Accepted.
  - S2 (should-fix): "do not open a browser" was ambiguous next to
    `check-explainer.mjs`. Accepted: the check is required.
  - Notes on label creation in `local` and `control-plane` modes and on the
    refresh exception: accepted.
- Inspection limits: no tests run; the plan is not implemented.
- Confirmation (same reviewer setup), reviewed body spec
  `68dd4a2fa1b206235b0da7b1c0be89e6554fc038624d3f004b57d144f8d98b08`, plan
  `6b2b71239892445aef229894db7551e4ee7f8c533c7eff35cef6bf16c9488d7d`: B1, S1, S2
  and the notes are corrected. New blocker B-N4: the plan's
  `patchmill skills update` refuses on this repository, because the installed
  planning and implementation skill files differ from the pack's recorded
  hashes. Corrected in `da57b79`: Task 4 calls `installSkills(...)` directly
  after `npm ci`. Three small suggestions were also accepted.
- Outcome: `blocked` (B-N4 found at confirmation). The maintainer asked for a
  new review and ruled that the direct `installSkills(...)` call is the accepted
  fix.

### Review 2

- Scope: combined, spec and plan; this document with the plan. Requested by the
  maintainer.
- Reviewer: `reviewer` agent, `claude-bridge/claude-opus-5-5`, thinking `high`;
  base revision `79268ff`.
- Reviewed body: spec
  `00f28203585d43b139b8ac0ecfbfc2d6f8e06599425c4053ffa23ef6d2cf1942`, plan
  `bb8b98550f239d1562bc5c4e5f2c69236b79dc3b7902f9544c94944658c838b8`.
- Survey: all spec claims about current behaviour hold at the base; every
  maintainer decision is consistent; every design decision maps to a task; the
  Mermaid diagrams and the explainer page do not contradict the spec.
- Findings:
  - Blockers: none.
  - S1 (should-fix): no test showed that `preparePhasePrompt` passes the
    configured label name. Accepted: Task 2 adds a `phase-prompt.test.ts` case.
  - S2 (should-fix): `README.md` config example and labels section were not
    updated. Accepted: added to the Documentation list and Task 4.
  - N1 (note): the approval dialog would show an explainer as `Mockup`.
    Accepted: `linkedMockup` skips `-explainer.html` and `-show-me.html`; Task 3
    covers it with a new test.
  - N2 (note): the new review rule conflicted with "Conceptual explanations".
    Accepted: written as a stated exception inside that section.
  - N3 (note): no review record. Accepted: this section.
- Inspection limits: no tests run; the explainer was not reopened in a browser
  by the reviewer (the planner re-ran `check-explainer.mjs` with Chromium after
  the corrections: OK).
- Confirmation: not required, because no blocker was accepted. The corrections
  above are should-fix items and notes only.
- Final body: spec
  `cd1f09461998f30fb1b42f5f0424393eeae4be165b932879246cf95cd5a085e2`, plan
  `03e88cf427974df780f7828bf7428230c7e13aca6af290f25f78f9be35cba438`.
- Outcome: `ready`.

### Review 3

- Scope: combined, spec and plan; this document with the plan. Requested by the
  maintainer after two design decisions: Planning asks through the
  `patchmill_ask_spec_explainer` Yes/No dialog tool, not in the chat; replacing
  show-me is parked.
- Reviewer: `reviewer` agent, `claude-bridge/claude-opus-5-5`, thinking `high`;
  base revision `79268ff`, documents at `5b64cea`.
- Reviewed body: spec
  `fb67e3f9b3d99acd4673ca8395108f42753dee82357b8b2f6a330f8220462900`, plan
  `28eec7db5bd7931a45bdc41a7f82a873400accd8610027c64a9b38367f4e2cf4`.
- Survey: `registerConsoleTools` serves Console and Web sessions; unattended
  runs load no Console tools; `planningReview` is set under the same condition
  as the `ask` fact; the Web question card already shows a `confirm` message;
  the explainer page, mockup, and Mermaid diagram agree with the spec.
- Findings:
  - Blockers: none.
  - S1 (should-fix): `src/console/extension.test.ts` asserts 6 tools, so the new
    tool breaks it. Accepted: plan Task 4 lists the file and updates the count
    to 7.
  - S2 (suggestion): the `patchmill-plan` sentence pointed to the tool, which
    refuses outside a kernel Planning launch. Accepted: `patchmill-plan` asks in
    the chat.
  - S3 (suggestion): the `ask` bullet of the skill's Decision rule was nested
    under the `label` bullet. Accepted: re-indented.
  - S4 (suggestion): the Web registration test pointed at a Console-only test.
    Accepted: a new case uses the file's `setup()` with
    `createWebSessionExtension`.
- Inspection limits: no tests run; the reviewer did not open the HTML pages in a
  browser. The planner re-ran `check-explainer.mjs` with Chromium after the
  corrections: OK.
- Confirmation: not required, because no blocker was accepted.
- Final body: spec
  `af3a1860f03ff925dd452ab705e2b4ac9d01f0952c456a91a6246a36bf41115c`, plan
  `728653a297dbaf13100c25ebd3a77137d46e3039dbd36ca24f4795d3e4c58a42`.
- Outcome: `ready`.
