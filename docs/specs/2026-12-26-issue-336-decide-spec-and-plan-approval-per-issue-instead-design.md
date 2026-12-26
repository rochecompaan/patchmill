# Decide spec and plan approval per issue

Issue: [#336](https://github.com/rochecompaan/patchmill/issues/336)

## Intent

Today `workflow.specApproval.required` and `workflow.planApproval.required`
apply to every issue in the repository. A maintainer must slow down small work
with approvals, or skip approvals on work that needs them.

After this change, a label on the issue can require or skip each approval. An
issue without such a label follows the repository configuration, as today.

## Agreed scope

The maintainer accepted these decisions in the planning conversation:

- **Four labels.** Each stage has a `require` label and a `skip` label. The
  names are configurable.
- **Require wins.** If an issue has both labels of one stage, approval is
  required, and the comment says so.
- **A started stage keeps its decision.** A late `skip` label does not abandon a
  planning pull request. A late `require` label does not reopen a document that
  already exists.
- **Visible reason.** The comments that Patchmill already posts name the
  decision and its source. In the `local` and `control-plane` modes, the reason
  goes into the Status change instead.
- **Skip can override the repository.** Each person who can label issues can
  skip an approval that the configuration requires.
- **Interactive review stays.** An Interactive Issue run still asks the
  maintainer to review the documents. Only the planning pull request gate goes.
- **Ready for the workflow engine.** The design must fit the engine of #337.

## Current behavior

- `planningWorkspace` in `src/kernel/planning-workspace.ts` is the only reader
  of the two settings. It checks the spec stage, then the plan stage, and
  returns the first required stage that is not complete.
- A required stage is complete when its planning pull request merged into the
  base, or when its document is on the pushed Issue branch.
- `runOneIssue` in `src/kernel/run-once.ts` reads the issue again before it
  derives each phase. `Issue.labels` has the issue labels in all three state
  tracking modes. In `control-plane` mode the Issue copy can be one poll old.
- After a phase session, `collectFacts` gets the stage and branch that the
  session had, so a change during the session does not move the check.
- `LabelWorkflowState.setStatus` removes only status labels. `ensureLabels`
  creates each missing label of `labelCatalog`. `parseConfig` refuses two equal
  names in `labels`.
- `gateWaitPublished` in `src/kernel/gate-wait.ts` compares the stop summary
  with the previous `result.json`. An unchanged gate wait is not posted again.
- If a gate is turned off while its planning pull request is open, Patchmill
  abandons that pull request and plans again on another branch.

## Design

### Labels

| Configuration key            | Default name            | Effect on the issue    |
| ---------------------------- | ----------------------- | ---------------------- |
| `labels.requireSpecApproval` | `require-spec-approval` | The Spec gate applies. |
| `labels.skipSpecApproval`    | `skip-spec-approval`    | The Spec gate is off.  |
| `labels.requirePlanApproval` | `require-plan-approval` | The Plan gate applies. |
| `labels.skipPlanApproval`    | `skip-plan-approval`    | The Plan gate is off.  |

A human sets and removes these labels. Patchmill never removes them. They are in
`labelCatalog`, so `patchmill labels setup` creates them, and so does the kernel
in the `labels` mode. In the other modes, a human creates them on the host. All
four must differ from each other and from every other configured label.

The match with the issue labels ignores letter case. The host inventory checks
for these four labels, in `ensureLabels` and `patchmill doctor`, also ignore it.
Otherwise Patchmill tries to create `skip-spec-approval` next to an existing
`Skip-Spec-Approval`, and the host refuses it.

A label selects a gate. It never grants approval: only a merge, or an approval
in an Interactive Issue run, passes a gate.

### Decision order

For each stage, the first rule that applies decides:

1. The issue has the `require` label: required.
2. The issue has the `skip` label: skipped.
3. The repository configuration.

The two stages are independent. All four combinations are possible: spec only,
plan only, both, or neither.

### A started stage keeps its decision

The kernel uses repository facts, not a new record. For each stage, the first
row that applies decides:

| Situation                                                                                                                            | Result                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The planning pull request merged into the base                                                                                       | The stage is complete. If the gate is required, or a `skip` label is set, Patchmill still checks the merged document against the base, also when the planning branch is deleted. |
| The document is on the pushed Issue branch                                                                                           | The stage is complete, as today.                                                                                                                                                 |
| The stage is off, but its planning branch exists on the host, or a `skip` label is set and its pull request is open                  | The gate still applies, with the rules of a required gate. A closed pull request, or one that merged into another branch, stops with `needs-info`.                               |
| A label requires the Spec gate, no spec branch or spec pull request exists, but a plan branch exists or the plan pull request merged | No separate Spec gate. The plan pull request carries the spec, so a human reviews both there.                                                                                    |

Patchmill applies the first three rows to both stages before it selects the
first incomplete stage. The reason lines are therefore correct for both stages,
also when the spec stage stops first.

After an approval in the chat, a later gate continues on the Issue branch. There
are two exceptions. If that later stage has an open pull request, Patchmill
waits for that pull request and does not write the document again. If the third
row keeps the gate of that later stage, a closed or wrongly merged pull request
stops with `needs-info`.

To drop a started gate, the maintainer closes its pull request, deletes its
branch on the host, removes the `require` label if the issue has one, and sets
the `skip` label.

#### Effect on repositories without labels

The third row also applies without labels, because a maintainer can remove a
`require` label, and the kernel cannot tell that from a configuration change. As
a result, one existing case changes: when a repository turns a gate off while an
issue has an unmerged planning branch, that issue finishes its gate. Today
Patchmill abandons the pull request and writes the document again. The last row
applies only to the label, so a configuration change that turns a gate on works
as today. Without a label and without a planning branch, a stage that is off
makes no more host requests than today.

### Reason text

Each published stop, and each interactive gate wait, shows the decision. The
published text has one line for each stage, after the stop summary:

```text
Spec approval: skipped, repository default.
Plan approval: required by label `require-plan-approval`.
```

| Case                                          | Text after `Spec approval:` or `Plan approval:`                                              |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `require` label                               | ``required by label `R` ``                                                                   |
| Both labels                                   | ``required by label `R`, which wins over label `S` ``                                        |
| `skip` label                                  | ``skipped by label `S` ``                                                                    |
| Configuration                                 | `required, repository default` or `skipped, repository default`                              |
| Kept gate, `skip` label                       | ``required, because its planning branch `B` already exists; label `S` does not apply``       |
| Kept gate, open pull request without a branch | ``required, because its planning pull request is still open; label `S` does not apply``      |
| Kept gate, no label                           | ``required, because its planning branch `B` already exists``                                 |
| Pull request merged                           | The text of the decision, then `; its planning pull request merged`                          |
| Required, document already on Issue branch    | The text of the decision, then `; the document is already on the issue branch`               |
| Spec carried by the plan gate                 | ``no separate gate, because the plan branch already has the spec; label `R` does not apply`` |

`R`, `S` and `B` are the configured label names and the branch name.

The lines are part of the summary that `gateWaitPublished` compares and that
`result.json` records. If the maintainer changes a label during a gate wait, the
next run that names the issue posts the new reason once. After the upgrade, an
issue that already waits at a gate gets one more comment for the same reason.
Automatic selection still skips a waiting issue, so it does not post.

`run-once --dry-run` prints the same lines. A stop without facts, for example
with ambiguous branches, has no lines.

### Modules

- **`src/kernel/approval.ts` (new)** owns the decision order and all reason
  text. It is pure: it takes the stage, the issue labels, the configured names,
  and the configured default. It knows nothing about pull requests. It needs no
  adapter.
- **`planning-workspace.ts`** owns the rules for a started stage, because it
  already finds planning branches and pull requests. Its result, and `Facts`,
  get an `approvals` field with the final decision for both stages.
- **`facts.ts`** passes the labels in. For a selected workspace it keeps the
  approvals that the session started with.
- **`run-once.ts`** adds the lines to the published summary in one place.

Callers continue to read `facts.stage`. They do not learn about labels.

### Compatibility with the workflow engine

Issue #337 replaces `planningWorkspace` with workflow definitions (#499). The
parts that must survive are the label names, the configuration keys and the
decision order. They do not depend on kernel code:

- A definition can make the same decision in a command step with the Shared
  script `has-label`, first for the `require` label and then for the `skip`
  label. The exits lead to the gate steps or past them.
- #499 already fills the built-in definition from old configuration keys. The
  four new `labels` keys join that list.
- The engine stores the current step, so a started stage keeps its decision
  without the repository rules above. #499 can delete them.
- A workflow without spec or plan steps, such as the bug-fix workflow (#502),
  ignores the labels.
- #501 plans a `workflow:<name>` label. The names do not collide.

Triage (#556) can add `require-plan-approval` at triage without a change to a
maintainer's spec decision. Because `require` wins over `skip`, triage must not
add that label to an issue that has a Plan approval label. #556 owns that rule.

### Skills and documentation

- `patchmill-label` refuses all label changes in local state mode. It must allow
  the opt-in and approval labels there, because Patchmill reads them.
- `patchmill-plan` inspects the required gates. It must use the labels first,
  and the rules for a started stage.
- The messages of `state-tracking-mode.ts` that say a mode does not use labels
  must say status labels.
- `patchmill-planning` needs no change. It follows the envelope, and its review
  rule already covers per-issue decisions.
- The README and the site pages for labels, configuration, `run-once` and the
  workflow lifecycle describe the labels.

## Security

The `skip` labels move a control from the committed configuration to the issue.
Hosts let people with triage or write access set labels. The documentation must
say that these people can skip a required approval, also when they cannot merge
pull requests. The kernel prompt continues to forbid label changes.

## Out of scope

- Triage that sets the labels (#556).
- A repository setting that forbids the `skip` labels.
- Changes to the workflow engine issues.
- A change to the interactive review of documents.

## Known limit

If an ungated planning session pushed the spec but not the plan, and the
maintainer then requires plan approval, Patchmill plans on a new branch. If the
two specs differ after the merge, the run stops with `needs-info` and asks for
reconciliation. A change of the configuration has the same result today.

## Frontend design and architecture

Frontend design does not apply: no browser-visible component changes. The domain
model gets one new term, **Approval choice**. No ADR is needed, because the
labels are easy to change and #499 replaces the module.

## Acceptance criteria and verification

| Criterion                                                                                  | Verification                                                 |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Labels select spec only, plan only, both, or neither, against either configuration default | Tests in `planning-gates.test.ts` and `approval.test.ts`     |
| An issue without labels follows the configuration                                          | The existing gate tests pass                                 |
| A label change before a stage starts takes effect at the next derivation                   | Run test: add a plan label during the Spec gate              |
| A late `skip`, or a removed `require` label, keeps an open planning pull request           | Run tests with an open pull request                          |
| A late `skip` after the merge keeps the check of the merged document against the base      | Run test with a stale document and a deleted planning branch |
| Both reason lines are correct when the spec stage stops first                              | Run test with a kept plan gate                               |
| A label with another letter case is not created again                                      | `labels.test.ts`, doctor test                                |
| A gate that the configuration turns off finishes when its planning branch is unmerged      | Run test without labels                                      |
| A late `require-spec-approval` does not restart a spec that the plan pull request has      | Run test                                                     |
| The issue shows the reason when Patchmill pauses or skips, and a changed reason posts once | Run tests on the comments; `run-once-gate-wait.test.ts`      |
| `local` mode keeps the reason in the Status change                                         | Run test with `LocalWorkflowState`                           |
| Patchmill creates the labels and never removes them                                        | `labels.test.ts`, `label-workflow` test                      |

## Visual explanation

The kernel asks two questions for each stage: what do the labels and the
configuration say, and did the stage already start?

```mermaid
flowchart TD
  A["Stage: spec, then plan"] --> B{"require label?"}
  B -- yes --> R["Required"]
  B -- no --> C{"skip label?"}
  C -- yes --> S["Skipped"]
  C -- no --> D{"Repository default"}
  D -- on --> R
  D -- off --> S
  S --> K{"Unmerged planning branch or open PR?"}
  K -- yes --> G["Gate applies until its PR merges"]
  K -- no --> N["Next stage"]
  R --> E{"PR merged, document on the Issue branch,<br/>or spec carried by the plan gate?"}
  E -- yes --> N
  E -- no --> G
```

## Companion artifacts

- `GLOSSARY.md`: [Approval choice](../../GLOSSARY.md)
- `docs/specs/2026-12-26-issue-336-decide-spec-and-plan-approval-per-issue-instead-design-explainer.html`:
  [Spec explainer](2026-12-26-issue-336-decide-spec-and-plan-approval-per-issue-instead-design-explainer.html)

## Planning review

### Pass 1: initial

- **Scope:** this specification, together with the implementation plan.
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

### Correction after the pull request review

- **R3-2:** the maintainer approved a text correction. The procedure to drop a
  started gate now says to remove the `require` label.
- **Final body SHA-256:** specification
  `6acc25af46b58619b96e7f7b81db69cae54de5248028d9cb6f4924b5f2ba1e03`. The plan
  did not change.
