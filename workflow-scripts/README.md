# Patchmill Shared scripts

Shared scripts are small `bash` scripts for forge actions. Patchmill ships them
and installs them in `.patchmill/workflow-scripts/`. The workflow engine runs
them as command, wait, and guard steps. Each forge has one directory with the
same script names:

| Directory      | Forge           | CLI            |
| -------------- | --------------- | -------------- |
| `github-gh/`   | GitHub          | `gh` and `jq`  |
| `forgejo-tea/` | Forgejo / Gitea | `tea` and `jq` |

`lib/` holds the shared logic. Each forge has one adapter file,
`lib/forge-<host>.sh`. An entry script loads `lib/common.sh`, checks the
context, and calls one command. Each script finds `lib/` relative to its own
path, so a copied directory keeps working.

The engine loads the scripts from the base branch in the main checkout, never
from an agent worktree.

## Scripts

| Script                         | Result                                                                                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace`                    | Choose the Issue branch and create its worktree. Print `BRANCH=` and `WORKTREE=`.                                                                                             |
| `has-label <label>`            | Exit 0 when the issue has the label (any letter case), else 1.                                                                                                                |
| `planning-pr-create [--draft]` | Push `PATCHMILL_BRANCH` and open a pull request whose body is stdin and `Refs #N`. Print `PR=` and `PR_URL=`. It never closes the issue.                                      |
| `pr-ready`                     | Mark the pull request ready. On Forgejo, remove the work-in-progress title prefix.                                                                                            |
| `pr-check`                     | Exit 0 when the pull request is open, not a draft, targets `PATCHMILL_BASE`, and closes the issue. Else print each gap on stderr and exit 1.                                  |
| `pr-merged`                    | Print `PR_STATE=merged`, `open`, or `closed`. Exit 0, 1, or 3. With no pull request, exit 1.                                                                                  |
| `pr-body-section <marker>`     | Replace the section from `<!-- <marker>:start -->` to `<!-- <marker>:end -->` of the body with stdin, or append it.                                                           |
| `cleanup`                      | After a proven merge, remove the worktrees and local branches of the issue. Keep a dirty worktree, and a branch with commits that no ref holds. Never remove a remote branch. |

## Input

| Variable            | Value                                                               |
| ------------------- | ------------------------------------------------------------------- |
| `PATCHMILL_ISSUE`   | The issue number, a positive integer.                               |
| `PATCHMILL_RUN_ID`  | The run ID. Scripts do not use it now.                              |
| `PATCHMILL_RUN_DIR` | The run directory. `cleanup` never removes it or its parent.        |
| `PATCHMILL_HOST`    | `github-gh` or `forgejo-tea`. It must match the script's directory. |
| `PATCHMILL_REPO`    | `owner/repo`, the repository that Patchmill pushes to.              |
| `PATCHMILL_BASE`    | The base branch.                                                    |

Run variables:

| Variable                 | Used by                                     | Value                                                                                  |
| ------------------------ | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `PATCHMILL_BRANCH`       | all scripts except `has-label`, `workspace` | The head branch of the pull request. `workspace` prints it.                            |
| `PATCHMILL_PR`           | `pr-*` except `planning-pr-create`          | Optional. A pull request number. It wins over the branch lookup. `cleanup` ignores it. |
| `PATCHMILL_WORKTREE_DIR` | `workspace`, `cleanup`                      | Optional. The worktree directory in the main checkout. The default is `.worktrees`.    |
| `PATCHMILL_PR_TITLE`     | `planning-pr-create`                        | Optional. The default is `docs(planning): <issue title>`.                              |
| `PATCHMILL_TEA_LOGIN`    | Forgejo scripts                             | Optional. The `tea` login. Empty means the default login.                              |

A script can start in any directory of the repository. It finds the main
checkout as the first entry of `git worktree list --porcelain`, and runs Git
there. The caller holds the Issue lock while `workspace` or `cleanup` runs.

## Output

- stdout carries only `KEY=value` lines: `BRANCH`, `WORKTREE`, `PR`, `PR_URL`,
  and `PR_STATE`.
- stderr carries every message for people: progress, gaps, and errors.

## Exit codes

| Code | Meaning                                                                                   |
| ---- | ----------------------------------------------------------------------------------------- |
| 0    | Yes, or done.                                                                             |
| 1    | No, or not yet: a missing label, a gap, an open pull request, a kept worktree.            |
| 2    | Error: bad input, a missing tool, a forge or Git failure, or an unsafe state. See stderr. |
| 3    | Only `pr-merged`: the pull request is closed and not merged.                              |

A forge or Git failure never gives 0 or 1, so a wait step can tell "not yet"
from "broken". Each script reads the current state before it acts, so a second
run does nothing new.

## Prerequisites

`bash` 4.4 or later, `git` 2.38 or later, `jq` 1.6 or later, and `gh` or `tea`.
A script that does not find a tool exits 2 with the tool name.

## Forge adapter

To support another forge, or to change one, replace `lib/forge-<host>.sh`.
Shared code calls only these functions for forge data. A read function writes
its result to the file in its first argument. A function returns non-zero and
writes the reason to stderr when the forge call fails.

| Function                                                    | Result                                                                                                                                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forge_issue_title <out>`                                   | The issue title.                                                                                                                                                                 |
| `forge_issue_state <out>`                                   | `open` or `closed`.                                                                                                                                                              |
| `forge_issue_labels <out>`                                  | One label name on each line.                                                                                                                                                     |
| `forge_branch_prs <out> <branch>`                           | One line for each pull request whose head is the branch in `PATCHMILL_REPO`: number, state, draft, base, URL, head branch, head repository, and merge commit, separated by tabs. |
| `forge_pr <out> <number>`                                   | The same line for one pull request.                                                                                                                                              |
| `forge_pr_body <out> <number>`                              | The pull request body, byte for byte.                                                                                                                                            |
| `forge_set_pr_body <number> <body-file>`                    | Write the file as the body.                                                                                                                                                      |
| `forge_mark_ready <number>`                                 | Make the draft ready, with the forge rule.                                                                                                                                       |
| `forge_create_pr <head> <base> <title> <draft> <body-file>` | Create the pull request. `<draft>` is `true` or `false`.                                                                                                                         |

## Selection hooks

`selection/` does not hold Shared scripts, and the rules above do not apply to
it. It holds a Selection hook: a script that ranks the issues that can start.
`selection/by-milestone.mjs` ranks by milestone, then priority label, then age.
It runs with Node.js, reads JSON from stdin, and does not call the forge. To use
it, add this line to `patchmill.config.json`:

```json
"selectionHook": ".patchmill/workflow-scripts/selection/by-milestone.mjs"
```

To use other rules, copy the file into your repository, edit the copy, and set
`selectionHook` to its path.
