# Optional system design page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the sibling `executing-plans`
> skill to implement this plan inline, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Planning makes a system design page only when a label or the
maintainer asks for it.

**Architecture:** The kernel computes a request from the issue labels, the run
mode, and the `specPath` fact, and states it in the Planning envelope. A console
tool asks the maintainer. The skills hold the rules for the page and the review.

**Tech Stack:** TypeScript on Node.js, `node:test`, Markdown skills.

**Spec:**
`docs/specs/2026-12-31-issue-584-make-the-design-page-optional-design.md`. There
is no mockup, and the maintainer waived the system design page.

## Global Constraints

- Label `include-system-design-page`, key `labels.includeSystemDesignPage`,
  color `#1d76db`, description "Planning makes a system design page for this
  issue".
- Use the exact fact, dialog, and answer texts of the spec.
- A retired `labels.specExplainer` is still accepted and dropped.
- Do not change files under `web/`, `src/console/planning-dialog*.ts`, or the
  page format. In `src/web`, change only the page search (Task 4).
- Write skill and documentation text with the `simple-english` skill. Add no
  tests that match this text.
- Do not edit `CHANGELOG.md`. The release tool writes it.
- #566 (`f03506e8`) removed the same mechanism for the spec explainer. Use
  `git show f03506e8^:<path>` as a pattern, not as text to restore.
- After the first implementation, the maintainer changed the name to "system
  design page". This plan uses the new names. That change also edits
  `web/issue.js`, `web/artifacts.js`, `src/console/planning-dialog*.ts` and the
  headings of the page. Pages with the older name `X-design-page.html` must
  still open.

## Review Focus

- A label in another letter case on the issue: still a request (Task 2).
- An interactive session that resumes with a spec: no second question (Task 2).
- A custom label name in the configuration: the envelope uses it (Task 2).
- Esc in the console dialog: no page (Task 3).
- A page that Planning deleted on the plan branch: the web app does not show the
  older page from the spec branch (Task 4).
- A host that has `Include-System-Design-Page`: setup does not try to create a
  duplicate, which the host would refuse (Task 1).

---

### Task 1: Label and configuration

**Files:**

- Modify: `src/config/config.ts`, `src/kernel/labels.ts`,
  `src/kernel/label-workflow.ts` (comment only)
- Test: `src/config/config.test.ts`, `src/kernel/labels.test.ts`,
  `src/kernel/label-workflow.test.ts`, `src/kernel/triage.test.ts`,
  `src/cli/commands/labels/main.test.ts`,
  `src/cli/commands/release/main.test.ts`, `src/cli/commands/status/set.test.ts`

**Interfaces:**

- Produces: `LabelsConfig.includeSystemDesignPage: string`

- [ ] **Step 1: Write the failing tests.** In `config.test.ts`:

  ```ts
  test("labels.includeSystemDesignPage has a default, keeps a custom name, and refuses a non-string", () => {
    assert.equal(
      parseConfig({}).labels.includeSystemDesignPage,
      "include-system-design-page",
    );
    assert.equal(
      parseConfig({ labels: { includeSystemDesignPage: "page-please" } }).labels
        .includeSystemDesignPage,
      "page-please",
    );
    assert.throws(
      () => parseConfig({ labels: { includeSystemDesignPage: 3 } }),
      new ConfigError("Invalid type for labels.includeSystemDesignPage"),
    );
  });

  // A shared name would ask for a page on every issue of a status.
  test("labels.includeSystemDesignPage must differ from the status labels", () => {
    assert.throws(
      () => parseConfig({ labels: { includeSystemDesignPage: "Agent-Ready" } }),
      /Workflow labels must be distinct: labels\.ready and labels\.includeSystemDesignPage/,
    );
  });
  ```

  In `labels.test.ts`, add `includeSystemDesignPage: "with-page"` to `labels`
  and `"with-page"` at the end of `names` and of the expected created names.
  Change the catalog test to ten roles, and the stored count from 11 to 12. Add
  a test that `missingLabels` returns `[]` for the default catalog with
  `Include-System-Design-Page` in place of `include-system-design-page`. In
  `label-workflow.test.ts`, add `include-system-design-page` to the labels that
  `setStatus` keeps, and name the test "setStatus keeps the approval and system
  design page labels". Add `include-system-design-page` after
  `skip-plan-approval` in the label lists of the other four test files, and
  change the created count in `triage.test.ts` from 8 to 9.

