# Per-issue spec and plan approval Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use sibling `executing-plans` to
> implement this plan task-by-task, inline. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** Labels on an issue require or skip spec and plan approval, and the
issue shows which decision applied.

**Architecture:** A new pure module, `src/kernel/approval.ts`, owns the decision
order and all reason text. `planningWorkspace` applies the decision and keeps it
for a stage that already started. `run-once` adds the reason lines to the
published summary in one place.

**Tech Stack:** TypeScript on Node, `node:test`, the existing Git and host
fixtures.

**Spec:**
[design](../specs/2026-12-26-issue-336-decide-spec-and-plan-approval-per-issue-instead-design.md)

**Plan inputs:** the spec, its inline diagram, and its linked spec explainer.

## Global Constraints

- Label keys and defaults: `requireSpecApproval` = `require-spec-approval`,
  `skipSpecApproval` = `skip-spec-approval`, `requirePlanApproval` =
  `require-plan-approval`, `skipPlanApproval` = `skip-plan-approval`.
- Order for each stage: `require` label, then `skip` label, then configuration.
- Label matches ignore letter case. Patchmill never removes these labels.
- A label never grants approval.
- An issue without these labels keeps today's gates, except for the kept gate
  that the spec describes.
- Do not post issue comments or change labels on #336 or the engine issues.

## Review Focus

- A `require` label is removed while its planning pull request is open: the pull
  request keeps its gate (Task 2).
- `require-spec-approval` is added while a plan pull request with both documents
  is open: no second spec (Task 2).
- A label on the host has another letter case: it still counts (Task 1).
- A `skip` label is added after chat approval put the spec on the Issue branch:
  the plan stays on that branch (Task 2).
- A `skip` label is added after the spec pull request merged and its branch was
  deleted: a stale spec on the Issue branch still stops the run (Task 2).
- A label changes during a session: the result is checked against the stage that
  the session had, with its own reason (Task 2).

## File structure

| File                                                       | Responsibility                                    |
| ---------------------------------------------------------- | ------------------------------------------------- |
| `src/config/config.ts`, `src/kernel/labels.ts`             | Four label keys, their schema and catalog entries |
| `src/kernel/approval.ts` (new)                             | Decision order and reason text                    |
| `src/kernel/planning-workspace.ts`, `src/kernel/facts.ts`  | Apply the decision; keep it for a started stage   |
| `src/kernel/run-once.ts`, `src/kernel/interactive-loop.ts` | Show the reason                                   |
| `skills/patchmill-label`, `skills/patchmill-plan`, docs    | Describe the labels                               |

### Task 1: Labels and the decision module

**Files:**

- Create: `src/kernel/approval.ts`, `src/kernel/approval.test.ts`
- Modify: `src/config/config.ts`, `src/kernel/labels.ts`,
  `src/cli/commands/doctor/checks.ts`
- Test: `src/config/config.test.ts`, `src/kernel/labels.test.ts`,
  `src/kernel/label-workflow.test.ts`, `src/kernel/triage.test.ts`,
  `src/cli/commands/{labels,release}/main.test.ts`,
  `src/cli/commands/status/set.test.ts`,
  `src/cli/commands/doctor/checks.test.ts`

**Interfaces:**

- Consumes: `LabelsConfig` and `PatchmillConfig` from `src/config/config.ts`,
  `ArtifactKind` from `src/kernel/names.ts`.
- Produces, in `src/kernel/labels.ts`:
  `missingLabels(labels: LabelsConfig, inventory: readonly string[]): LabelDefinition[]`,
  in catalog order.
- Produces, in `src/kernel/approval.ts`:

