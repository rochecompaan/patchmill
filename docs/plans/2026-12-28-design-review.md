# Design review Implementation Plan

## Design review

### Files

| Change  | File                                                                                  | Why                                              |
| ------- | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| changed | `src/web/markdown-blocks.ts`                                                          | Finds the Design review section                  |
| changed | `src/web/api-types.ts`, `document-cache.ts`, `issue-documents.ts`                     | Carry the review to the browser                  |
| changed | `web/artifacts.js`                                                                    | Opens on the review, and adds the switch         |
| changed | `web/dom.js`, `web/styles/artifacts.css`                                              | Mark and colour diff lines, and style the switch |
| changed | `src/web/samples/artifacts.ts`, `documents.ts`                                        | Show a review in the sample data                 |
| changed | `skills/patchmill-planning/SKILL.md`, `planning-review.md`                            | Require the section, and check it                |
| changed | `skills/patchmill-plan/SKILL.md`, `skills/patchmill-label/SKILL.md`                   | Follow the new section, and drop the label       |
| removed | `skills/patchmill-spec-explainer/`, `src/kernel/spec-explainer.ts`                    | Replaced by the Design review                    |
| changed | `src/cli/commands/init/skill-installer.ts`                                            | Drops the skill from the pack                    |
| changed | `src/config/config.ts`, `src/kernel/labels.ts`                                        | Retire the label, and still accept old configs   |
| changed | `src/kernel/envelope.ts`, `run-envelope.md`, `interactive-loop.ts`                    | Stop telling Planning about an explainer         |
| changed | `src/console/tools.ts`                                                                | Removes the question                             |
| changed | Glossary, README, 5 site pages, `workflow-scripts/lib/issue.sh`, `.patchmill/` copies | Match the behaviour                              |
| tests   | 14 test files changed, 2 removed; `check-mermaid-diagrams.mjs`                        | Cover the new behaviour, and drop the old        |

### Classes and methods

```diff
 src/web/markdown-blocks.ts
+export function designReview(source: string): readonly TextBlock[] | null

 src/web/api-types.ts   (Artifact, kind "spec" | "plan")
-preview: { kind: "document"; blocks: readonly TextBlock[] }
+preview: { kind: "document"; blocks: readonly TextBlock[]; review?: readonly TextBlock[] }

 src/web/document-cache.ts
-type ParsedMarkdown = { blocks; title; links }
+type ParsedMarkdown = { blocks; title; links; review: readonly TextBlock[] | null }

 src/config/config.ts   (LabelsConfig)
-specExplainer: string

 src/kernel/envelope.ts   (RunEnvelopeInput)
-specExplainerLabel?: string

 src/kernel/spec-explainer.ts
-type SpecExplainerRequest = "label" | "ask" | "none"
-export function specExplainerRequest(input): SpecExplainerRequest
-export function specExplainerFact(request, label): string

 src/console/tools.ts
-tool patchmill_ask_spec_explainer
```

### Changes since the spec

None.

## Overview

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development or superpowers:executing-plans to
> implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** A developer can judge a spec or plan from a short Design review that
opens first in the Patchmill web viewer.

**Architecture:** Planning writes a `## Design review` section at the top of
each document. The web server finds that section and sends it beside the full
document. The viewer opens on it and offers a switch. The spec explainer and its
opt-in are removed.

**Tech Stack:** TypeScript on Node 24, plain browser JavaScript with JSDoc
types, Mermaid, `node --test`, headless Chromium for `test:web`.

**Spec:** `docs/specs/2026-12-28-design-review-design.md`

## Global Constraints

- Section heading: `## Design review`, matched in any letter case.
- Spec parts, in order: Decisions, System design, Domain model, Business rules.
- Plan parts, in order: Files, Classes and methods, Changes since the spec.
- Limits: at most five decisions, 12 diagram boxes, and about 400 words of
  tables and prose.
