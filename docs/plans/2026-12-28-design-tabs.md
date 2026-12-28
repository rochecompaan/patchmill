# Design page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development or superpowers:executing-plans to
> implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Each issue gets one design page with five tabs, so that a developer
can approve its design in the browser without reading code.

**Architecture:** A new bundled skill holds a script that checks JSON data and
builds one HTML page. The planning skill requires the page, and the web app and
the approval question find it by file name. The spec explainer and its opt-in
are removed.

**Tech Stack:** Plain Node 24 `.mjs` scripts without dependencies, browser
JavaScript and SVG, TypeScript, `node --test`, headless Chromium.

**Spec:** `docs/specs/2026-12-28-design-tabs-design.md`

## Global Constraints

- Tabs, in order: System design, Domain model, Business rules, Files, Decisions.
- Data fields and limits: exactly as in the spec's Page data section.
- File name: replace `-design.md`, or else `.md`, at the end of the spec's name
  with `-design-page.html`.
- The page loads nothing from the network. Colour never carries meaning alone.
- `docs/mockups/2026-12-28-design-tabs.html` ("the mockup") is the reference for
  layout code, styles, and wording. Take working code from it.
- Specs and plans get no new section. `show-me` stays in the skill pack.
- Old explainer and show-me pages must still open. Keep the `explainer` and
  `diagram` kinds in `src/web` and `web`.
- Never edit `.patchmill/skills` by hand. Run `npm ci`, then
  `npm run skills:sync`.

## Review Focus

- Text that contains `</script>` or `<!--`: the page must still work, and `data`
  must return the same text (Task 1).
- An issue title or note with HTML in it: it must show as text (Task 1).
- A second build after approval, without `--approved`: the list of changes must
  stay (Task 1).
- A tab that goes from content to `none`, or back, after approval: every entry
  must count as removed or added, without a crash (Task 1).
- A sub-issue whose spec links its parent's design page: the sub-issue must
  still show one Design button, and no mockup (Tasks 3 and 4).

---

### Task 1: Build a page from data

**Files:**

- Create in `skills/patchmill-design-page/`: `SKILL.md`,
  `references/example.json`, `scripts/design-page.mjs`, `scripts/page-data.mjs`,
  `scripts/render-page.mjs`, `assets/diagram-layout.js`,
  `assets/structure-diagram.js`, `assets/page.js`, `assets/page.css`
- Create: `scripts/check-design-page.mjs`
- Modify: `package.json` (add the check to `test:web`)
- Test: `scripts/design-page.test.mjs`, `scripts/diagram-layout.test.mjs`

**Interfaces:**

- Produces, in `page-data.mjs`:
  - `pageProblems(data): string[]`. Each problem starts with the path of the
    field, such as `system.links[2].toRow`.
  - `pageChanges(approved, data): { tab, change, text }[]`. `tab` is `system`,
    `domain`, `rules`, `files`, or `decisions`. `change` is `added`, `changed`,
    or `removed`.
- Produces, in `render-page.mjs`:
  - `renderPage(data, approved): string`. `approved` is page data or `null`.
  - `readPageData(html): { data, approved }`. It throws when the page has no
    data.
- Produces, in `diagram-layout.js`, as `globalThis.DiagramLayout`:
  `place(lanes, boxes, links)` and `route(layout, link)`.
- Produces the commands
  `design-page.mjs build <data.json> <page.html> [--approved <page.html>]` and
  `design-page.mjs data <page.html>`.

- [ ] **Step 1: Write `references/example.json`**

Copy the JSON in the mockup's `page-data` script. It is the page for #234.

- [ ] **Step 2: Write the failing layout test** in `diagram-layout.test.mjs`

Import `diagram-layout.js` for its side effect. Use a fixed seed and 500 random
diagrams: one to four lanes, two to 14 boxes of 150 to 430 px by 42 to 232 px,
and up to 20 links, with and without row heights. Sample 50 points on each part
of each path, and assert:

```js
test("no line passes behind a box or leaves the canvas", () => {
  // for each diagram, link, and sampled point [x, y]:
  assert.ok(!boxes.some((b) => inside(b, x, y, 1)));
  assert.ok(x >= 0 && y >= 0 && x <= layout.width && y <= layout.height);
});
test("boxes in one lane keep their order and do not overlap", () => {
  // for each pair of neighbours in a lane:
  assert.ok(lower.y >= upper.y + upper.h + 40);
});
```

- [ ] **Step 3: Write the failing page tests** in `design-page.test.mjs`

`example()` returns a fresh copy of `example.json`.

```js
test("the example is valid", () => {
  assert.deepEqual(pageProblems(example()), []);
});

test("problems are named together", () => {
  const d = example();
  delete d.summary;
  d.system.links[0].to = "nowhere";
  d.system.links[1].toRow = "missing";
  d.system.boxes[0].lane = "Nowhere";
  d.files[0].state = "same";
  d.extra = 1;
  d.decisions = Array(6).fill(d.decisions[0]);
  const text = pageProblems(d).join("\n");
  for (const path of [
    "summary",
    "system.links[0].to",
    "system.links[1].toRow",
    "system.boxes[0].lane",
    "files[0].state",
    "extra",
    "decisions",
  ])
    assert.match(text, new RegExp(`^${RegExp.escape(path)}\\b`, "m"));
});

test("data survives the page, and text cannot become markup", () => {
  const d = example();
  d.title = "</script><img src=x> <!-- & `code`";
  const html = renderPage(d, null);
  assert.deepEqual(readPageData(html), { data: d, approved: null });
  assert.doesNotMatch(html, /<img/);
});

test("changes since approval cover each kind of entry", () => {
  const approved = example();
  const d = example();
  d.system.boxes[0].members.push({ text: "stop(): void", state: "new" });
  d.system.boxes[1].members[0].text += ": Promise<void>";
  d.system.links.pop();
  d.rules.gaps.pop();
  d.files[0].state = "changed";
  d.files[1].why = "Only the wording differs";
  assert.deepEqual(
    pageChanges(approved, d).map((c) => `${c.tab} ${c.change}`),
    [
      "system added",
      "system changed",
      "system removed",
      "rules removed",
      "files changed",
    ],
  );
  d.rules = { none: "No rule changes." };
  assert.equal(
    pageChanges(approved, d).filter((c) => c.tab === "rules").length,
    approved.rules.rows.length +
      approved.rules.same.length +
      approved.rules.gaps.length,
  );
});
```

Then run the command itself in a temporary directory, and assert:

- Invalid data exits 1, prints each problem to stderr, and leaves an existing
  page unchanged.
- `build` with `--approved`, then `build` without it, keeps the same approved
  data. A new `--approved` replaces it.
- `data` prints JSON that `build` accepts.

- [ ] **Step 4: Run the tests and see them fail**

Run: `node --test scripts/design-page.test.mjs scripts/diagram-layout.test.mjs`

Expected: FAIL. The modules do not exist.

- [ ] **Step 5: Add the browser assets**

Take the `DiagramLayout` script, the `StructureDiagram` script, the tab script,
and the styles from the mockup. Put them in `diagram-layout.js`,
`structure-diagram.js`, `page.js`, and `page.css`. Keep only the CSS rules that
the page uses. `StructureDiagram.mount(element, diagram)` takes the spec's box
and link fields directly, so drop the mockup's step that renames them. The Files
table groups rows by directory, as the mockup does.

- [ ] **Step 6: Write the scripts**

`design-page.mjs` only reads arguments and files. It writes the page last, to a
temporary file beside it, and then renames that file. When `<page.html>` already
exists and `--approved` is absent, it keeps the page's approved data. Store JSON
in two scripts, `page-data` and `approved-data`, of type `application/json`,
with `<` written as `\u003c`. Page data keeps text exactly. In the visible text,
only `` `code` `` has a meaning.

- [ ] **Step 7: Write the browser check**