```ts
export type Approval = {
  required: boolean;
  /** Text after "Spec approval: ", without a final period. */
  reason: string;
  /** The label that decided, or undefined for the repository default. */
  label?: string;
};
export type Approvals = Record<ArtifactKind, Approval>;

export function chooseApprovals(input: {
  issueLabels: readonly string[];
  labels: LabelsConfig;
  workflow: Pick<PatchmillConfig["workflow"], "specApproval" | "planApproval">;
}): Approvals;
/** A skipped stage that already started: required again. Without a branch, its
 * planning pull request is still open. */
export function keepGate(approval: Approval, branch?: string): Approval;
/** A required Spec gate that the plan branch already covers: not required. */
export function carriedByPlan(approval: Approval): Approval;
/** The stage is complete: adds the suffix for a merged PR or a pushed document. */
export function completed(
  approval: Approval,
  how: "merged" | "written",
): Approval;
export function approvalLine(stage: ArtifactKind, approvals: Approvals): string;
/** Both lines, joined by "\n". */
export function approvalLines(approvals: Approvals): string;
```

- [ ] **Step 1: Write the failing tests in `approval.test.ts`.** Use one table
      over `chooseApprovals`, with the configuration off and on:

| Issue labels                                  | Configuration | `required` | `reason`                                                                                   |
| --------------------------------------------- | ------------- | ---------- | ------------------------------------------------------------------------------------------ |
| none                                          | off           | false      | `skipped, repository default`                                                              |
| none                                          | on            | true       | `required, repository default`                                                             |
| `require-spec-approval`                       | off           | true       | ``required by label `require-spec-approval` ``                                             |
| `Skip-Spec-Approval`                          | on            | false      | ``skipped by label `skip-spec-approval` ``                                                 |
| `require-spec-approval`, `skip-spec-approval` | off           | true       | ``required by label `require-spec-approval`, which wins over label `skip-spec-approval` `` |

The reasons have no space before the closing quote. Assert in each row that the
plan approval equals its configuration default. Repeat the two single-label rows
for the plan labels. Add one test for the other functions:

```ts
assert.equal(
  keepGate(skippedByLabel, "agent/issue-9-x--spec").reason,
  "required, because its planning branch `agent/issue-9-x--spec` already exists; label `skip-spec-approval` does not apply",
);
assert.equal(
  keepGate(skippedByDefault, "agent/issue-9-x--spec").reason,
  "required, because its planning branch `agent/issue-9-x--spec` already exists",
);
assert.equal(
  keepGate(skippedByLabel).reason,
  "required, because its planning pull request is still open; label `skip-spec-approval` does not apply",
);
assert.deepEqual(carriedByPlan(requiredByLabel), {
  required: false,
  label: "require-spec-approval",
  reason:
    "no separate gate, because the plan branch already has the spec; label `require-spec-approval` does not apply",
});
assert.equal(
  completed(requiredByLabel, "written").reason,
  "required by label `require-spec-approval`; the document is already on the issue branch",
);
assert.equal(
  completed(skippedByLabel, "merged").reason,
  "skipped by label `skip-spec-approval`; its planning pull request merged",
);
assert.equal(
  approvalLines({ spec: skippedByDefault, plan: requiredPlan }),
  "Spec approval: skipped, repository default.\nPlan approval: required by label `require-plan-approval`.",
);
```

- [ ] **Step 2: Write the failing configuration and catalog tests.** In
      `config.test.ts`: the four defaults, one custom name, a non-string value
      (`Invalid type for labels.skipPlanApproval`), and equal `require` and
      `skip` names (`Workflow labels must be distinct`). In `labels.test.ts`:
      the catalog has ten roles. In `label-workflow.test.ts`: `setStatus` keeps
      all four labels on the issue. In `labels.test.ts` and `checks.test.ts`: a
      host with `Skip-Spec-Approval` misses no label, `ensureLabels` does not
      create it again, and a status label with another letter case is still
      missing, as today. Update the label lists in the other listed tests.
- [ ] **Step 3: Run**
      `node --test src/kernel/approval.test.ts src/config/config.test.ts src/kernel/labels.test.ts`.
      Expected: FAIL, because the module and the keys do not exist.
- [ ] **Step 4: Implement.** Write the functions of `approval.ts` as the
      interface and the tests define them. Add `missingLabels`: it compares the
      four approval labels without letter case and all other labels exactly. Use
      it in `ensureLabels` and in the doctor check. `ensureLabels` must still
      create one label when two roles share a name. Add the four keys to
      `LabelsConfig`, `DEFAULT_CONFIG.labels` and `schema`, after
      `specExplainer`. Add catalog entries in the same order:

| Label key             | Color     | Description                              |
| --------------------- | --------- | ---------------------------------------- |
| `requireSpecApproval` | `#d93f0b` | Spec approval is required for this issue |
| `skipSpecApproval`    | `#c5def5` | Spec approval is skipped for this issue  |
| `requirePlanApproval` | `#d93f0b` | Plan approval is required for this issue |
| `skipPlanApproval`    | `#c5def5` | Plan approval is skipped for this issue  |

- [ ] **Step 5: Run** the tests of all files in this task, and
      `npm run check:types`. Expected: PASS.
- [ ] **Step 6: Commit** as
      `feat(config): add labels that choose spec and plan approval`.

### Task 2: Apply the choice in the planning workspace

**Files:**

- Modify: `src/kernel/planning-workspace.ts`, `src/kernel/facts.ts`
- Test: `src/kernel/planning-gates.test.ts`, `src/kernel/chat-approval.test.ts`,
  `src/kernel/facts.test.ts`, `src/host/forgejo-tea.test.ts`, and each test that
  builds a `Facts` value

**Interfaces:**

- Consumes: Task 1.
- Produces: `planningWorkspace` input gets `labels: LabelsConfig`.
  `PlanningWorkspace` and `Facts` get `approvals: Approvals`. The `selected`
  input of `planningWorkspace` and `collectFacts` becomes
  `Pick<Facts, "stage" | "branch"> & { approvals?: Approvals }`. When it has
  approvals, the result keeps them; otherwise the result has the plain choice.

- [ ] **Step 1: Write failing run tests in `planning-gates.test.ts`.** Add a
      helper that adds or removes labels of issue 9 through `c.mutate`. Use the
      `planning`, `implement`, `merge` and `count` helpers.

| Test name                                                               | Assertion                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `labels choose spec only, plan only, both, or neither`                  | For each combination, with the opposite configuration: the pull request heads before implementation are `[spec]`, `[plan]`, `[spec, plan]`, or `[]`                                                                       |
| `a plan label added during the spec gate applies to the plan stage`     | Configuration off, `require-spec-approval`; add `require-plan-approval` before the spec merge; the next pull request head is `planBranch`                                                                                 |
| `a late skip label keeps the open spec PR at its gate`                  | Configuration on; add `skip-spec-approval` after the first run; run issue 9: `stopped`, `in-progress`, `count` is 1, one pull request                                                                                     |
| `a removed require label keeps the open spec PR at its gate`            | Configuration off; same assertions                                                                                                                                                                                        |
| `a skip label applies after the PR is closed and its branch is deleted` | Configuration on; the next run plans on the Issue branch                                                                                                                                                                  |
| `a late spec label does not restart a spec in the plan PR`              | Configuration: plan on; add `require-spec-approval` after the plan pull request opens; run issue 9: `count` is 1, one pull request; after the merge, implementation runs                                                  |
| `a late plan label does not reopen a plan on the issue branch`          | Seed both documents on `branch`; add `require-plan-approval`; the run implements                                                                                                                                          |
| `a late skip label keeps the merged document check`                     | Configuration: spec on. The spec merged, `specBranch` is deleted, and `branch` has an older spec, as in the test "a stale later branch". Add `skip-spec-approval`: `stopped`, `needs-info`, the comment asks to reconcile |
| `both reasons are correct when the spec stage stops first`              | Configuration: spec on, plan off, with a remote plan branch and `skip-plan-approval`. `collectFacts` gives stage `spec`, and the plan reason names the kept plan branch                                                   |
| `a gate that the configuration turns off finishes`                      | No labels. Turn the spec gate off after the spec pull request opens: `stopped`, `in-progress`, `count` is 1                                                                                                               |

In `chat-approval.test.ts`, extend the restart table: with the spec gate
required by configuration, a pushed spec on the Issue branch, a remote spec
branch, and `skip-spec-approval`, the stage is `plan` on `branch`. Add one case:
a pushed spec on the Issue branch and an open plan pull request give stage
`plan` on `planBranch` with that pull request. Add the same case with
`skip-plan-approval` and a closed plan pull request: `derivePhase` stops with
`needsInfo`. In `planning-gates.test.ts`, a `skip-spec-approval` label and an
open spec pull request without a remote branch keep the gate, with the open pull
request reason. In `facts.test.ts`, assert that `collectFacts` with selected
approvals returns those approvals after the issue labels change.

