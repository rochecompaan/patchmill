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

## Opt-in labels

Opt-in labels are not states. They ask for extra work.

| Label            | Meaning                                                       | Set by | Removed by |
| ---------------- | ------------------------------------------------------------- | ------ | ---------- |
| `spec-explainer` | Planning makes a spec explainer page for each spec it writes. | Human  | Human      |

The kernel reads `spec-explainer` (`labels.specExplainer`) when it starts
Planning. An unattended run makes the page only when the issue has the label. An
interactive or Web run makes the page without asking when the issue has the
label. Otherwise, it asks the maintainer. Patchmill never removes the label.
`patchmill labels setup` creates it, and so does the kernel in the `labels`
mode. In the `local` and `control-plane` modes, create it by hand on the host.
It must differ from every status label.

## Review and resume

Spec and plan gates default off. Each required gate uses a separate planning
pull request. Only merging that PR into the base unlocks the next stage. Review
approval and issue labels do not grant approval. The issue stays `in-progress`
while waiting. Rerun after the merge without adding approval or ready labels. An
open planning PR does not start another Pi session.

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
