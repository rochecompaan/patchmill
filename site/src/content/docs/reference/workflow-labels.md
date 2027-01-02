---
title: Workflow labels
description: Issue lifecycle labels and planning merge gates.
---

Labels show the issue's current state. The names below are defaults from
`patchmill.config.json`. `patchmill labels setup` creates missing labels and
leaves existing labels unchanged.

| Label              | Meaning                                               | Set by                    | Removed by              |
| ------------------ | ----------------------------------------------------- | ------------------------- | ----------------------- |
| `agent-ready`      | Suitable for automation; dependencies must close.     | Human or triage           | Kernel on claim         |
| `in-progress`      | Work is active or waiting for a planning PR merge.    | Kernel on claim           | Kernel on final release |
| `needs-info`       | The agent asked questions, or the Run attempt failed. | Kernel                    | Kernel on next claim    |
| `agent-done`       | A ready pull request that closes the issue exists.    | Kernel after verification | Human                   |
| `agent-unsuitable` | The issue is not suitable for unattended agent work.  | Triage                    | Human                   |

## Opt-in label

The opt-in label is not a state. It asks Planning to make a
[system design page](/guides/skills-configuration/#system-design-page) for the
issue.

| Label                        | Configuration key                | Effect on the issue                  | Set and removed by |
| ---------------------------- | -------------------------------- | ------------------------------------ | ------------------ |
| `include-system-design-page` | `labels.includeSystemDesignPage` | Planning makes a system design page. | Human              |

| Run mode    | With the label                          | Without the label                              |
| ----------- | --------------------------------------- | ---------------------------------------------- |
| Interactive | Planning makes a page and does not ask. | Planning asks once, when it writes a new spec. |
| Unattended  | Planning makes a page.                  | Planning makes no page.                        |

You can add the label later. The next Planning session then makes the page, also
when the spec was approved without one. If you remove the label, an existing
page stays, and Planning keeps it correct.

Patchmill compares the name without letter case, and never removes the label.
`patchmill labels setup` creates it, and so does the kernel in the `labels`
mode. In the `local` and `control-plane` modes, create it by hand on the host.

## Approval labels

Approval labels are not states. They select the planning gates of one issue. An
issue without them follows `workflow.specApproval.required` and
`workflow.planApproval.required`.

| Label                   | Configuration key            | Effect on the issue    | Set and removed by |
| ----------------------- | ---------------------------- | ---------------------- | ------------------ |
| `require-spec-approval` | `labels.requireSpecApproval` | The Spec gate applies. | Human              |
| `skip-spec-approval`    | `labels.skipSpecApproval`    | The Spec gate is off.  | Human              |
| `require-plan-approval` | `labels.requirePlanApproval` | The Plan gate applies. | Human              |
| `skip-plan-approval`    | `labels.skipPlanApproval`    | The Plan gate is off.  | Human              |

For each stage, the first rule that applies decides:

1. The issue has the `require` label: approval is required.
2. The issue has the `skip` label: approval is skipped.
3. The repository configuration.

The two stages are independent, so you can require the spec only, the plan only,
both, or neither. Patchmill compares these names without letter case. A label
selects a gate. It never grants approval: only a merge, or an approval in an
interactive run, passes a gate. An interactive run still asks you to review the
documents when a gate is off.

Each run comment shows the decision for both stages. In the `local` and
`control-plane` modes, it is in the status history instead:

```text
Spec approval: skipped, repository default.
Plan approval: required by label `require-plan-approval`.
```

`patchmill labels setup` creates the labels, and so does the kernel in the
`labels` mode. In the `local` and `control-plane` modes, create them by hand on
the host. Patchmill never removes them.

### Change a decision

Change the labels before the stage starts. The next phase uses the new decision.
A stage that already started keeps its decision:

- A stage is complete when its planning pull request merged, or when its
  document is on the pushed implementation branch. A late `require` label does
  not reopen it.
- A gate applies until its pull request merges when its planning branch exists.
  A late `skip` label, a removed `require` label, or a configuration change does
  not drop it.
- A late `require-spec-approval` does not start a separate spec pull request
  when the plan branch already has the spec. You review both documents in the
  plan pull request.

To drop a started gate, close its pull request, delete its branch on the host,
remove the `require` label if the issue has one, and set the `skip` label. If
both labels stay, the `require` label wins and the gate still applies.

### Who can skip an approval

:::caution

Each person who can set labels can skip an approval that the configuration
requires. On most hosts, this includes people with triage access who cannot
merge pull requests. Do not use a planning gate as a control against them.
Protect the base branch instead.

:::

## Review and resume

Spec and plan gates default off. The configuration or an
[approval label](#approval-labels) turns them on. Each required gate uses a
separate planning pull request. Only merging that PR into the base unlocks the
next stage. Review approval and issue labels do not grant approval. A label only
selects whether a gate applies. The issue stays `in-progress` while waiting.
Rerun after the merge without adding approval or ready labels. An open planning
PR does not start another Pi session.

Retired spec/plan review and approval labels are not created or used. Old
configuration keys for these labels are accepted but ignored. Patchmill does not
delete existing host labels. A planning merge never marks an issue done.
`agent-done` means that an implementation PR closes the issue, not that it
merged.

## Triage outcomes

Triage returns one configured value from `ready`, `unsuitable`, and `needsInfo`.
Their defaults are `agent-ready`, `agent-unsuitable`, and `needs-info`.
`wontfix` is accepted only if configured as one of those three values.

A suitable issue can have native dependencies. GitHub **Blocked by** and
Forgejo/Gitea **Depends on** links prevent selection until every dependency is
closed. Unreadable dependencies also prevent selection. Closing the last blocker
requires no label change or triage session. Explicit runs cannot bypass this
restriction.

The old blocked outcome is retired. String-valued `labels.blocked` is accepted
but ignored, and old labels no longer prevent work. Before using the upgrade,
[add native links and replace old labels manually](/using-patchmill/triage/#manual-upgrade).

The kernel changes issue labels and posts run comments. Planning and
implementation agents own git and pull requests, not issue mutations.
