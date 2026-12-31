# Make the system design page optional

Issue: [#584](https://github.com/rochecompaan/patchmill/issues/584)

## Intent

Since #566, Planning builds a system design page for every issue. The page helps
a developer to understand a large or unfamiliar change. For a small change, it
costs a lot and adds little. In four measured issues, 10% to 35% of the output
tokens were in turns that named the page.

This change makes the page opt-in. A label asks for it in every run mode.
Interactive Planning asks once when there is no label. Without a request, the
page costs nothing and blocks nothing.

The change must land before release 1.5.0 (#512), so that users do not start to
depend on a page for every issue.

## Agreed decisions

The maintainer made these decisions in the planning conversation:

- **Label name.** The label is `include-system-design-page`, with the key
  `labels.includeSystemDesignPage`. These names replace `design-page` and
  `labels.designPage` from the issue. The shorter name can read as the topic of
  the issue. A verb first matches the approval labels.
- **Form of the question.** A Patchmill tool shows a Yes/No dialog in the
  console and buttons in the web app. In the console, Esc counts as No. In the
  web app, the maintainer selects a button. Esc there only closes the issue
  panel, as for every other question, and the question stays open.
- **One question for each spec.** Only a Planning session that starts without a
  spec asks. A revision, a plan session, and a resumed session do not ask.
- **Late request.** After a No, the maintainer can add the label or ask in the
  chat. If the spec was approved without a page, the next Planning session with
  the label builds one.
- **Existing page.** Planning keeps it correct, with or without the label.
- **Failure.** If a page cannot be built or updated, Planning removes it and
  continues. A wrong page is worse than no page.
- **This issue has no system design page.** The maintainer waived it.

- **System design, not design.** After the implementation, the maintainer chose
  the name "system design page", because "design" alone can mean frontend
  design. The label, the key, the skill, the web app, the Review evidence and
  the texts use "system design". A new page is `X-system-design-page.html`. A
  page with the older name `X-design-page.html` still opens and keeps its name.
  The file names of specs do not change.

## Current behavior

- `skills/patchmill-planning/SKILL.md` says that every issue has a system design
  page. A page that cannot be built stops an unattended run with `needs-input`.
  The page must exist at every review boundary, except for documents that were
  approved without one.
- `skills/patchmill-planning/planning-review.md` makes a missing page a blocker.
- `renderRunEnvelope` in `src/kernel/envelope.ts` gives Planning its facts. It
  has no fact about the page. Before #566, it had a `Spec explainer` fact from
  `labels.specExplainer`.
- `LabelWorkflowState.setStatus` removes only status labels, so an opt-in label
  stays on the issue.
- `missingLabels` in `src/kernel/labels.ts` compares approval labels without
  letter case, and status labels exactly.
- `parseConfig` accepts and drops `labels.specExplainer`. It refuses two label
  keys with the same name.
- `collectPlanningDialogFacts` and `createIssueDocumentReader` find the page
  from the spec path. If no branch has the file, the approval question has no
  `System design` line and the web app has no **System design** button.
- `createIssueDocumentReader` searches the plan's ref, the spec's ref, and then
  other refs with the same spec. If Planning deletes the page on the plan
  branch, the web app shows the older page from the spec branch.
- `skills/pr-review-loop/SKILL.md` already says that a missing page is normal.

## Goals

1. A page is made only for the label, for a Yes, or when the maintainer asks.
2. Without a page, Planning, its review, the approval question, and
   implementation work as normal.
3. An existing page stays correct and stays part of the review record.
4. The texts describe the page as a guide, not as a replacement for the spec,
   the plan, or the code.

## Non-goals

- The content, layout, and data format of the page, except for the name.
- A repository setting that makes a page for every issue.
- A decision by triage about the page.
- Changes to the approval question or to the web app, except for the name.
- Removal of existing pages, except after a failed update.

## Design

### Configuration and label

`LabelsConfig` gets `includeSystemDesignPage: string`, with the default
`"include-system-design-page"`. The existing check then refuses a name that
another label key uses. The retired key `labels.specExplainer` is still accepted
and dropped.

`labelCatalog` gets one entry: the configured name, color `#1d76db`, and the
description "Planning makes a system design page for this issue".
`missingLabels` compares this name without letter case, as it does for the
approval labels.

| State mode      | Who creates the label                                |
| --------------- | ---------------------------------------------------- |
| `labels`        | `patchmill labels setup`, or the kernel when it runs |
| `local`         | A human, by hand on the host                         |
| `control-plane` | A human, by hand on the host                         |

Each mode reads the labels of the issue from the host. Patchmill never removes
the label.

### Request rule

`src/kernel/system-design-page.ts` owns the rule and the text of the fact. The
label match ignores letter case. The first row that applies decides:

| Situation                                                   | Request |
| ----------------------------------------------------------- | ------- |
| The phase is not Planning                                   | no fact |
| The issue has the label                                     | `label` |
| The run is interactive and no spec existed at session start | `ask`   |
| All other Planning sessions                                 | `none`  |

"No spec existed" means that the `specPath` fact is not set. The envelope shows
one line after the Gate facts:

- `label`: "- System design page: the issue has the `include-system-design-page`
  label. Make a page, as the skill's System design page section says. Do not
  ask."
- `ask`: "- System design page: after you draft the spec, ask the maintainer
  once with the `patchmill_ask_system_design_page` tool whether to make a page,
  as the skill's System design page section says."
- `none`: "- System design page: not requested. Do not make a page unless the
  maintainer asks for one. If the spec has a page, keep it correct, as the
  skill's System design page section says."

The first line uses the configured label name. The kernel states `none`
explicitly, so that the agent does not have to infer it from a missing line. The
kernel makes this decision because the labels in the issue block are untrusted
data.

### Question

`registerConsoleTools` adds `patchmill_ask_system_design_page`, without
parameters. Console and Web sessions both get it. It opens a dialog wait, as the
other dialogs do.

- Title: "Make a system design page for issue #N?"
- Message: "One HTML page beside the spec, with tabs for the system design,
  domain model, business rules, files and decisions. It helps a developer to
  read the spec, the plan and the code. A small change seldom needs one."
- Yes returns: "The maintainer wants a system design page. Make it as the
  planning skill's System design page section says."
- No returns: "The maintainer does not want a system design page. Do not make
  one, and do not read its skill."
- Outside a Planning session, it shows no dialog and returns: "Patchmill is not
  running Planning. Do not make a system design page."

### Planning skill

The System design page section uses the first rule that applies:

1. The page exists beside the spec: keep it correct.
2. The fact names the label, or the maintainer asks for a page: make one.
3. The fact says to ask: ask once, after the draft of the spec. Make a page only
   on Yes.
4. Otherwise, make no page. Do not read the system design page skill or its
   references.

The system design page skill is therefore a conditional sibling, not a required
one. The rule that a plan never departs from an approved spec applies to every
issue. It moves to the Implementation plan section.

**Failure.** This rule covers a missing skill, a failed build or update, and a
Time limit warning before the page is ready. Planning deletes the page. It
removes the link from a spec that is not approved. It does not change an
approved spec. Then it continues, and gives the reason in the summary.

### Web app

A deleted page must not come back from an older branch.
`createIssueDocumentReader` keeps its search order. Before it uses a page from a
later ref, it checks the earlier refs of the search. If the history of one of
them deleted the page, the issue has no page. If they never had the page, the
later ref still supplies it.

### Review record

The record holds the state of the page: its Git object hash, or `none`. A record
without an entry counts as `none`. The record is not current when the recorded
state differs from the actual state. A page that is added, edited, or deleted
after a review therefore still stops the boundary. If a page was deleted by
mistake, Planning restores it from Git. This rule replaces the exception for
documents that were approved without a page.

The reviewer checks a page that exists as it does today. It does not report a
missing page. It reports a page that exists beside the spec when the planner did
not supply it.

### Other skills

- `patchmill-plan` has no envelope. It applies the same rules, reads the label
  from the issue and the configuration, and asks in the chat when it writes a
  new spec. The tool does not work outside a kernel Planning session.
- `patchmill-label` also applies requests for `labels.includeSystemDesignPage`
  in `local` mode.
- `patchmill-system-design-page` describes the page as a guide. It uses
  `--approved` only when an approved page exists. The first page of an approved
  spec is built without it.

### Wording

These texts stop saying that a developer approves the design without the spec,
the plan, or the code, and stop saying that every issue has a page:

- `GLOSSARY.md` (changed with this spec)
- `site/src/content/docs/guides/skills-configuration.md`
- `skills/patchmill-system-design-page/SKILL.md`
- `skills/patchmill-planning/SKILL.md`
- `skills/patchmill-planning/planning-review.md`

### Documentation

- `workflow-labels.md`: a section "Opt-in label" with who sets the label, what
  each run mode does, and manual creation in `local` and `control-plane` modes.
- `skills-configuration.md`: when a page is made, and what happens on failure.
- `skills-workflow.md`: the two page steps in the diagram become conditional.
- `configuration.md`, `configuration-example.md`, and `README.md`: the new key.
  `README.md` also names the label in its labels and local mode sections.

### Domain and architecture

The change stays in one context and adds no seam.
`src/kernel/system-design-page.ts` already owns the page's paths and version.
The request rule joins it, because all of them answer questions about one
concept. The rule is a pure function. Tests call it through its interface and
through `renderRunEnvelope`. Codebase design needs no further analysis, because
no module boundary moves.

Frontend design does not apply. The question uses the existing dialog and
question card, and no layout changes.

## Risks

- **Interrupted first session.** If a session stops after it wrote the spec but
  before it asked, the next session does not ask. The maintainer can add the
  label or ask in the chat. A stored answer would need new state for a rare
  case.
- **Upgrade in `labels` mode.** `patchmill doctor` reports the new label as
  missing until `patchmill labels setup` or a run creates it.
- **Dead link.** When an update fails for an approved spec, its link to the
  deleted page stays. The web app and the approval question do not use links to
  find the page, so they show no page.

## Approaches

1. **Kernel fact and dialog tool (chosen).** The decision comes from trusted
   data, and the answer is clear. It needs the most code.
2. **Kernel fact and chat question.** It needs one tool less. The maintainer
   types the answer, and the agent interprets it.
3. **Skill text only.** It needs no kernel code. The agent would read a label
   from untrusted issue text, and would have to look up a custom label name.

## Acceptance criteria

| Criterion                                                                                                      | Verification                                     |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| The label gives the `label` fact in each run mode and letter case.                                             | `system-design-page.test.ts`                     |
| Interactive Planning asks only when no spec exists. Unattended Planning never asks.                            | `system-design-page.test.ts`                     |
| Implementation sessions get no fact.                                                                           | `system-design-page.test.ts`, `envelope.test.ts` |
| The configured label name reaches the envelope.                                                                | `phase-prompt.test.ts`                           |
| The tool maps Yes and No, and shows no dialog outside Planning.                                                | `system-design-page-question.test.ts`            |
| The label is created when missing, and a name in another letter case counts as present.                        | `labels.test.ts`                                 |
| The new key has a default, must be unique, and an old `labels.specExplainer` still loads.                      | `config.test.ts`                                 |
| The approval question works without a page, and old pages still open.                                          | Existing tests                                   |
| The web app shows no page after the plan branch deletes it, and still finds a page that this branch never had. | `issue-documents.test.ts`                        |
| The skills and documentation state the rules above, and the installed copy is in sync.                         | Inspection, lint, `npm run skills:check`         |

## Companion artifacts

- `GLOSSARY.md`: [Glossary](../../GLOSSARY.md), the changed **System design
  page** entry.

## Planning review

### Combined review

- **Scope:** the specification and the implementation plan together, with
  `docs/plans/2026-12-31-issue-584-make-the-design-page-optional-plan.md`.
- **Reviewer:** `reviewer`, model `openai-codex/gpt-6.3-astra`, thinking level
  medium. The model was configured. Base revision `00c58b14`.
- **Reviewed specification body:**
  `78d3ab0ad89c13673b19c8d060c754ddd8b32e760f09faf66521eca443fac9fe`
- **Reviewed plan body:**
  `d7ac7f2f3b3c60dcd27079e4449cd5cd6796adf3434f381fa36a49f1a73faa58`
- **System design page:** `none`. The maintainer waived it for this issue.
- **Survey:** the label belongs to the configuration and the label catalog. The
  request rule belongs to `src/kernel/system-design-page.ts`. The question uses
  the existing dialog wait. No new seam or adapter is necessary.

Findings:

- **B1, blocker, accepted.** After a failed update, the web app could show the
  older page from the spec branch. The spec has a new "Web app" section, and the
  plan has a new Task 4.
- **B2, blocker, rejected as a code change.** The reviewer read "Esc means No"
  as a rule for the browser too. The agreed approach was a dialog in the console
  and buttons in the web app. The web app has a No button, and Esc there closes
  only the issue panel. The spec now says this.
- **B3, blocker, accepted.** The system design page skill required `--approved`
  when no approved page exists. Plan Task 5 now changes that text.
- **S1, suggestion, accepted.** The question test also checks the answer texts.
- **S2, suggestion, accepted.** The `none` fact now permits a later request by
  the maintainer.

Inspection limits: the reviewer did not run the proposed tests, a browser, or a
check with shallow Git history.

### Confirmation

- **Reviewer:** a fresh `reviewer` with the same configured model and thinking
  level.
- **Result:** all five findings are resolved, and there is no new blocker.
- **Final specification body:**
  `c53dbb46667e084dc4daeaa0c0559a2560aec2b4672dfd635bdc02ef025eefed`
- **Final plan body:**
  `0ac0ce5eee2f8e7c9b5d5ae8928ffa3c93c1e25e149cc252f75d3055826c6936`
- **System design page:** `none`
- **Outcome:** `ready`

### Change of name after the review

The maintainer changed "design page" to "system design page" after both reviews.
The hashes above are of the documents before that change. The review loop of the
pull request reviews the change.