- Marks are the words new, changed, and removed. Colour never carries meaning
  alone.
- Old explainer and show-me pages must still open. Do not touch `htmlKind`,
  `fileIdPattern`, `web/links.js`, the explainer chip, or the filter in
  `src/console/planning-dialog-facts.ts`.
- `show-me` stays in the skill pack.
- Never edit `.patchmill/skills` by hand. Run `npm ci`, then
  `npm run skills:sync`.
- Pull request #563 also edits `web/artifacts.js`. Before Task 2, run
  `git fetch origin`, and rebase if #563 has merged.

## Review Focus

- A fenced example that contains `## Design review`, as the planning skill's own
  documents have: it must not count as the section (Task 1).
- An empty Design review: the viewer must open the full document, not a blank
  page (Task 1).
- Closing the viewer on the full view, then opening another document: it must
  open on the review again (Task 2).
- Switching views while a diagram still renders: the old view must not leave a
  broken figure (Task 2).
- An upgraded repository with `labels.specExplainer` in its config: Patchmill
  must still start (Task 4).

---

### Task 1: Find the review and send it to the browser

**Files:**

- Modify: `src/web/markdown-blocks.ts`, `src/web/api-types.ts`,
  `src/web/document-cache.ts`, `src/web/issue-documents.ts`
- Test: `src/web/markdown-blocks.test.ts`, `src/web/document-cache.test.ts`,
  `src/web/issue-documents.test.ts`

**Interfaces:**

- Produces: `designReview(source: string): readonly TextBlock[] | null`, and
  `review?: readonly TextBlock[]` on the `document` preview. `review` is absent
  when there is no section. `blocks` stays the whole document.

- [ ] **Step 1: Write the failing tests** in `markdown-blocks.test.ts`

````ts
const names = (source: string) =>
  designReview(source)?.map((b) =>
    b.kind === "heading" ? b.content[0]!.text : b.kind,
  );

test("designReview returns the section up to the next level-two heading", () => {
  assert.deepEqual(
    names("# T\n\n## design Review\n\n### Files\n\nx\n\n## Goal\n\ny"),
    ["Files", "paragraph"],
  );
});

test("designReview ignores a heading inside a code block", () => {
  assert.equal(
    designReview("# T\n\n```md\n## Design review\n\nx\n```\n"),
    null,
  );
});

test("designReview treats a missing or empty section as absent", () => {
  assert.equal(designReview("# T\n\n## Goal\n\nx"), null);
  assert.equal(designReview("## Design review\n\n## Goal\n\nx"), null);
});
````

In `issue-documents.test.ts`, add the test "a document carries its Design
review". Commit a spec `# Docs\n\n## Design review\n\nShort.\n\n## Goal\n` and a
plan `# Plan\n`. Assert that the spec preview's `review` is one paragraph with
the text `Short.`, that its `blocks` still include the `Goal` heading, and that
`"review" in plan.preview` is false.

- [ ] **Step 2: Run the tests and see them fail**

Run:
`node --test src/web/markdown-blocks.test.ts src/web/issue-documents.test.ts`

Expected: FAIL. `designReview` is not exported.

- [ ] **Step 3: Implement**

Build `designReview` on `scan`, which already gives heading levels and skips
fences. Leave the section's own heading out of the result. Store the result in
`ParsedMarkdown.review`, and add `review` to the preview only when it is not
null.

- [ ] **Step 4: Run the tests and the type check**