`scripts/check-design-page.mjs` builds the example, with a copy that lacks the
`srcfile` box and its link as the approved page. It opens the page through
`scripts/browser-session.mjs` at 1408 px and 390 px wide, and asserts:

1. No page errors, and no network request.
2. In each diagram and each of the three views, no two boxes overlap, and no box
   leaves the canvas.
3. Each tab shows only its own panel. The arrow keys move between tabs.
4. A click on a box shows its note.
5. Only System design has a red dot on its tab, and "changed since approval" is
   in its accessible name. Its panel shows the same dot beside "2 changes since
   this design was approved".
6. Inside an iframe with `sandbox="allow-scripts"`, the page hides its eyebrow
   and `h1`. Opened directly, it shows them.

- [ ] **Step 8: Write `SKILL.md`**

```markdown
---
name: patchmill-design-page
description:
  Use when Planning writes or updates the design page of an issue, the one page
  that a developer approves a design from
---

# Design page

A developer approves the design from this page, in a browser, without the spec,
the plan, or the code. Show what the issue changes, and nothing else. Never put
a fact on the page that the spec or plan does not support.

## Steps

1. Write the data as JSON in a scratch file outside the repository. Read
   `references/example.json` first: it is a complete page.
2. Build the page beside the spec. `X-design.md` gives `X-design-page.html`:
   `node <skill-dir>/scripts/design-page.mjs build <data.json> <page.html>`
3. Fix each problem that the script names, and build again. Do not edit the HTML
   by hand.
4. Commit the page. Do not commit the data file: the page contains it.

To change a page, print its data with `design-page.mjs data <page.html>`, edit
that, and build again.

If the design was already approved, add `--approved <file>` to the first build
after the approval. The file is the page as it was approved, for example from
`git show <approved-commit>:<page>`. Later builds remember it. Use it again only
after a new approval.

## The tabs

If a tab has nothing to show, give its reason in `none`, for example
`"No domain terms or events change."` Do not fill a tab for its own sake.

- **System design** (`system`): the classes and modules that change, with each
  method that is new, changed, or removed. Give real signatures. For a changed
  signature, put the old one in `before`. Add an unchanged box only when a
  change connects to it. Put callers in the left column.
- **Domain model** (`domain`): terms and events from the project's glossary, not
  code names. Use boxes when relationships or contents change. Use `terms` when
  only meanings change.
- **Business rules** (`rules`): what a user or operator would notice, today and
  proposed. Include failures. `same` lists what a reader might fear has changed.
  `gaps` lists the limits that the reader accepts by approving.
- **Files** (`files`): every product file, new, changed, or removed. Sum up
  tests, fixtures, and generated files in `otherFiles`, with counts.
- **Decisions** (`decisions`): the choices that a developer could disagree with.
  Name the rejected option and the real reason.

## Rules

- Use plain words. Write for a developer who has not seen the issue.
- `summary` says what changes and why. `say` says what the diagram shows.
- `base` is the commit that "Today" describes. Check today's behaviour and
  signatures in the code at that commit.
- The script has limits. When a design does not fit, group related modules in
  one box and sum up files. Do not leave out a material change.
- When the plan changes a signature, file, rule, or decision, update the page in
  the same session.
```

- [ ] **Step 9: Run the checks**

Run:
`node --test scripts/design-page.test.mjs scripts/diagram-layout.test.mjs && node scripts/check-design-page.mjs && npm run lint`

Expected: PASS. Look at the example page at both widths, in the light and dark
themes, and compare it with the mockup.

- [ ] **Step 10: Rebuild this feature's own page**

Run `data` on `docs/specs/2026-12-28-design-tabs-design-page.html`, then
`build`. Fix the data if the script refuses it.

- [ ] **Step 11: Commit** `feat(skills): build a design page from data`

### Task 2: Make Planning write and check the page

**Files:**

- Modify: `skills/patchmill-planning/SKILL.md`,
  `skills/patchmill-planning/planning-review.md`,
  `skills/patchmill-plan/SKILL.md`, `src/cli/commands/init/skill-installer.ts`,
  `GLOSSARY.md`, `site/src/content/docs/guides/skills-configuration.md`,
  `site/src/content/docs/reference/skills-workflow.md`
