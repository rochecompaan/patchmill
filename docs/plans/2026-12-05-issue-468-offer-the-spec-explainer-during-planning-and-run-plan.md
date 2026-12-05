# Spec Explainer in Planning Implementation Plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill (kernel run). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Planning offers a spec explainer page. Interactive and Web runs ask
the maintainer. Unattended runs make the page only when the issue has the
`spec-explainer` label.

**Architecture:** A new pure module `src/kernel/spec-explainer.ts` turns the
phase, the interactive mode, the issue labels, and `labels.specExplainer` into a
request (`label`, `ask`, or `none`) and one envelope fact. The planning skill
acts on the fact. For `ask`, it calls a new Console tool,
`patchmill_ask_spec_explainer`, which shows a Yes/No dialog in the Console and
the Web UI. The label joins the label catalog. The Web viewer gets an
`explainer` artifact kind.

**Tech Stack:** TypeScript on Node (`node --test`), plain browser JavaScript in
`web/`, Markdown skills and docs.

**Spec:**
[`docs/specs/2026-12-05-issue-468-offer-the-spec-explainer-during-planning-and-run-design.md`](../specs/2026-12-05-issue-468-offer-the-spec-explainer-during-planning-and-run-design.md)

## Inputs

- The spec above, including its `## Visual explanation`.
- The spec explainer page linked from the spec's `## Companion artifacts`.
- `GLOSSARY.md` (**Spec explainer**, **Issue document**).
- The question mockup:
  [`docs/mockups/2026-12-05-issue-468-spec-explainer-question.html`](../mockups/2026-12-05-issue-468-spec-explainer-question.html).
  It shows the dialog in the Console and the Web UI. The Web UI needs no change
  for it: the existing question card shows a `confirm` dialog.

## Exact texts

Tests and code use these strings verbatim. `<label>` is the configured
`labels.specExplainer` value, in backticks.

- **F-LABEL:**
  `\n- Spec explainer: the issue has the <label> label. Make an explainer for each spec that you write or materially revise, as the skill's Spec explainer section says. Do not ask.`
- **F-ASK:**
  ``\n- Spec explainer: ask the maintainer with the `patchmill_ask_spec_explainer` tool whether they want an explainer for each spec that you write or materially revise, as the skill's Spec explainer section says.``
- **L-DESC:** `Planning makes a spec explainer page for this issue`
- **Q-TITLE:** `Make a spec explainer for issue #<N>?`
- **Q-MESSAGE:**
  `One HTML page next to the spec. It shows the types and functions the spec changes, before and after. It is committed with the spec and linked from Companion artifacts.`
- **Q-YES:**
  `The maintainer wants a spec explainer. Make it as the planning skill's Spec explainer section says.`
- **Q-NO:**
  `The maintainer does not want a spec explainer. Do not make one, and say so in the summary.`
- **Q-NONE:** `Patchmill is not running Planning. Do not make a spec explainer.`
- **Q-DESC** (tool description):
  `Ask the maintainer whether Planning should make a spec explainer for the spec. Call it only when the envelope's Spec explainer fact says to ask.`

## Global Constraints

- Config key: `labels.specExplainer`, `string`, default `"spec-explainer"`.
- Label colour: `#1d76db`.
- Without `specExplainerLabel` in `RunEnvelopeInput`, the envelope stays as it
  is now. An unattended planning envelope without the label also stays the same.
- Skill text changes go to both `skills/<name>/...` and
  `.patchmill/skills/<name>/...`. The two copies stay identical.
- Verification: `npm run lint`, `npm test`, and `npm run test:web` pass.

## Review Focus

1. A status change keeps the `spec-explainer` label (Task 1 test). Without this,
   the claim removes the label before the envelope is built.
2. Label match ignores case (Task 2 tests).
3. An implementation session never gets the fact, even with the label (Task 2).
4. `labels.specExplainer` equal to a status label fails `parseConfig` (Task 1).
5. The file route serves an `explainer` id and refuses other kinds (Task 3).
6. The question tool treats Esc and a closed dialog as No, and shows no dialog
   outside Planning (Task 4).

---

### Task 1: Label key, catalog, and status changes