Run: `node --test "src/web/*.test.ts" && npm run check:types`

Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): send the Design review of a document`

### Task 2: Open the viewer on the review

**Files:**

- Modify: `web/artifacts.js`, `web/dom.js`, `web/styles/artifacts.css`,
  `src/web/samples/artifacts.ts`, `src/web/samples/documents.ts`
- Test: `scripts/check-mermaid-diagrams.mjs`

**Interfaces:**

- Consumes: `preview.review` from Task 1.
- Produces: two buttons in a `.vw-views` group, `data-vw="view-review"` and
  `data-vw="view-full"`. Diff blocks render as `pre.md-diff`, with each added
  line in `span.diff-add` and each removed line in `span.diff-del`.

- [ ] **Step 1: Write the failing browser check**

Give the probe's `plan` artifact of issue 210 a preview with
`review: designReview(PLAN)` and `blocks: markdownBlocks(PLAN)`. `PLAN` has a
Design review with one Mermaid flowchart and one `diff` block with an added and
a removed line, then a `## Goal` section. Leave the `spec` artifact without a
review. Assert:

1. The plan chip opens with "Design review" pressed, one rendered figure, one
   `.diff-add` that starts with `+`, one `.diff-del` that starts with `-`, and
   no "Goal" heading.
2. Enter on "Full plan" shows the "Goal" heading, sets `aria-pressed="true"` on
   that button and `"false"` on the other, and keeps focus on it.
3. After a switch before the figure settles, the visible figure still renders.
4. After closing on the full view, a new open shows the review again.
5. The spec chip shows no `.vw-views` group and still renders six figures.

- [ ] **Step 2: Run it and see it fail**

Run: `node scripts/check-mermaid-diagrams.mjs`

Expected: FAIL at the first plan assertion.

- [ ] **Step 3: Implement the switch**

Keep a `view` variable, `"review"` or `"full"`, beside `index`, and reset it to
`"review"` in `open`. In `render`, use `review` when it exists and `view` is
`"review"`, and `blocks` otherwise. The group has `role="group"` and
`aria-label="Document view"`. Its labels are "Design review", and "Full spec" or
"Full plan". On click, set `view`, call `render`, then `focusAction`.

- [ ] **Step 4: Implement diff lines**

In `renderBlocks`, a `code` block with `lang === "diff"` becomes `pre.md-diff`
with one span for each line. Keep the text and line breaks exact. Use
`var(--live)` with `var(--live-soft)` for added lines, and `var(--stop-text)`
with `var(--stop-soft)` for removed lines. Style the pressed button as
`.view-switch` does.

- [ ] **Step 5: Add a review to the `210-spec` and `210-plan` samples**

Use the required parts, with content that matches each sample document.

- [ ] **Step 6: Run the checks**

Run: `npm run check:types && npm run lint:ts && npm run test:web`

Expected: PASS. Then open the sample at 1280 px and 390 px wide, in the light
and dark themes, and look at both views.

- [ ] **Step 7: Commit**
      `feat(web): open specs and plans on their Design review`

### Task 3: Make Planning write and check the review

**Files:**

- Modify: `skills/patchmill-planning/SKILL.md`,
  `skills/patchmill-planning/planning-review.md`,
  `skills/patchmill-plan/SKILL.md`, `src/cli/commands/init/skill-installer.ts`,
  `GLOSSARY.md`, `site/src/content/docs/guides/skills-configuration.md`,
  `site/src/content/docs/reference/skills-workflow.md`
- Delete: `skills/patchmill-spec-explainer/`
- Test: the existing installer and `skills update` tests must pass unchanged

- [ ] **Step 1: Replace two sections of the planning skill**

Delete `## Conceptual visualizations`, with its subsections, and
`## Spec explainer`. Put this in their place:

```markdown
## Design review

Every new or materially revised spec and plan starts with one `## Design review`
section, directly after the title. A developer must be able to approve the
document from this section alone, in a browser, without the code. Write it after
the rest of the document is drafted and before self-review.

Use these level-three parts, all of them, in this order. If a part has nothing
to report, write one line, such as `No change.`

For a spec:

- `### Decisions`: a table with the columns Decision, Chosen, and "Rejected, and
  why". List at most five: those a developer could disagree with.