- Delete: `skills/patchmill-spec-explainer/`
- Test: the existing installer and `skills update` tests, unchanged

**Interfaces:**

- Consumes: the skill and commands from Task 1.

- [ ] **Step 1: Replace two sections of the planning skill**

Delete `## Conceptual visualizations`, with its subsections, and
`## Spec explainer`. Put this in their place:

```markdown
## Design page

Every issue has one design page beside its spec. A developer approves the design
from that page, without the spec, the plan, or the code. Read
`../patchmill-design-page/SKILL.md` and follow it.

- **With the spec.** Build the page after you draft or materially revise the
  spec, and before self-review. Link it once under `## Companion artifacts`.
- **With the plan.** After you draft the plan, compare it with the page. If the
  plan adds to or settles the design, update the page. If the spec was approved
  before, build with `--approved`. Do not edit an approved spec for this, not
  even to add a link. If an approved spec has no page, build one, without
  `--approved`.
- **Conflicts.** A plan never departs from an approved spec on its own
  authority. Ask the maintainer first, or return `needs-input` in an unattended
  run.
- **Failure.** If you cannot build the page, do not go on without it. Ask the
  maintainer, or return `needs-input` in an unattended run.

The page does not replace a UI mockup. Do not add a `## Visual explanation`
section to a spec or plan.
```

- [ ] **Step 2: Add the page to the review record**

In the planning skill's `### Review record`, add this item to the list:

```markdown
- The Git object hash of the design page, from `git hash-object <page>`. Put it
  in the plan's record, or in the spec's record when the issue has no plan yet.
```

After the paragraph that defines a current record, add:

```markdown
A record that holds a page hash is current only when that hash also matches the
page. An edit to the page therefore needs a new review. When a plan exists, the
page hash in the spec's record no longer counts.
```

- [ ] **Step 3: Update the other references in the planning skills**

In `patchmill-planning/SKILL.md`: in Required siblings, replace `show-me` and
its license, and the optional explainer paragraph, with
`../patchmill-design-page/SKILL.md` as a required sibling. In Implementation
plan and Running a review, replace "conceptual explanations", "inline
explanations", and "linked visualizations" with "design page". In Final result,
the summary names the design page path. In `patchmill-plan/SKILL.md`, replace
the Conceptual visualizations and Spec explainer paragraphs with one sentence
that applies the sibling's Design page section.

- [ ] **Step 4: Replace `## Conceptual explanations` in `planning-review.md`**

```markdown
## Design page

A developer may approve the design from the design page alone, so an error there
is as serious as an error in the spec. Print its data with
`node <skills-dir>/patchmill-design-page/scripts/design-page.mjs data <page>`.

- Check each entry against the spec and, when it exists, the plan. Check
  "today", each `before` signature, and each removed method against the code at
  the page's `base`.
- Look for what is missing: a material module, method, term, rule, gap, file, or
  decision that the spec or plan has and the page does not.
- Check that each `none` reason is true.
- When the spec was approved before this plan, check that the page contains the
  approved version, so that it can list what changed.

A missing page, a wrong entry, or a missing material change is a blocker.
Wording is a suggestion. Do not review layout or colours. Do not install tools
or start a browser.
```

- [ ] **Step 5: Swap the skill in the pack**

Delete `skills/patchmill-spec-explainer/`. In `PATCHMILL_SKILLS`, replace it
with `patchmill-design-page`. Run
`npm ci && npm run skills:sync && npm run skills:check`.

Expected: the sync reports written and removed files, and the check passes.

- [ ] **Step 6: Update the glossary and the two site pages**

Replace the glossary entries Planning visualization and Spec explainer with:
"**Design page**: One HTML page beside an issue's spec. Its five tabs show what
the issue changes, so that a developer can judge the design without the spec,
the plan, or the code. _Avoid_: Planning review, Spec explainer, Visual
explanation". Issue document lists the design page, and "old show-me or
explainer page". In `skills-configuration.md`, describe the page and swap the
name in the list; the count stays fifteen. In `skills-workflow.md`, replace the
two show-me nodes with "Build the design page" and "Update the design page".