**Files:**

- Modify: `src/config/config.ts`, `src/config/config.test.ts`
- Modify: `src/kernel/labels.ts`, `src/kernel/labels.test.ts`
- Modify: `src/kernel/label-workflow.ts`, `src/kernel/label-workflow.test.ts`
- Modify: `src/cli/commands/labels/main.test.ts`

- [ ] **Step 1: Write failing tests.** `config.test.ts`: `parseConfig({})` gives
      `labels.specExplainer === "spec-explainer"`; a custom string is kept; a
      number fails with `Invalid type for labels.specExplainer`;
      `{ labels: { specExplainer: "Agent-Ready" } }` fails with
      `Workflow labels must be distinct: labels.ready and labels.specExplainer are both "agent-ready".`
      (the first key's value is quoted, as the current message does).
      `labels.test.ts`: `ensureLabels` with a host that lacks `spec-explainer`
      creates it with colour `#1d76db` and L-DESC, and returns its name.
      `label-workflow.test.ts`: an issue labelled `spec-explainer` and
      `agent-ready` keeps `spec-explainer` after a `setStatus` call to
      `inProgress`; `agent-ready` is removed. This case passes only after the
      config key exists, so it proves the `setStatus` change: run it again
      between the config change and the `setStatus` change in Step 3, and see it
      fail there.
- [ ] **Step 2: Run**
      `node --test src/config/config.test.ts src/kernel/labels.test.ts src/kernel/label-workflow.test.ts`.
      Expected: FAIL.
- [ ] **Step 3: Implement.** Add `specExplainer: string` to `LabelsConfig`, the
      default, and the schema path. In `parseConfig`, run the distinct check
      over `Object.keys(DEFAULT_CONFIG.labels)` (status keys first, in their
      current order, then `specExplainer`), with the same message. Add the
      catalog entry in `labelCatalog`. In `LabelWorkflowState.setStatus`, build
      the remove list from
      `WORKFLOW_STATUSES.map((status) => this.labels[status])` without the new
      label, instead of `Object.values(this.labels)`.
- [ ] **Step 4: Update existing catalog assertions.** `labels.test.ts` asserts
      five catalog entries ("all five roles"), and its custom-labels case has a
      `names` list, the created list `["working","question","manual"]`, and
      `stored.length, 7`; add the new label to each.
      `src/cli/commands/labels/main.test.ts` asserts the exact list of created
      labels. Add `spec-explainer` there too.
- [ ] **Step 5: Run** the three files and
      `src/cli/commands/labels/main.test.ts`, then `npm run check:types`. Fix
      every full `LabelsConfig` literal in tests and samples that the type check
      reports. Expected: PASS.
- [ ] **Step 6: Commit** `feat(config): add the spec-explainer label`.

### Task 2: Spec explainer request and envelope fact

**Files:**

- Create: `src/kernel/spec-explainer.ts`, `src/kernel/spec-explainer.test.ts`
- Modify: `src/kernel/envelope.ts`, `src/kernel/run-envelope.md`,
  `src/kernel/envelope.test.ts`, `src/kernel/interactive-loop.ts`,
  `src/kernel/phase-prompt.test.ts`

- [ ] **Step 1: Write failing tests.** `spec-explainer.test.ts` covers the
      spec's rule table: implementation with the label gives `none`; planning
      with the label gives `label` for interactive and unattended; planning with
      `SPEC-Explainer` on the issue and `spec-explainer` configured gives
      `label`; interactive planning without it gives `ask`; unattended without
      it gives `none`; an absent `label` input gives `none`. `specExplainerFact`
      gives F-LABEL with the configured name, F-ASK, and `""`.
      `envelope.test.ts`: an interactive planning envelope with
      `specExplainerLabel: "spec-explainer"` contains F-ASK right after the Gate
      text; with the issue labelled, an unattended planning envelope contains
      F-LABEL; an unattended planning envelope without the label, and an
      implementation envelope with it, contain no `Spec explainer` line and
      equal the envelope rendered without `specExplainerLabel`.
      `phase-prompt.test.ts`, through its `prepare()` helper (unattended
      planning): with `config.labels.specExplainer` set to `explain-me` and the
      issue labelled `explain-me`, `launch.envelope` contains F-LABEL with
      `explain-me`; without the label it has no `Spec explainer` line.
- [ ] **Step 2: Run**
      `node --test src/kernel/spec-explainer.test.ts src/kernel/envelope.test.ts src/kernel/phase-prompt.test.ts`.
      Expected: FAIL.
- [ ] **Step 3: Implement** `specExplainerRequest` and `specExplainerFact` as
      the spec defines them, with doc comments. Add the optional
      `specExplainerLabel` string to `RunEnvelopeInput`, add `{{specExplainer}}`
      after `{{handoff}}` in `run-envelope.md`, and fill it in
      `renderRunEnvelope`. In `preparePhasePrompt`, pass
      `specExplainerLabel: config.labels.specExplainer`.
- [ ] **Step 4: Run** the two files, `node --test src/kernel/*.test.ts`, and
      `npm run check:types`. Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(kernel): state the spec explainer request in the planning envelope`.

### Task 3: Web `explainer` artifact kind and the approval dialog

**Files:**

- Modify: `src/web/issue-documents.ts`, `src/web/issue-documents.test.ts`
- Modify: `src/web/issue-file-route.test.ts`, `src/web/browser-links.test.ts`
- Modify: `src/web/api-types.ts`, `web/links.js`, `web/issue.js`,
  `web/artifacts.js`, `web/index.html`
- Modify: `src/console/planning-dialog-facts.ts`
- Create: `src/console/planning-dialog-facts.test.ts`

- [ ] **Step 1: Write failing tests.** `issue-documents.test.ts`: a spec that
      links `…-design-explainer.html` gives one artifact of kind `explainer`, id
      `explainer-<12 hex>`, preview
      `{ kind: "page", url: "/files/issues/<n>/explainer-<hex>" }`, and
      `docs.file(id)` returns its HTML. `issue-file-route.test.ts`: an
      `explainer-<12 hex>` id is valid; `other-<12 hex>` stays invalid.
      `browser-links.test.ts`: `/files/issues/1/explainer-abcdefabcdef` is an
      allowed link. `planning-dialog-facts.test.ts`: in a temporary worktree, a
      spec whose first `.html` link is `…-design-explainer.html` and second is
      `../mockups/x.html` (both files exist) gives `mockupPath` for the mockup;
      a spec that links only `-explainer.html` and `-show-me.html` files gives
      no `mockupPath`.
- [ ] **Step 2: Run** the four files. Expected: FAIL.
- [ ] **Step 3: Implement.** Kind rule: `-explainer.html` → `explainer`,
      `-show-me.html` → `diagram`, else `mockup`. Extend `fileIdPattern`, the
      `web/links.js` pattern, and both kind unions. Add `explainer` to the
      "Planning" chip kinds with label `Explainer`, the viewer label
      `Spec explainer`, and an `icon-explainer` symbol in `web/index.html` (16
      by 16, `stroke-width="1.5"`, a page outline with one diagram box). In
      `linkedMockup`, skip targets that end in `-explainer.html` or
      `-show-me.html`.
- [ ] **Step 4: Run** the four files, `npm run check:types`, `npm run lint:ts`,
      and `npm run test:web`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): show spec explainers as their own kind`.

### Task 4: Question tool

**Files:**

- Modify: `src/console/tools.ts`, `src/console/controller.ts`
- Modify: `src/console/extension.test.ts`,
  `src/console/web-session-extension.test.ts`
- Create: `src/console/spec-explainer-question.test.ts`

- [ ] **Step 1: Write failing tests.** In the new file, use the
      `planning-approval.test.ts` setup: `fakeExtensionApi`, a
      `ConsoleController`, `registerConsoleTools`, and a stub `ctx.ui` whose
      `select` throws. With `controller.runPlanning(launch)` pending for issue
      6, `patchmill_ask_spec_explainer` calls `confirm` once with Q-TITLE for
      `#6`, Q-MESSAGE, and `{ blockedKind: "question" }`. A `true` answer
      returns Q-YES; a `false` answer (No, Esc, or a closed dialog) returns
      Q-NO. Without a Planning launch, the tool returns Q-NONE and does not call
      `confirm`. `src/console/web-session-extension.test.ts`: a new case builds
      the Web session through the file's `setup()` (which uses
      `createWebSessionExtension`) and asserts that
      `api.tools.has("patchmill_ask_spec_explainer")`.