- `### System design`: one Mermaid `flowchart` of the modules that change and
  how they connect. Use at most 12 boxes. End each box's name with (new),
  (changed), or (removed). Leave a box unmarked only if it is unchanged and
  needed to place a change.
- `### Domain model`: a table with the columns Term, Change, and Meaning. Add a
  flowchart only if relationships between terms change.
- `### Business rules`: a table with the columns Rule, Today, and "After this
  change". Include failures and limits that a user would notice.

For a plan:

- `### Files`: a table with the columns Change, File, and Why. List every
  product file that the tasks create, change, or remove. Group the tests in one
  row with a count.
- `### Classes and methods`: one `diff` block. Start each group with the file
  path. Mark an added signature with `+` and a removed one with `-`. Show a
  changed signature as both. Include exported types whose fields change. Never
  include a body. Add a flowchart only if relationships between classes change
  in a way that the spec does not show.
- `### Changes since the spec`: what the plan adds to or settles beyond the
  spec, and each departure that the maintainer approved. Write `None.` if there
  are none. A plan never departs from an approved spec on its own authority: ask
  the maintainer first, or return `needs-input` in an unattended run.

Rules:

- Show only what changes. Leave out method bodies, task steps, and background.
- Keep the tables and prose under about 400 words. A small fix fits on one
  screen.
- Every entry must agree with the rest of the document. Every material change in
  the document must appear here. Name a function, file, or term exactly as the
  document does.
- The section ends at the next level-two heading. In a plan, put the header that
  writing-plans requires (Goal, Architecture, and so on) under `## Overview`,
  directly after this section.
- When you revise the document, revise this section in the same edit.
- Do not add this section to an approved document that this session does not
  change.
- A Design review does not replace a UI mockup.
```

- [ ] **Step 2: Remove the remaining references in the planning skills**

In `patchmill-planning/SKILL.md`: remove `show-me` and its license, and the
optional spec explainer paragraph, from Required siblings; change "conceptual
explanations" and "linked visualizations" in Implementation plan and Running a
review to "Design review"; remove the explainer sentence from Final result. In
`patchmill-plan/SKILL.md`, replace the "Conceptual visualizations" paragraph
with one sentence that applies the sibling's Design review section to every new
or materially revised document.

- [ ] **Step 3: Replace `## Conceptual explanations` in `planning-review.md`**

```markdown
## Design review section

A developer may approve a document from its `## Design review` section alone, so
an error there is as serious as an error in the design. For each document in
scope:

- Check that the section comes first after the title, and has every part that
  the planning skill requires, in order.
- Check each entry against the rest of the document. For a plan, check each file
  and signature against the tasks, and each changed or removed signature against
  the code.
- Look for what is missing: a material decision, module, term, rule, file, or
  signature that the document has and the section does not.
- Check that a plan's "Changes since the spec" names every addition and approved
  departure.