- [ ] **Step 7: Try the skill on a real issue**

Give a fresh subagent the new Design page section, the new skill, and the spec
and plan of issue #336. Do not give it the #234 reasoning or this plan. It
builds the page in a scratch directory. A second fresh subagent reviews the page
with the new brief. Pass when the page builds and no blocker remains. If the
text caused a miss, fix the text and repeat once. Do not commit the output. Show
the page to the maintainer.

- [ ] **Step 8: Run the checks and commit**

Run:
`npm run lint && node --test "src/cli/commands/**/*.test.ts" "scripts/*.test.mjs"`

Expected: PASS. Commit `feat(planning): require a design page for every issue`.
No new test asserts skill text. The lint, the sync check, and Step 7 verify it.

### Task 3: Open the page in the web app

**Files:**

- Create: `src/kernel/design-page.ts`
- Reference: `docs/mockups/2026-12-28-design-tabs-issue-view.html`
- Modify: `src/web/issue-documents.ts`, `src/web/api-types.ts`, `web/links.js`,
  `web/issue.js`, `web/artifacts.js`, `web/index.html`,
  `web/styles/artifacts.css`
- Test: `src/web/issue-documents.test.ts`, `src/web/issue-file-route.test.ts`,
  `src/web/browser-links.test.ts`, `scripts/check-document-sandbox.mjs`

**Interfaces:**

- Produces: `designPagePath(specPath: string): string`, and the artifact kind
  `"design"` with ids of the form `design-<12 hex digits>`.

- [ ] **Step 1: Write the failing tests** in `issue-documents.test.ts`

Use the existing `repo` helper. `PAGE` is
`docs/specs/2026-11-20-issue-9-docs-design-page.html`.

- "the design page comes first, without a link": commit a spec with no links,
  and `PAGE`. The first artifact has kind `design`, the spec's title, the id
  `id("design", PAGE)`, and a `page` preview. `file(id)` returns its body.
- "the plan's branch decides the version of the page": commit the spec and page
  `v1` on the spec branch. Commit the plan and page `v2` on the plan branch.
  List the spec branch first. `file(id)` returns `v2`. Then delete the page from
  the plan branch, and `file(id)` returns `v1`.
- "a linked design page is not a mockup": the spec links its own page and
  `2026-11-01-issue-3-parent-design-page.html`, and both exist. The artifacts
  hold one `design` and no `mockup`.

In `issue-file-route.test.ts` and `browser-links.test.ts`, add a `design-` id
beside the `explainer-` one.

- [ ] **Step 2: Run them and see them fail**

Run: `node --test "src/web/*.test.ts"`

Expected: FAIL. No artifact has the kind `design`.

- [ ] **Step 3: Implement the reader**

`designPagePath` replaces `/(?:-design)?\.md$/` with `-design-page.html`. After
the loop that finds the spec and plan, look for `designPagePath(spec.path)` at
the plan's ref, then at the spec's ref. Put the page at the start of
`artifacts`, with the same size limit and `place` call as other pages. In the
link loop, skip every path that ends in `-design-page.html`. Add `design` to
`fileIdPattern` and to both kind unions in `api-types.ts`.

- [ ] **Step 4: Implement the button and the viewer**

Add `design` to the pattern in `web/links.js`. In `web/issue.js`, put it first
in the Planning group, with the label "Design". In `web/artifacts.js`, the kind
label is "Design page", and the dialog has the class `is-wide` only while a
`design` artifact is open. `is-wide` sets `width: min(1440px, 100vw)`. Add
`icon-design` to `web/index.html`: two boxes joined by a line, drawn like the
icons beside it.

In `renderQuestion`, when the question's title contains the path of the issue's
`design` artifact, add an "Open design" button between the text and the choices.
It is an `art-chip` with `data-artifact-id`, so the existing click handler opens
it. Give it the key `question-artifact:<id>`, so that focus survives a live
update.