- [ ] **Step 2: Run the tests.**

  Run: `node --test src/config/config.test.ts src/kernel/labels.test.ts`

  Expected: FAIL, because the key is unknown and the label is not in the
  catalog.

- [ ] **Step 3: Implement.** Add the key after `skipPlanApproval` in the type,
      `DEFAULT_CONFIG`, and `schema`. Comment on the type: "The opt-in label for
      a system design page at Planning: a human sets it. Not a status." Add the
      catalog entry last. In `missingLabels`, add the name to the set that
      ignores letter case, and rename the set from `approval` to `humanLabels`.
      Update its comment and the comments in `parseConfig` and `setStatus` that
      name only approval labels.

- [ ] **Step 4: Run the seven test files with `node --test`.** Expected: PASS.

- [ ] **Step 5: Commit** as `feat(config): add the system design page label`.

### Task 2: Request rule and envelope fact

**Files:**

- Modify: `src/kernel/system-design-page.ts`, `src/kernel/envelope.ts`,
  `src/kernel/run-envelope.md`, `src/kernel/interactive-loop.ts`
- Test: create `src/kernel/system-design-page.test.ts`. Modify
  `src/kernel/envelope.test.ts` and `src/kernel/phase-prompt.test.ts`

**Interfaces:**

- Consumes: `config.labels.includeSystemDesignPage` from Task 1
- Produces, in `system-design-page.ts`:

  ```ts
  /** The System design page fact line of a Planning session, or "" for another phase. */
  export function systemDesignPageFact(input: {
    phase: Phase;
    interactive: boolean;
    /** Whether the issue had a spec when the session started. */
    specExists: boolean;
    issueLabels: readonly string[];
    /** `labels.includeSystemDesignPage`. */
    label: string;
  }): string;
  ```

- Produces: `RunEnvelopeInput.systemDesignPageLabel?: string`. Absent means no
  fact.

- [ ] **Step 1: Write the failing tests.** In `system-design-page.test.ts`,
      define the three full lines from the spec as `LABEL`, `ASK`, and `NONE`,
      each with a leading `\n`. Use one table test:

  | phase            | interactive | specExists | issue labels                     | result  |
  | ---------------- | ----------- | ---------- | -------------------------------- | ------- |
  | `planning`       | true        | false      | `["include-system-design-page"]` | `LABEL` |
  | `planning`       | false       | false      | `["Include-System-Design-Page"]` | `LABEL` |
  | `planning`       | false       | true       | `["include-system-design-page"]` | `LABEL` |
  | `planning`       | true        | false      | `["bug"]`                        | `ASK`   |
  | `planning`       | true        | true       | `["bug"]`                        | `NONE`  |
  | `planning`       | false       | false      | `["bug"]`                        | `NONE`  |
  | `implementation` | true        | false      | `["include-system-design-page"]` | `""`    |

  In `envelope.test.ts`, add two tests with
  `systemDesignPageLabel: "include-system-design-page"`. The first renders
  interactive planning without a spec and asserts
  `/\n- Gate: [^\n]*\n- System design page: after you draft the spec/`. It then
  sets `facts.specPath` and asserts `/\n- System design page: not requested\./`.
  The second asserts that a labelled implementation envelope equals the envelope
  without `systemDesignPageLabel`.

  In `phase-prompt.test.ts`, give `prepare` an optional third parameter
  `{ labels?: string[]; includeSystemDesignPage?: string }`. Assert that the
  issue label `page-please` with the same configured name gives
  `/\n- System design page: the issue has the \`page-please\` label\. Make a
  page/`.

- [ ] **Step 2: Run the three files with `node --test`.** Expected: FAIL,
      because `systemDesignPageFact` does not exist.

- [ ] **Step 3: Implement.** Put `{{systemDesignPage}}` directly after
      `{{handoff}}` in `run-envelope.md`. In `renderRunEnvelope`, set it to `""`
      without `systemDesignPageLabel`, and otherwise to `systemDesignPageFact`,
      with `specExists: facts.specPath !== undefined`. In `preparePhasePrompt`,
      pass `systemDesignPageLabel: config.labels.includeSystemDesignPage`. The
      fixtures `envelope-planning.txt` and `envelope-implementation.txt` do not
      change.