- [ ] **Step 2: Run**
      `node --test src/console/spec-explainer-question.test.ts src/console/web-session-extension.test.ts`.
      Expected: FAIL.
- [ ] **Step 3: Implement.** Add `planningIssue(): number | undefined` to
      `ConsoleController`, from
      `this.planning.launch?.planningReview?.issue.number`. Register the tool in
      `registerConsoleTools`, after `patchmill_offer_retro`: label "Ask about a
      spec explainer", description Q-DESC, `Type.Object({})` parameters, and the
      behaviour above. Export the texts as constants for the tests.
- [ ] **Step 4: Update the tool count.** `src/console/extension.test.ts` asserts
      `api.tools.size === 6`; change it to 7, because `registerConsoleTools` now
      registers one more tool.
- [ ] **Step 5: Run** the two files, `node --test src/console/*.test.ts`, and
      `npm run check:types`. Expected: PASS.
- [ ] **Step 6: Commit**
      `feat(console): ask the maintainer about a spec explainer`.

### Task 5: Skills, docs, and the installed pack

**Files:**

- Modify: `skills/patchmill-planning/SKILL.md`,
  `skills/patchmill-planning/planning-review.md`,
  `skills/patchmill-plan/SKILL.md`, and their `.patchmill/skills/` copies
- Add: `.patchmill/skills/patchmill-spec-explainer/` (installed copy)
- Modify: `.patchmill/skills/patchmill-skill-pack.json`
- Modify: `site/src/content/docs/guides/skills-configuration.md`,
  `site/src/content/docs/reference/workflow-labels.md`,
  `site/src/content/docs/getting-started/configuration.md`,
  `site/src/content/docs/reference/configuration-example.md`