- [ ] **Step 2: Run** `node --test src/kernel/planning-gates.test.ts`. Expected:
      FAIL, because labels have no effect.
- [ ] **Step 3: Implement the stage loops.** The first loop settles both
      choices. The second loop selects the stage. The rest of the function
      stays:

```ts
const approvals =
  selected?.approvals ??
  chooseApprovals({ issueLabels: issue.labels, labels, workflow });
// The existing early return for `selected` stays here, before the loops.
const passed = (pr?: PullRequest) =>
  pr?.state === "merged" && !wrongTarget(pr, baseBranch);
const written = input.implementationArtifacts ?? {};
const found: Partial<Record<ArtifactKind, StageBranch>> = {};
const kept = new Set<ArtifactKind>();
for (const stage of ["spec", "plan"] as const) {
  const [own] = planningBranches(stage);
  const choice = approvals[stage];
  // Off by configuration and never started: no host request, as today.
  if (!choice.required && choice.label === undefined && own === undefined)
    continue;
  const at = await stageBranch(stage);
  found[stage] = at;
  if (passed(at.pullRequest)) {
    approvals[stage] = completed(choice, "merged");
  } else if (written[stage]) {
    if (choice.required) approvals[stage] = completed(choice, "written");
  } else if (
    !choice.required &&
    (own !== undefined || at.pullRequest?.state === "open")
  ) {
    approvals[stage] = keepGate(choice, own);
    kept.add(stage);
  }
}
for (const stage of ["spec", "plan"] as const) {
  const at = found[stage];
  if (at === undefined) continue;
  const [own] = planningBranches(stage);
  const choice = approvals[stage];
  if (passed(at.pullRequest)) {
    if (choice.required || choice.label !== undefined) merged.push(stage);
    continue;
  }
  if (written[stage]) {
    if (choice.required || own !== undefined) chatApproved = true;
    continue;
  }
  if (!choice.required) continue;
  if (
    stage === "spec" &&
    choice.label !== undefined &&
    own === undefined &&
    at.pullRequest === undefined &&
    (await planCarriesSpec())
  ) {
    approvals.spec = carriedByPlan(choice);
    continue;
  }
  const waits =
    at.pullRequest?.state === "open" ||
    (at.pullRequest !== undefined && kept.has(stage));
  return chatApproved && !waits
    ? workspace(stage, implementation[0]!)
    : workspace(stage, at.branch, at.pullRequest);
}
```

`planCarriesSpec(): Promise<boolean>` is true when a remote plan branch exists,
or when `(found.plan ?? (await stageBranch("plan"))).pullRequest` passed. A kept
`spec` gate has its own branch or an open pull request, so it never reaches that
condition. `workspace` puts `approvals` in its result. Move the declaration of
`approvals` above the early return for `selected`, and add `approvals` to the
`Workspace` type in `facts.ts`. `facts.ts` passes `config.labels` and puts
`approvals` in `Facts`.

- [ ] **Step 4: Add `approvals` to the `Facts` fixtures.** Export
      `skippedApprovals: Approvals` (both stages `skipped, repository default`)
      from `test-support/approvals.ts`. `npm run check:types` lists each file.
- [ ] **Step 5: Run** the tests of this task,
      `src/kernel/issue-selection.test.ts`, `src/kernel/runner/*.test.ts` and
      `npm run check:types`. Expected: PASS. The existing gate tests pass with
      no changed assertion.
- [ ] **Step 6: Commit** as
      `feat(run-once): choose the spec and plan gates per issue`.

### Task 3: Show the reason

**Files:**

- Modify: `src/kernel/run-once.ts`, `src/kernel/interactive-loop.ts`
- Test: `src/kernel/run-once-gate-wait.test.ts`,
  `src/kernel/planning-gates.test.ts`, `src/kernel/interactive-waits.test.ts`,
  `src/kernel/local-mode.test.ts`, `src/cli/commands/run-once/main.test.ts`