- [ ] **Step 5: Extend the browser check**

In `check-document-sandbox.mjs`, make the probe a `design` artifact. Keep every
isolation assertion. Also assert that the dialog is 1440 px wide in a 1600 px
window, that a spec opened next is 860 px wide, and that nothing scrolls
sideways in the app at 390 px. Give the probe a session question whose title
contains the page path. Assert that its "Open design" button opens the page,
that closing returns focus to that button, and that a question without the path
has no such button.

- [ ] **Step 6: Run the checks and commit**

Run:
`npm run check:types && npm run lint:ts && node --test "src/web/*.test.ts" && npm run test:web`

Expected: PASS. Commit `feat(web): open the design page of an issue`.

### Task 4: List the page in the approval question

**Files:**

- Modify: `src/console/planning-dialog-facts.ts`,
  `src/console/planning-dialog.ts`
- Test: `src/console/planning-dialog-facts.test.ts`,
  `src/console/planning-dialog.test.ts`

**Interfaces:**

- Consumes: `designPagePath` from Task 3.
- Produces: `PlanningDialogFacts.designPath?: string | undefined`.

- [ ] **Step 1: Write the failing tests**

- Facts: a worktree with the spec and its page gives the page's path as
  `designPath`. Without the page, `designPath` is `undefined`. A spec that links
  only design pages has no `mockupPath`.
- Dialog: with `designPath`, the title includes
  `"  Design   docs/specs/polls-design-page.html\n  Spec     docs/specs/polls-design.md"`.

- [ ] **Step 2: Run them and see them fail**

Run: `node --test "src/console/planning-dialog*.test.ts"`

Expected: FAIL. `designPath` is missing.

- [ ] **Step 3: Implement**

Set `designPath` when the file exists in the worktree. Add `design-page` to the
names that `linkedMockup` skips. Print the line directly above Spec.

- [ ] **Step 4: Run the tests and commit**

Run: `node --test "src/console/planning-*.test.ts"`

Expected: PASS. Commit `feat(console): list the design page for approval`.

### Task 5: Remove the spec explainer opt-in

**Files:**

- Delete: `src/kernel/spec-explainer.ts`, `src/kernel/spec-explainer.test.ts`,
  `src/console/spec-explainer-question.test.ts`
- Modify: `src/config/config.ts`, `src/kernel/labels.ts`,
  `src/kernel/envelope.ts`, `src/kernel/run-envelope.md`,
  `src/kernel/interactive-loop.ts`, `src/console/tools.ts`,
  `workflow-scripts/lib/issue.sh` (comment only),
  `skills/patchmill-label/SKILL.md`, `README.md`, and the site pages
  `getting-started/configuration.md`, `reference/configuration-example.md`, and
  `reference/workflow-labels.md`
- Test: `src/config/config.test.ts`; `envelope`, `phase-prompt`, `labels`,
  `label-workflow`, and `triage` tests in `src/kernel`; `extension` and
  `web-session-extension` tests in `src/console`; `labels`, `release`, and
  `status` tests in `src/cli/commands`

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
type errors to the callers. Delete the tests that only cover the opt-in. In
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
note. Fixtures in `scripts/workflow-scripts-label.test.mjs` can keep the name,
because `has-label` accepts any label.

- [ ] **Step 6: Commit** `feat(planning): remove the spec explainer opt-in`

### Task 6: Verify the whole change

- [ ] **Step 1:** Run
      `npm run lint && npm test && npm run test:web && npm run skills:check && npm run build`.
      Expected: PASS.
- [ ] **Step 2:** In `patchmill serve`, open issue #523. Its Explainer button
      must still open the old page.
- [ ] **Step 3:** Check each acceptance criterion in the spec against the
      result, and report any that is not met.
- [ ] **Step 4:** Compare this feature's design page with the finished diff. If
      the build changed the design, update the page's data and build it with
      `--approved`, using the page as it was approved.