- [ ] **Step 4: Run the three files again.** Expected: PASS.

- [ ] **Step 5: Commit** as
      `feat(kernel): state the system design page request in the envelope`.

### Task 3: Question tool

**Files:**

- Modify: `src/console/tools.ts`, `src/console/controller.ts`
- Test: create `src/console/system-design-page-question.test.ts`. Modify
  `src/console/extension.test.ts`

**Interfaces:**

- Consumes: `ConsoleController.withDialogWait`
- Produces: `ConsoleController.planningIssue(): number | undefined`, which
  returns `this.planning.launch?.planningReview?.issue.number`
- Produces, in `tools.ts`: tool `patchmill_ask_system_design_page` and the
  constants `SYSTEM_DESIGN_PAGE_MESSAGE`, `SYSTEM_DESIGN_PAGE_YES`,
  `SYSTEM_DESIGN_PAGE_NO`, and `SYSTEM_DESIGN_PAGE_NOT_PLANNING`

- [ ] **Step 1: Write the failing tests.** Take the setup of
      `git show f03506e8^:src/console/spec-explainer-question.test.ts`. Test
      names and assertions:
  - "the question maps Yes and No": with a Planning launch for issue 6,
    `confirm` returning `true` gives `SYSTEM_DESIGN_PAGE_YES`, and `false` gives
    `SYSTEM_DESIGN_PAGE_NO`. Each call opens one dialog with the title "Make a
    system design page for issue #6?", `SYSTEM_DESIGN_PAGE_MESSAGE`, and
    `{ blockedKind: "question" }`. Also match the two answers with
    `/wants a system design page/` and `/does not want a system design page/`,
    so that a swap of the texts fails.
  - "without a Planning launch the question shows no dialog": the result is
    `SYSTEM_DESIGN_PAGE_NOT_PLANNING`, and no dialog opened.

  In `extension.test.ts`, change the tool count from 7 to 8. In "extension wires
  dialog waits…", call the tool during planning. Assert that a wait with
  `kind: "dialog"` and `reason: "System design page?"` opened, and that no wait
  stays open.

- [ ] **Step 2: Run both files with `node --test`.** Expected: FAIL, because the
      tool does not exist.

- [ ] **Step 3: Implement.** Label: "Ask about a system design page".
      Description: "Ask the maintainer whether Planning makes a system design
      page for the spec. Call it only when the envelope's System design page
      fact says to ask." Wrap `ctx.ui.confirm` in
      `withDialogWait("System design page?", …)`. `confirm` returns `false` for
      No, Esc, and a closed dialog.

- [ ] **Step 4: Run both files, and
      `src/console/web-session-extension.test.ts`.** Expected: PASS.

- [ ] **Step 5: Commit** as
      `feat(console): ask whether to make a system design page`.

### Task 4: Deleted page in the web app

**Files:**

- Modify: `src/web/issue-documents.ts`
- Test: `src/web/issue-documents.test.ts`

**Interfaces:**

- Consumes: nothing from earlier tasks. The interface of
  `createIssueDocumentReader` does not change.

- [ ] **Step 1: Change the tests.** In "the plan's branch decides the version of
      the system design page", expect no `design` artifact in both branch orders
      after the `Remove` commit. Add the test "a plan branch that never had the
      page uses the spec's branch": commit the spec on the spec branch, create
      the plan branch there and commit the plan, then commit the page on the
      spec branch. Assert that both branch orders give the page from the spec
      branch.

- [ ] **Step 2: Run `node --test src/web/issue-documents.test.ts`.** Expected:
      the changed test FAILS, because the reader returns the page `v1`. The new
      test passes already. It protects the fallback.

- [ ] **Step 3: Implement.** In the loop that finds the system design page,
      collect each searched ref that has no page. When a later ref has the page,
      first run
      `git(["log", "-1", "--diff-filter=D", "--format=%H", ref.commit, "--", path])`
      for each collected ref. If one prints a commit, stop without a page. Do
      not run `git log` when no ref has the page, because that is now the normal
      case. Update the comment above the loop.

- [ ] **Step 4: Run the file again.** Expected: PASS.

