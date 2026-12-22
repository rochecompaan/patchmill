# Writing for people: examples

Findings and what happened to them, from one run on a PR that adds a cloud
policy for a fictional product, Northwind. They show the "Writing for people"
rules in `SKILL.md`. The layout here is only for showing them; use the format
the template or message calls for.

## Before and after

Before: the reader must know what R1-1's "guard" was and why it was reverted.

| ID   | Finding                 | What happened                                    |
| ---- | ----------------------- | ------------------------------------------------ |
| R2-2 | Setting name duplicated | Moot: the duplicate was in R1-1's reverted guard |

After:

| ID   | Finding                                                                                                                                            | What happened                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| R2-2 | A fix for R1-1, which prevented the policy from overwriting an existing diagnostic setting, repeated the setting name in two places in the policy. | No longer applies. That fix was undone, so the name appears once. |

Before: the reader must guess which setting, what is lost, and what "merges"
means here.

| ID   | Finding                                                          | What happened                                                                                                                        |
| ---- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| R1-1 | Remediation can overwrite an existing setting with the same name | Declined: only possible if someone adds categories or destinations to Northwind's setting; needs an action that merges, not replaces |

After:

| ID   | Finding                                                                                                                                                                                       | What happened                                                                                                                                                                   |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | If the tenant already has a diagnostic setting named `northwind-graph-activity-logs` without Graph activity logs, remediation replaces the whole setting and loses anything else it exported. | Not changed. This only happens if someone has edited Northwind's own setting. A proper fix needs the remediation action to update the existing setting instead of replacing it. |

## Other outcomes

| ID   | Finding                                                                                                                                                                                        | What happened                                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| R1-3 | The offline tests read the expected log category from the policy itself, so a typo in the policy would go unnoticed. They also reimplemented the policy engine's filter instead of running it. | Fixed. The tests run the engine's real filter and expect the category that the benchmark names. `a1b2c3d` |
| R1-5 | The command the test's docstring says to run before recording had spaces inside its URL, so pasting it would fail.                                                                             | Fixed the URL. `d4e5f6a`                                                                                  |
| R1-7 | The recording contains the test tenant's business phone number and postal address.                                                                                                             | Deferred. The fix belongs in the shared recorder that every test uses, not in this PR. #812               |
| R1-8 | The test proves the diagnostic setting is configured, not that logs reach the workspace.                                                                                                       | Not changed. The benchmark requires the setting, which the test proves.                                   |

R1-5 needs only a few words about the change because the finding already says
what was wrong.