A wrong entry, a missing part, or a missing material change is a blocker. Length
and wording are suggestions. Do not ask for a Design review in an approved
document that is only an input.
```

- [ ] **Step 4: Remove the skill and update the pack**

Delete `skills/patchmill-spec-explainer/` and its entry in `PATCHMILL_SKILLS`.
Run `npm ci && npm run skills:sync && npm run skills:check`.

Expected: the sync reports removed files, and the check passes.

- [ ] **Step 5: Update the glossary and the two site pages**

Replace the glossary entries Planning visualization and Spec explainer with:
"**Design review**: The first section of a spec or plan. It shows the decisions,
design, rules, files, and signatures that change, so that a developer can
approve the document without reading the rest. _Avoid_: Planning review, Spec
explainer, Visual explanation". Issue document then says "old show-me or
explainer page". In the site pages, describe the Design review, change "fifteen"
to "fourteen", and replace both show-me nodes in the workflow diagram with
"Write the Design review".

- [ ] **Step 6: Try the new text on real documents**

Give a fresh subagent only the new section and the spec and plan of issue #234,
without the planner's reasoning. It writes both reviews to a scratch directory.
A second fresh subagent checks them with the new brief. Pass when every part is
present, the limits hold, and no blocker remains. If the text caused a miss, fix
the text and repeat once. Do not commit the output.

- [ ] **Step 7: Run the checks and commit**

Run:
`npm run lint && node --test "src/cli/commands/**/*.test.ts" "scripts/*.test.mjs"`

Expected: PASS. Commit
`feat(planning): start specs and plans with a Design review`. No new test
asserts skill text. The lint, the sync check, and Step 6 verify it.

### Task 4: Remove the spec explainer opt-in

**Files:**

- Delete: `src/kernel/spec-explainer.ts`, `src/kernel/spec-explainer.test.ts`
- Modify: `src/config/config.ts`, `src/kernel/labels.ts`,
  `src/kernel/envelope.ts`, `src/kernel/run-envelope.md`,
  `src/kernel/interactive-loop.ts`, `src/console/tools.ts`,
  `workflow-scripts/lib/issue.sh` (comment only),
  `skills/patchmill-label/SKILL.md`, `README.md`, and the site pages
  `getting-started/configuration.md`, `reference/configuration-example.md`, and
  `reference/workflow-labels.md`
- Test: `config.test.ts`; `envelope`, `phase-prompt`, `labels`,
  `label-workflow`, and `triage` tests in `src/kernel`; `extension`,
  `web-session-extension`, and `spec-explainer-question` tests in `src/console`;
  `labels`, `release`, and `status` tests in `src/cli/commands`

- [ ] **Step 1: Write the failing test** in `config.test.ts`

Replace the two `labels.specExplainer` tests with this one, and keep the
invalid-type row of the table test:

```ts
test("a retired spec explainer label is accepted and never retained", () => {
  const { labels } = parseConfig({ labels: { specExplainer: "agent-ready" } });
  assert.equal("specExplainer" in labels, false);
});
```

The value equals the `ready` label on purpose: a retired key must not take part
in the check for distinct labels.

- [ ] **Step 2: Run it and see it fail**

Run: `node --test src/config/config.test.ts`

Expected: FAIL with "Workflow labels must be distinct".

- [ ] **Step 3: Remove the opt-in**

Add `specExplainer` to the retired label pattern in `parseConfig`. Remove the
field, its default, and its schema entry, then the label definition, the
envelope fact, the tool with its messages, and `spec-explainer.ts`. Follow the
type errors to the callers. Delete the tests that only cover the opt-in,
including `src/console/spec-explainer-question.test.ts`. In
`label-workflow.test.ts` and `triage.test.ts`, use an approval label, so they
still prove that Patchmill keeps labels that are not statuses.

- [ ] **Step 4: Update the docs, the label skill, and the installed copies**

Remove the label from the listed pages and from `patchmill-label`. Run
`npm run skills:sync`.

- [ ] **Step 5: Check that nothing is left**

Run:
`rg -n -i "spec.?explainer" src web skills workflow-scripts site/src README.md GLOSSARY.md`

Expected: only the retired config key and its tests, the support for old pages
in `src/web`, `web`, and `planning-dialog-facts`, and the glossary's _Avoid_
note. Test fixtures in `scripts/workflow-scripts-label.test.mjs` can keep the
name, because `has-label` accepts any label.

- [ ] **Step 6: Commit** `feat(planning): remove the spec explainer opt-in`

### Task 5: Verify the whole change

- [ ] **Step 1:** Run
      `npm run lint && npm test && npm run test:web && npm run skills:check && npm run build`.
      Expected: PASS.
- [ ] **Step 2:** Open an old issue that has an explainer, such as #523, in
      `patchmill serve`. The Explainer chip must still open its page, and the
      spec must open in full with no switch.
- [ ] **Step 3:** Check each acceptance criterion in the spec against the
      result, and report any that is not met.