- [ ] **Step 5: Commit** as
      `fix(web): do not show a system design page that Planning deleted`.

### Task 5: Skills

**Files:**

- Modify: `skills/patchmill-planning/SKILL.md`,
  `skills/patchmill-planning/planning-review.md`,
  `skills/patchmill-plan/SKILL.md`, `skills/patchmill-label/SKILL.md`,
  `skills/patchmill-system-design-page/SKILL.md`
- Sync: `.patchmill/skills`

- [ ] **Step 1: Replace the System design page section of `patchmill-planning`**
      with this text:

  ```markdown
  ## System design page

  A system design page is one HTML page beside the spec. It is a guide to the
  design that helps a developer to read the spec, the plan, and the code. It is
  optional. For a spec `X-design.md`, the page is `X-system-design-page.html`.
  The first rule that applies decides:

  1. **The page exists.** Keep it correct, with or without a request.
  2. **A page is requested.** The envelope's System design page fact names the
     label, or the maintainer asks for a page in the chat. Make one.
  3. **The fact says to ask.** After you draft the spec, call
     `patchmill_ask_system_design_page` once. Make a page only when the answer
     is yes. Do not ask again when you revise the spec.
  4. **Otherwise,** make no page. Do not read the system design page skill or
     its references.

  A missing page is not a blocker, a finding, or a reason for `needs-input`.

  To make or update a page, read `../patchmill-system-design-page/SKILL.md` and
  follow it:

  - **With the spec.** Build the page after you draft or materially revise the
    spec, and before self-review. Link it once under `## Companion artifacts`.
  - **With the plan.** After you draft the plan, compare it with the page. If
    the plan adds to or settles the system design, update the page. If the page
    was approved before, give the approved page with `--approved` on the first
    build after that approval. Later builds remember it. If an approved spec has
    no page and one is requested, build it without `--approved`. Do not edit an
    approved spec for the page, not even to add a link.
  - **Failure.** The skill can be missing, a build or an update can fail, or the
    Time limit warning can come before the page is ready. Then delete the page.
    Remove its link from a spec that is not approved, and leave an approved spec
    unchanged. Continue without the page, and give the reason in the summary.

  The page does not replace a UI mockup. Do not add a `## Visual explanation`
  section to a spec or plan.
  ```

- [ ] **Step 2: Change the other parts of `patchmill-planning`:**
  - Required siblings: remove the system design page sentence from the required
    list. Add: "`../patchmill-system-design-page/SKILL.md` is a conditional
    sibling. Read it only when the System design page section says so. If it is
    missing, that is not a missing prerequisite."
  - Implementation plan: move the **Conflicts** rule here as a paragraph,
    unchanged. Say "the system design page if there is one" in both places that
    name the page as an input.
  - Running a review: supply "the system design page, or the statement that
    there is none".
  - Review record: the entry is "The state of the system design page: its Git
    object hash from `git hash-object <page>`, or `none`." Keep the sentence
    about which record holds it.
  - Replace the two paragraphs from "The system design page must exist at every
    review boundary" through the exception with: "One record must hold the
    current state of the system design page: the plan's record, or the spec's
    record when no plan exists. A record without an entry counts as `none`. If
    the recorded state differs from the actual state, that record is not
    current. A page that is added, edited, or deleted after a review therefore
    stops the boundary. If the page was deleted by mistake, restore it from Git.
    When a plan exists, the state in the spec's record does not count."
  - Final result: "If the spec has a system design page, name its path in the
    summary."

- [ ] **Step 3: Change `planning-review.md`.** Start the System design page
      section with: "The page is optional. If the spec has none, skip this
      section. A missing page is not a finding. If a page exists beside the spec
      and the planner did not supply it, report that as a blocker. The page is a
      guide that helps a developer to read the spec, the plan, and the code, so
      an error there is as serious as an error in the spec." Keep the checks.
      Change the last rule to "A wrong entry or a missing material change is a
      blocker."

- [ ] **Step 4: Change the other three skills:**
  - `patchmill-plan`: "Apply the sibling planning skill's System design page
    section before review. There is no envelope here, so decide the request
    yourself. If the issue has the configured `labels.includeSystemDesignPage`
    label (default `include-system-design-page`), without letter case, a page is
    requested. Otherwise, ask the maintainer once in the chat when you write a
    new spec. Do not use `patchmill_ask_system_design_page`, which works only in
    a kernel Planning session. A page is a local document, not publication
    authority." In Handoff, write "the system design page path if there is one".
  - `patchmill-label`: apply requests for "the four approval labels and
    `labels.includeSystemDesignPage`".
  - `patchmill-system-design-page`: description "Use when Planning makes or
    updates the system design page of an issue, a guide that helps a developer
    to read the spec, the plan, and the code". Open the body with: "This page is
    a guide to the design. A developer opens it in a browser, and it helps them
    to read the spec, the plan, and the code. Show what the issue changes, and
    nothing else." Keep the last sentence of that paragraph. Change the start of
    the `--approved` paragraph to: "If the system design was already approved
    with a page, add `--approved <file>` to the first build after the approval.
    Leave it out for the first page of an approved spec."

- [ ] **Step 5: Sync and check.**

  Run: `npm ci && npm run skills:sync && npm run skills:check`

  Expected: the check passes. Then run
  `rg -n "[Ee]very issue|without the spec" skills .patchmill/skills`. No hit is
  about the system design page.

- [ ] **Step 6: Commit** `skills` and `.patchmill/skills` as
      `feat(planning): make the system design page optional`.

### Task 6: Documentation

**Files:**

- Modify: `README.md`, and under `site/src/content/docs/`:
  `guides/skills-configuration.md`, `reference/skills-workflow.md`,
  `reference/workflow-labels.md`, `reference/configuration-example.md`,
  `getting-started/configuration.md`

- [ ] **Step 1: Add the key**
      `"includeSystemDesignPage": "include-system-design-page"` after
      `skipPlanApproval` in the three full configuration examples: `README.md`,
      `configuration-example.md`, and `getting-started/configuration.md`.

- [ ] **Step 2: Add "## Opt-in label" to `workflow-labels.md`,** before "##
      Approval labels". Give a table row for `include-system-design-page`
      (`labels.includeSystemDesignPage`), set and removed by a human. State what
      the label does in each run mode, what happens without it, that the match
      ignores letter case, and that Patchmill never removes it. State that
      `patchmill labels setup` and the kernel create it in the `labels` mode,
      and that a human creates it by hand on the host in the `local` and
      `control-plane` modes. Link to
      `/guides/skills-configuration/#system-design-page`.