**Interfaces:**

- Consumes: `facts.approvals`, `approvalLine`, `approvalLines`.
- Produces: no new export.

- [ ] **Step 1: Write failing tests.**
  - A gate stop comment has
    ``Spec approval: required by label `require-spec-approval`.`` on one line.
  - A completed ungated run has `Spec approval: skipped, repository default.`
    and the plan line in its comment.
  - `run-once-gate-wait.test.ts`: after an unchanged wait, add
    `skip-spec-approval`. The next run posts one comment that matches
    `/already exists; label .skip-spec-approval. does not apply/`. The run after
    it posts none.
  - `interactive-waits.test.ts`: the gate message has the line of its own stage
    once.
  - `local-mode.test.ts`: the newest Status change summary has both lines.
  - The dry run output has both lines.
- [ ] **Step 2: Run** these tests. Expected: FAIL on the missing lines.
- [ ] **Step 3: Implement.** In `runOneIssue`, add one closure:
      `publishedSummary(): string` returns `stop.summary`, and adds a blank line
      and `approvalLines(displayFacts.approvals)` when `displayFacts` is set.
      Use it for the `stop` that `publish` sends, for the `gateWaitPublished`
      summary, and for `outcome.summary` of a `stopped` outcome. Pass the same
      `stop.warnings` array, because `publishAttemptStop` adds to it. Paused
      runs, the `progress` record and the terminal summary keep `stop.summary`.
      In the dry run, pass `summary: approvalLines(result.facts.approvals)` to
      `formatRunResult`. In `continueGate`, add
      `approvalLine(facts.stage, facts.approvals)` to the message when the stage
      is not `implementation`.
- [ ] **Step 4: Run**
      `node --test "src/kernel/*.test.ts" "src/console/*.test.ts"`. Expected:
      PASS. Where a test compares a complete published summary, add the lines to
      the expected text.
- [ ] **Step 5: Commit** as
      `feat(run-once): show why an approval applies or is skipped`.

### Task 4: Skills, documentation and final checks

**Files:**

- Modify: `src/kernel/state-tracking-mode.ts`,
  `skills/patchmill-label/SKILL.md`, `skills/patchmill-plan/SKILL.md`,
  `.patchmill/skills` (through the sync), `README.md`,
  `site/src/content/docs/reference/workflow-labels.md`,
  `site/src/content/docs/reference/configuration-example.md`,
  `site/src/content/docs/reference/agent-workflow-lifecycle.md`,
  `site/src/content/docs/getting-started/configuration.md`,
  `site/src/content/docs/using-patchmill/run-once.md`

These are text changes, so inspection and lint verify them, not new tests.

- [ ] **Step 1: Update `patchmill-label`.** In `local` state mode, refuse only
      status labels. Allow `labels.specExplainer` and the four approval labels,
      because Patchmill reads them in each mode.
- [ ] **Step 2: Update `patchmill-plan`.** Before "Inspect required gates", say
      how to find them: the `require` label, then the `skip` label, then
      `workflow.*Approval.required`. Add the four rows of the started-stage
      table in the spec. In `src/kernel/state-tracking-mode.ts`, change "does
      not use labels" to "does not use status labels" in both modes, and update
      the tests and pages that quote it.
- [ ] **Step 3: Update the documentation.** Add an "Approval labels" section to
      `workflow-labels.md` with the four labels, the decision order, the rules
      for a started stage, how to drop a started gate, and the security note:
      each person who can set labels can skip a required approval. Add the four
      keys to the three configuration examples. In the other pages, say that the
      settings are defaults, and link to that section. Correct the statements
      that labels have no effect on gates: labels select a gate, but they do not
      grant approval.
- [ ] **Step 4: Run** `npm ci`, `npm run skills:sync` and
      `npm run skills:check`. Expected: the check exits 0. Commit the
      `.patchmill/skills` changes.
- [ ] **Step 5: Run** `npm run lint` and `npm test`. Expected: both pass. No npm
      dependency changes, so the Nix build is not necessary.
