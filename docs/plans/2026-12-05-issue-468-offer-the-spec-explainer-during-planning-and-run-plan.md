# Spec Explainer in Planning Implementation Plan

> **For agentic workers:** Execute this plan inline with the sibling
> `executing-plans` skill (kernel run). Steps use checkbox (`- [ ]`) syntax.

**Goal:** Planning offers a spec explainer page. Interactive and Web runs ask
the maintainer. Unattended runs make the page only when the issue has the
`spec-explainer` label.

**Architecture:** A new pure module `src/kernel/spec-explainer.ts` turns the
phase, the interactive mode, the issue labels, and `labels.specExplainer` into a
request (`label`, `ask`, or `none`) and one envelope fact. The planning skill
acts on the fact. The label joins the label catalog. The Web viewer gets an
`explainer` artifact kind.

**Tech Stack:** TypeScript on Node (`node --test`), plain browser JavaScript in
`web/`, Markdown skills and docs.

**Spec:**
[`docs/specs/2026-12-05-issue-468-offer-the-spec-explainer-during-planning-and-run-design.md`](../specs/2026-12-05-issue-468-offer-the-spec-explainer-during-planning-and-run-design.md)

## Inputs

- The spec above, including its `## Visual explanation`.
- The spec explainer page linked from the spec's `## Companion artifacts`.
- `GLOSSARY.md` (**Spec explainer**, **Issue document**).
- No mockups: frontend design does not apply.

## Exact texts

Tests and code use these strings verbatim. `<label>` is the configured
`labels.specExplainer` value, in backticks.

- **F-LABEL:**
  `\n- Spec explainer: the issue has the <label> label. Make an explainer for each spec that you write or materially revise, as the skill's Spec explainer section says. Do not ask.`
- **F-ASK:**
  `\n- Spec explainer: ask the maintainer whether they want an explainer for each spec that you write or materially revise, as the skill's Spec explainer section says.`
- **L-DESC:** `Planning makes a spec explainer page for this issue`
- **Q-ASK** (skill text, not code):
  `Do you want a spec explainer page for this spec? It is one HTML page next to the spec, with a diagram of the change.`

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
  `src/kernel/envelope.test.ts`, `src/kernel/interactive-loop.ts`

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
- [ ] **Step 2: Run**
      `node --test src/kernel/spec-explainer.test.ts src/kernel/envelope.test.ts`.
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

### Task 3: Web `explainer` artifact kind

**Files:**

- Modify: `src/web/issue-documents.ts`, `src/web/issue-documents.test.ts`
- Modify: `src/web/issue-file-route.test.ts`, `src/web/browser-links.test.ts`
- Modify: `src/web/api-types.ts`, `web/links.js`, `web/issue.js`,
  `web/artifacts.js`, `web/index.html`

- [ ] **Step 1: Write failing tests.** `issue-documents.test.ts`: a spec that
      links `…-design-explainer.html` gives one artifact of kind `explainer`, id
      `explainer-<12 hex>`, preview
      `{ kind: "page", url: "/files/issues/<n>/explainer-<hex>" }`, and
      `docs.file(id)` returns its HTML. `issue-file-route.test.ts`: an
      `explainer-<12 hex>` id is valid; `other-<12 hex>` stays invalid.
      `browser-links.test.ts`: `/files/issues/1/explainer-abcdefabcdef` is an
      allowed link.
- [ ] **Step 2: Run** the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** Kind rule: `-explainer.html` → `explainer`,
      `-show-me.html` → `diagram`, else `mockup`. Extend `fileIdPattern`, the
      `web/links.js` pattern, and both kind unions. Add `explainer` to the
      "Planning" chip kinds with label `Explainer`, the viewer label
      `Spec explainer`, and an `icon-explainer` symbol in `web/index.html` (16
      by 16, `stroke-width="1.5"`, a page outline with one diagram box).
- [ ] **Step 4: Run** the three files, `npm run check:types`, `npm run lint:ts`,
      and `npm run test:web`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): show spec explainers as their own kind`.

### Task 4: Skills, docs, and the installed pack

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
      `## Conceptual visualizations`, with the spec's When, Decision (Q-ASK),
      Refresh, How, Failure, Time, Review, and Report rules. Name
      `../patchmill-spec-explainer/SKILL.md` in `## Required siblings` as an
      optional sibling that is not a missing prerequisite. In `## Final result`,
      add the explainer page path, or the reason there is none, to the summary.
- [ ] **Step 2: Review brief.** In `planning-review.md`, add: a linked spec
      explainer is checked only for contradictions with the spec, and a
      contradiction is a finding against the page.
- [ ] **Step 3: `patchmill-plan`.** Add the one sentence from the spec to its
      Conceptual visualizations paragraph.
- [ ] **Step 4: Docs.** Update the four site pages as the spec's Documentation
      section says. In `configuration-example.md`, add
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

### Task 5: Full verification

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
  T2 --> T4["Task 4<br/>skills, docs,<br/>installed pack"]
  T3["Task 3<br/>Web explainer kind<br/>(web)"] --> T5["Task 5<br/>full verification"]
  T4 --> T5
```

Task 3 does not depend on Tasks 1 and 2. Task 4 names the fact texts of Task 2.