- [ ] **Step 3: Change `README.md`.** Add a short paragraph about the label
      before the approval labels paragraph. In "Local state mode", say that
      Patchmill reads "the approval labels and the `include-system-design-page`
      label", which you create by hand.

- [ ] **Step 4: Change the System design page section of
      `skills-configuration.md`.** Open with: "A system design page is an
      optional guide to the design of one issue. A developer opens it in a
      browser, and it helps them to read the spec, the plan, and the code." Add
      a list of when Planning makes a page: with the label, after a Yes in an
      interactive run, and never in an unattended run without the label. Replace
      the `needs-input` failure text with the failure rule of the spec. Say that
      an existing page stays correct, and that the web app shows **System
      design** only when a page exists.

- [ ] **Step 5: Change the Planning diagram of `skills-workflow.md`.** Put a
      decision node "System design page wanted?" before the build step and
      "System design page exists?" before the update step. The "no" edges go to
      the next step.

- [ ] **Step 6: Check.** Run `npm run lint`, and
      `rg -n "without the spec, the plan" site skills GLOSSARY.md README.md`.

  Expected: lint passes, and there is no hit.

- [ ] **Step 7: Commit** as `docs: describe the optional system design page`.

### Task 7: Full verification

- [ ] **Step 1:** Run `npm test`, `npm run lint`, `npm run build`,
      `npm run skills:check`, and `npm run test:web`. Expected: all pass. If the
      machine has no Chromium for `test:web`, report it as skipped.
- [ ] **Step 2:** Run `git diff --stat origin/main`. Make sure that the changes
      under `web/` are only the name change that Global Constraints lists, with
      no change of layout or style. Make sure that no existing system design
      page and no dependency file changed. A Nix build is then not necessary.

## Planning review

### Combined review

- **Scope:** the specification and the implementation plan together, with
  `docs/specs/2026-12-31-issue-584-make-the-design-page-optional-design.md`.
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