- [ ] **Step 1: Planning skill.** Add `## Spec explainer` after
      `## Conceptual visualizations`, with the spec's When, Decision (call
      `patchmill_ask_spec_explainer` on the `ask` fact), Refresh, How, Failure,
      Time, Review, and Report rules. Name
      `../patchmill-spec-explainer/SKILL.md` in `## Required siblings` as an
      optional sibling that is not a missing prerequisite. In `## Final result`,
      add the explainer page path, or the reason there is none, to the summary.
- [ ] **Step 2: Review brief.** In `planning-review.md`, inside "Conceptual
      explanations", add a stated exception: a linked spec explainer is checked
      only for contradictions with the spec, not with the HTML companion checks,
      and a contradiction is a finding against the page.
- [ ] **Step 3: `patchmill-plan`.** Add the one sentence from the spec to its
      Conceptual visualizations paragraph.
- [ ] **Step 4: Docs.** Update the four site pages and `README.md` as the spec's
      Documentation section says. In `configuration-example.md`, add
      `"specExplainer": "spec-explainer"` to the `labels` object.
- [ ] **Step 5: Installed pack.** If the worktree has no `node_modules`, run
      `npm ci` first. Then run
      `node -e 'import("./src/cli/commands/init/skill-installer.ts").then(m => m.installSkills({ repoRoot: ".", skillDir: ".patchmill/skills", packageRoot: "." }))'`.
      Do not use `patchmill skills update`: it refuses, because the installed
      `patchmill-planning` and `patchmill-implementation` files already differ
      from the manifest hashes (#469 updated them without the manifest). The
      direct call rewrites the files and the manifest. Check with `git status`
      that only `.patchmill/skills/` changed, that
      `.patchmill/skills/patchmill-spec-explainer/SKILL.md` exists, and that
      `diff -r skills/patchmill-planning .patchmill/skills/patchmill-planning`
      and the same for `patchmill-plan` print nothing. Keep the manifest source
      versions unchanged unless `package.json` changed them.
- [ ] **Step 6: Run** `npm run lint:md` and `npm run format:check`. Expected:
      PASS.
- [ ] **Step 7: Commit**
      `feat(skills): offer the spec explainer during Planning`.

### Task 6: Full verification

- [ ] **Step 1: Run** `npm run lint`, `npm test`, and `npm run test:web`.
      Expected: PASS.
- [ ] **Step 2: Check** the spec explainer page:
      `node skills/patchmill-spec-explainer/scripts/check-explainer.mjs docs/specs/2026-12-05-issue-468-offer-the-spec-explainer-during-planning-and-run-design-explainer.html`.
      Expected: no `FAIL`.
- [ ] **Step 3:** In the pull request body, tell the maintainer to restart
      running `patchmill` processes after the merge, because the envelope has a
      new placeholder (spec, Ripples).

The skill and doc changes get no wording tests (Testing Value Gate). Lint and
inspection cover them.

## Visual explanation

Task order and what each task owns:

```mermaid
flowchart LR
  T1["Task 1<br/>label key, catalog,<br/>status changes"] --> T2["Task 2<br/>request + envelope fact<br/>(kernel)"]
  T2 --> T5["Task 5<br/>skills, docs,<br/>installed pack"]
  T4["Task 4<br/>question tool<br/>(console)"] --> T5
  T3["Task 3<br/>Web explainer kind,<br/>approval dialog"] --> T6["Task 6<br/>full verification"]
  T5 --> T6
```

Tasks 3 and 4 do not depend on Tasks 1 and 2. Task 5 names the fact texts of
Task 2 and the tool of Task 4.

## Planning review

### Review 1

- Scope: combined, spec and plan; this document with the spec.
- Reviewer: `reviewer` agent, `claude-bridge/claude-opus-5-5`, thinking `high`;
  base revision `79268ff`.
- Reviewed body: spec
  `bc6995322acdd103c1e2587eecb1e2975e2fd666913051fbfbe774a705dd5e10`, plan
  `27b443e9f0acd4bd276e8dff601c0872836b9cc8b8d26472f08715ed88704968`; spec
  compared: `bc6995322acdd103c1e2587eecb1e2975e2fd666913051fbfbe774a705dd5e10`.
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

- Scope: combined, spec and plan; this document with the spec. Requested by the
  maintainer.
- Reviewer: `reviewer` agent, `claude-bridge/claude-opus-5-5`, thinking `high`;
  base revision `79268ff`.
- Reviewed body: spec
  `00f28203585d43b139b8ac0ecfbfc2d6f8e06599425c4053ffa23ef6d2cf1942`, plan
  `bb8b98550f239d1562bc5c4e5f2c69236b79dc3b7902f9544c94944658c838b8`; spec
  compared: `00f28203585d43b139b8ac0ecfbfc2d6f8e06599425c4053ffa23ef6d2cf1942`.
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
  `03e88cf427974df780f7828bf7428230c7e13aca6af290f25f78f9be35cba438`; spec
  compared: `cd1f09461998f30fb1b42f5f0424393eeae4be165b932879246cf95cd5a085e2`.
- Outcome: `ready`.

### Review 3

- Scope: combined, spec and plan; this document with the spec. Requested by the
  maintainer after two design decisions: Planning asks through the
  `patchmill_ask_spec_explainer` Yes/No dialog tool, not in the chat; replacing
  show-me is parked.
- Reviewer: `reviewer` agent, `claude-bridge/claude-opus-5-5`, thinking `high`;
  base revision `79268ff`, documents at `5b64cea`.
- Reviewed body: spec
  `fb67e3f9b3d99acd4673ca8395108f42753dee82357b8b2f6a330f8220462900`, plan
  `28eec7db5bd7931a45bdc41a7f82a873400accd8610027c64a9b38367f4e2cf4`; spec
  compared: `fb67e3f9b3d99acd4673ca8395108f42753dee82357b8b2f6a330f8220462900`.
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
  `728653a297dbaf13100c25ebd3a77137d46e3039dbd36ca24f4795d3e4c58a42`; spec
  compared: `af3a1860f03ff925dd452ab705e2b4ac9d01f0952c456a91a6246a36bf41115c`.
- Outcome: `ready`.