- [ ] **Step 6: Commit** as
      `docs(labels): describe approval labels for one issue`.
- [ ] **Step 7:** In the pull request body, name the four `labels` keys and the
      decision order as inputs for #499, and `require-plan-approval` as the
      input for #556.

## Visual explanation

Each task uses only the results of the tasks before it.

```mermaid
flowchart LR
  T1["Task 1<br/>label keys, approval.ts"] --> T2["Task 2<br/>planning-workspace.ts, facts.approvals"]
  T2 --> T3["Task 3<br/>reason in comments, waits, dry run"]
  T3 --> T4["Task 4<br/>skills, docs, full checks"]
```

## Planning review

### Pass 1: initial

- **Scope:** this plan, together with the specification that it was compared
  with.
- **Reviewer:** `reviewer`, `openai-codex/gpt-6.3-astra`, medium thinking,
  configured model. Base revision `c1fdf3c`.
- **Reviewed body SHA-256:** specification
  `93847c027c1e4a1f169ba38bbea7b0b35aaf86fc71f2f1243fa1072a8a782285`, plan
  `ea047678cdb8c4af49fa114495ddc67731b2fb89a53dd1c4764ea3712c63f283`.
- **Survey:** `approval.ts` is a sound pure module. `planningWorkspace` owns the
  selection, `observe` checks merged documents, and `derivePhase` handles pull
  request stops. No ADR applies.

| Finding                                                                              | Disposition                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| B1: a late `skip` drops the merged document check                                    | Accepted. The check stays when a label is set. A gate that only the configuration turns off gets no new check.                                                                                                                             |
| B2: the loop can ignore an active or invalid planning pull request                   | Accepted for a `skip` label without a remote branch, and for a later stage after chat approval. Rejected for a document of the same stage on the Issue branch: `planningWorkspace` already gives it precedence over a closed pull request. |
| B3: the two reasons can be wrong when the spec stops first                           | Accepted. Two loops settle both stages first.                                                                                                                                                                                              |
| B4: `ensureLabels` compares letter case                                              | Accepted. `missingLabels` ignores it for the approval labels.                                                                                                                                                                              |
| B5: a gate that the configuration turns off can stay on, without labels              | Escalated to the maintainer.                                                                                                                                                                                                               |
| S1–S4: security text, #556 precedence, skill and mode messages, explicit module step | Accepted.                                                                                                                                                                                                                                  |

- **Limits:** no tests, builds or browser sessions. Diagrams read as source.

### Pass 2: confirmation

- **Reviewer:** as in pass 1.
- **Reviewed body SHA-256:** specification
  `d9daadade68c8998999d4fb08269425e7150195fa15e9e3d219ee2b1cfe628f5`, plan
  `cbe818cd15dcffc950de6206dbe670639528bbd296a0885d24f45d73dd492318`.
- **Result:** B1, B3, B4 and S1–S4 resolved. B2 remained for one case: a kept
  plan gate with a closed pull request after chat approval of the spec.
- **Corrections after this pass, not reviewed:** B2 accepted, the kept gate now
  stops with `needs-info`. S5 (declaration order and types) and S6 (reason for
  an open pull request without a branch) accepted.
- **Final body SHA-256:** specification
  `91f2dab0c844fc4231e107f990da10153c39e4dc9fb74035590f6885adbb25b2`, plan
  `fa5284830263926448f100b25aea75685a3f9c0c230ebcba5127cf7b7b81ba9a`.
- **Outcome:** `blocked`. B2 and B5 wait for the maintainer.

### Maintainer ruling

- **B5:** accepted. A gate that the configuration turns off finishes when its
  planning branch is unmerged.
- **B2, S5 and S6:** the maintainer accepted the corrections after pass 2
  without another review.
- **Final body SHA-256:** specification
  `91f2dab0c844fc4231e107f990da10153c39e4dc9fb74035590f6885adbb25b2`, plan
  `fa5284830263926448f100b25aea75685a3f9c0c230ebcba5127cf7b7b81ba9a`. The bodies
  did not change after the ruling.
- **Outcome:** `ready`.
