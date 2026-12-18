# Ship shared workflow scripts for forge actions

Issue: [#497](https://github.com/rochecompaan/patchmill/issues/497). Part of
[#337](https://github.com/rochecompaan/patchmill/issues/337).

## Intent

The kernel does forge actions in TypeScript at fixed points: it creates the
issue worktree, marks a draft ready, writes the cost report into the pull
request body, checks the pull request, waits for the merge, and cleans up.
Repositories cannot see, change, or reuse these actions.

The Decided design of #337 moves these actions into **Shared scripts**. A Shared
script is a small `bash` script that the skill pack ships, with one version for
each forge. The workflow engine (#498) runs them as command, wait, and guard
steps. The `issue` workflow (#499) calls them. This issue only ships the scripts
and their tests. The kernel does not call them yet, and its behavior does not
change.

There is no Parent spec on the base branch. #337 has no spec file. This spec
follows the Decided design section of the #337 issue body. It uses that design's
terms: engine, step, exit, guard, Shared script, Patchmill helper.

## Goals

- Ship eight Shared scripts for GitHub (`gh`) and for Forgejo/Gitea (`tea`):
  `workspace`, `has-label`, `planning-pr-create`, `pr-ready`, `pr-check`,
  `pr-merged`, `pr-body-section`, and `cleanup`.
- Give the scripts one contract for input, output, and exit codes. Then #498 can
  map exit codes to exits, and #499 can use the scripts without new guesses.
- Make each script do what the kernel does today, so #499 can replace kernel
  code without a change in behavior.
- Test each script against a fake `gh` or `tea` and real temporary Git
  repositories.

## Non-goals

- The kernel does not call the scripts. #499 does that.
- Planning-gate branches (`agent/issue-N-<slug>--spec` and `--plan`). The
  `workspace` script handles only the Issue branch. #499 decides how gate
  branches enter the engine.
- `cleanupHook`. A workflow can run it as its own command step.
- Removal of remote branches. The kernel does not remove them today.
- `jq` on the PATH of the installed `patchmill` command. Nothing calls the
  scripts yet. #499 adds `jq` to the PATH of the Nix wrapper when it starts to
  call them. This issue adds `jq` only where the tests run: the Nix build check
  and the devenv shell.

## Anti-goals

- A script that prints prose on stdout. #498 reads `KEY=value` lines on stdout
  as run variables, so prose there can set wrong variables.
- A script that removes work that is not merged, or a worktree with uncommitted
  changes.
- A planning pull request that closes the issue.
- A force push.

## Approaches

The maintainer approved the layout and the contract below. The one open choice
was the JSON tool for the Forgejo scripts.

1. **`jq` (chosen).** `jq` is the usual JSON tool in `bash`, so a person who
   copies a script can read and change it. The GitHub scripts use the `--jq`
   option that `gh` has, so they do not need `jq`. The Forgejo scripts need `jq`
   to read `tea api` output and to encode request bodies.
2. **A small Node helper.** Node is present wherever Patchmill runs. But the
   scripts become less plain `bash`, and the Nix wrapper does not put `node` on
   PATH either.
3. **Text parsing with `grep` and `sed`.** Rejected: JSON with quotes, new
   lines, or Unicode in titles and bodies breaks it.

## Domain and architecture analysis

This change adds a new layer from #337, but it does not change a kernel module.
The modules are the scripts, and their interface is the contract in
[Script contract](#script-contract): environment variables, arguments, stdin,
stdout, stderr, and exit codes. The forge is the only seam that really varies.
It has two real adapters: the `github-gh` and the `forgejo-tea` directories. A
third adapter, the fake `gh` and `tea` in tests, crosses the same seam.

Code that does not depend on the forge goes in `lib/`. This includes environment
checks, the branch slug, the worktree logic, the pull request lookup order, the
cleanup logic, and the body section splice. Each forge has one adapter file,
`lib/forge-<host>.sh`, with the small set of forge functions in
[Forge adapter](#forge-adapter). Each forge directory holds all eight scripts.
An entry script loads `lib/common.sh` and its forge adapter, then calls the
shared command. The engine therefore finds every script at `<host>/<name>`. A
repository that copies the directory can replace one entry script, or one
adapter, without a change to the other forge.

The scripts copy these kernel rules. Tests pin each one:

| Rule                                   | Kernel source today                                        |
| -------------------------------------- | ---------------------------------------------------------- |
| Issue branch name and title slug       | `branchName`, `slugify` in `src/kernel/names.ts`           |
| Planning branch recognition            | `parsePlanningBranch` in `src/kernel/names.ts`             |
| Worktree directory name                | `worktreeDirName` in `src/kernel/names.ts`                 |
| Worktree reuse and creation            | `workspaceSource`, `ensureWorktree` in `src/kernel/git.ts` |
| Which pull request belongs to a branch | `findPullRequest`, `ownsPullRequest` in `pull-request.ts`  |
| Closing reference                      | `closesIssue` in `src/kernel/verify.ts`                    |
| Pull request gaps                      | `pullRequestGaps` in `src/kernel/verify.ts`                |
| Forgejo draft prefix and ready         | `DRAFT_PREFIX`, `markPullRequestReady` in `forgejo-tea.ts` |
| Body section markers                   | `upsertRunCostSection` in `src/kernel/pr-cost.ts`          |
| Cleanup targets and safety checks      | `cleanupWorkspaces` in `cleanup-workspaces.ts`             |
| Cleanup removal                        | `cleanupMergedIssue` in `src/kernel/merged-cleanup.ts`     |
| Label match ignores letter case        | `specExplainerRequest` in `src/kernel/spec-explainer.ts`   |

**Domain terms.** This spec adds **Shared script** to `GLOSSARY.md`. #337 uses
the term, and the glossary does not have it. **Issue branch** and **Planning
branch** keep their glossary meanings.

**Frontend design.** It does not apply. The change has no browser-visible part.

## Layout

```text
skills/patchmill-workflow-scripts/
├── README.md          # the contract for people who copy or replace scripts
├── lib/
│   ├── common.sh      # env checks, die, exit codes, KEY=value output
│   ├── names.sh       # slug, Issue branch, Planning branch, worktree name
│   ├── workspace.sh   # choose the branch and create the worktree
│   ├── cleanup.sh     # cleanup targets, safety checks, removal
│   ├── body.sh        # marked section splice and closing reference check
│   ├── pr.sh          # pull request lookup order and the pr-* commands
│   ├── forge-github-gh.sh    # forge adapter for gh
│   └── forge-forgejo-tea.sh  # forge adapter for tea and jq
├── github-gh/         # workspace has-label planning-pr-create pr-ready
│                      # pr-check pr-merged pr-body-section cleanup
└── forgejo-tea/       # the same eight names
```

- The directory names are the `host.provider` values (`HostProviderId` in
  `src/host/types.ts`). The engine maps `PATCHMILL_HOST` to a directory with no
  table.
- Scripts have no file extension and have the executable bit. The engine runs
  them with `bash <path>`, so the bit is only a help for people.
- Each script finds `lib/` relative to its own path (`${BASH_SOURCE[0]}`), so a
  copied directory keeps working.
- The directory has no `SKILL.md`. It is not a skill. Pi finds skills only in
  directories with a `SKILL.md`.
- `PATCHMILL_SKILLS` in `src/cli/commands/init/skill-installer.ts` gets
  `patchmill-workflow-scripts`, so `patchmill init`, `patchmill skills` and
  `npm run skills:sync` install it. The installer keeps the executable bit.

## Script contract

### Input

Every script reads these engine variables. Each script fails with exit 2 when a
variable that it needs is empty or not valid.

| Variable            | Value                                                               |
| ------------------- | ------------------------------------------------------------------- |
| `PATCHMILL_ISSUE`   | The issue number, a positive integer.                               |
| `PATCHMILL_RUN_ID`  | The run ID. Scripts do not use it now.                              |
| `PATCHMILL_RUN_DIR` | The run directory. Scripts do not use it now.                       |
| `PATCHMILL_HOST`    | `github-gh` or `forgejo-tea`. It must match the script's directory. |
| `PATCHMILL_REPO`    | `owner/repo`, the repository that Patchmill pushes to.              |
| `PATCHMILL_BASE`    | The base branch.                                                    |

Scripts also read these run variables:

| Variable                 | Used by                                     | Value                                                                                         |
| ------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `PATCHMILL_BRANCH`       | all scripts except `has-label`, `workspace` | The head branch of the pull request. `workspace` prints it.                                   |
| `PATCHMILL_PR`           | `pr-*`, `cleanup`                           | Optional. A pull request number. It wins over the branch lookup.                              |
| `PATCHMILL_WORKTREE_DIR` | `workspace`, `cleanup`                      | Optional. The worktree directory, relative to the main checkout. The default is `.worktrees`. |
| `PATCHMILL_PR_TITLE`     | `planning-pr-create`                        | Optional. The default is `docs(planning): <issue title>`.                                     |
| `PATCHMILL_TEA_LOGIN`    | Forgejo scripts                             | Optional. The `tea` login. Empty means the default login.                                     |

A script starts in any directory of the repository. It finds the main checkout
as the first entry of `git worktree list --porcelain`, as `cleanupWorkspaces`
does. All Git commands run there.

The GitHub scripts pass `--repo "$PATCHMILL_REPO"` to `gh`. The Forgejo scripts
pass `--repo "$PATCHMILL_REPO"` to `tea`, and `--login` when
`PATCHMILL_TEA_LOGIN` is set, as `ForgejoHost.run` does.

### Output

- stdout carries only `KEY=value` lines. #498 turns them into run variables. The
  keys are `BRANCH`, `WORKTREE`, `PR`, `PR_URL`, and `PR_STATE`.
- stderr carries every message for people: progress, gaps, and errors.

### Exit codes

| Code | Meaning                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------ |
| 0    | Yes, or done.                                                                                          |
| 1    | No, or not yet. An expected answer: a missing label, a gap, an open pull request, a kept worktree.     |
| 2    | Error. Bad input, a missing tool, a forge or Git failure, or an unsafe state. stderr gives the reason. |
| 3    | Only `pr-merged`: the pull request is closed and not merged.                                           |

A forge or Git failure never gives 0 or 1. A wait step or a guard can therefore
tell "not yet" from "broken".

### Safe to run twice

Each script reads the current state before it acts. A second run after success
does nothing new and exits as the first run did. For example, a second `cleanup`
finds nothing to remove and exits 0.

### Prerequisites

`bash` 4 or later, `git` 2.38 or later, and `gh` or `tea`. The Forgejo scripts
also need `jq`. A script that does not find a tool exits 2 with the tool name.

## Forge adapter

Each adapter defines these `bash` functions. Shared code calls only these
functions for forge data. Each function exits the script with 2 and a reason
when the forge call fails.

| Function                                        | Output on stdout                                                                                                                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `forge_issue_title`                             | The issue title.                                                                                                                                                                           |
| `forge_issue_labels`                            | One label name on each line.                                                                                                                                                               |
| `forge_branch_prs <branch>`                     | One line for each pull request whose head is the branch in `PATCHMILL_REPO`: number, state (`open`, `merged`, `closed`), draft (`true`, `false`), base branch, and URL, separated by tabs. |
| `forge_pr <number>`                             | The same line for one pull request.                                                                                                                                                        |
| `forge_pr_body <number>`                        | The pull request body, as is.                                                                                                                                                              |
| `forge_set_pr_body <number>`                    | Nothing. It writes stdin as the body.                                                                                                                                                      |
| `forge_mark_ready <number>`                     | Nothing. It makes the draft ready, with the forge rule.                                                                                                                                    |
| `forge_create_pr <head> <base> <title> <draft>` | Nothing. It creates the pull request with stdin as its body. `<draft>` is `true` or `false`.                                                                                               |

The adapters do the forge rules: the Forgejo draft prefix, the Forgejo head
branch from `head.label`, and the GitHub `--draft` option.

## Pull request lookup

`pr-ready`, `pr-check`, `pr-merged`, `pr-body-section`, and `cleanup` find one
pull request:

1. If `PATCHMILL_PR` is set, use that pull request.
2. Otherwise, list the pull requests whose head is `PATCHMILL_BRANCH` in
   `PATCHMILL_REPO`. Ignore a head in a fork. Take the first open one, then the
   first merged one, then the first closed one. In each state, a pull request
   into `PATCHMILL_BASE` wins. This is `findPullRequest`.

On Forgejo, the head branch name comes from `head.label` when `head.ref` starts
with `refs/pull/`, as `headBranch` in `forgejo-tea.ts` does. A pull request is a
draft when `draft` is true or its title has the work-in-progress prefix.

## Scripts

### `workspace`

Choose the Issue branch and create its worktree. Print `BRANCH=<branch>` and
`WORKTREE=<absolute path>`.

1. Run `git fetch --prune origin`.
2. List the remote branches of the issue (`origin/agent/issue-N` and
   `origin/agent/issue-N-*`), without Planning branches. If there are two or
   more, exit 2 and list them. If there is one, use it.
3. If there is no remote branch, look for local branches with the same rule. If
   there is one, use it. If there are two or more, exit 2.
4. If there is no branch, read the issue title from the forge. The branch is
   `agent/issue-N-<slug>`, or `agent/issue-N` when the slug is empty.
5. The worktree is
   `<main checkout>/<PATCHMILL_WORKTREE_DIR>/<branch with / as ->`.
6. Create the worktree as `ensureWorktree` does:
   - A registered worktree on the branch: reuse it.
   - A registered worktree on another branch: exit 2.
   - A path that exists, is not registered, and is not empty: exit 2.
   - A local branch: `git worktree add <path> <branch>`.
   - A remote branch:
     `git worktree add --track -b <branch> <path> origin/<branch>`.
   - Else: `git worktree add -b <branch> <path> origin/<PATCHMILL_BASE>`.

The slug follows `slugify`: lowercase, each run of characters other than `a-z`
and `0-9` becomes one `-`, no `-` at the start or end, at most 48 characters,
and no `-` at the end after the cut. The script lowercases only ASCII letters.
`slugify` uses JavaScript `toLowerCase`, which also changes some non-ASCII
letters to ASCII, such as the Kelvin sign. Such a title can give a different
slug. This affects only a new branch. An existing branch is found by its issue
number, so a run that started under the kernel keeps its branch.

### `has-label <label>`

Exit 0 when the issue has the label, and 1 when it does not. The match ignores
letter case, as `specExplainerRequest` does. An empty label is exit 2.

### `planning-pr-create [--draft]`

Open a Planning pull request from `PATCHMILL_BRANCH` into `PATCHMILL_BASE`, and
print `PR=<number>` and `PR_URL=<url>`.

1. The body is stdin, then a blank line, then `Refs #N`. When stdin is empty,
   the body is `Refs #N` only. When the body has a closing reference to the
   issue (the `closesIssue` rule), exit 2 before any push.
2. Push the branch with `git push origin refs/heads/<b>:refs/heads/<b>`, from
   the main checkout, without force. A rejected push is exit 2.
3. If the lookup finds an open pull request from the branch into the base, print
   it and exit 0. Do not change it. If it closes the issue, exit 2. An open pull
   request into another base is exit 2.
4. Else create it:
   - GitHub: `gh pr create --head <b> --base <base> --title <t> --body-file -`,
     with `--draft` for a draft.
   - Forgejo:
     `tea pulls create --head <b> --base <base> --title <t> --description <body>`.
     A draft gets the title `WIP: <t>`.
5. Find the new pull request with the lookup, and print it.

The title is `PATCHMILL_PR_TITLE`, or `docs(planning): <issue title>`.

### `pr-ready`

Mark the pull request ready. A pull request that is not a draft is exit 0 with
no change. A pull request that is not open is exit 2.

- GitHub: `gh pr ready <n>` when `isDraft` is true.
- Forgejo: remove the work-in-progress prefix from the title, then remove
  leading spaces, as `markPullRequestReady` does. The prefix is the
  `DRAFT_PREFIX` pattern, without letter case: an optional `[`, `draft` or
  `wip`, an optional `]`, spaces, then `:`, `-`, or a space. When `draft` is
  true but the title has no prefix, exit 2 with the reason.

### `pr-check`

Exit 0 when the pull request passes every check. Else print each gap on its own
stderr line and exit 1. The checks and gap texts are those of `pullRequestGaps`:

- `No pull request exists for the branch.`
- `The pull request is <state>, not open.`
- `The pull request is a draft.`
- `The pull request targets <base>, not <PATCHMILL_BASE>.` Only for an open or
  merged pull request, as `wrongTarget` does.
- `The pull request body does not close #N.`

The closing reference rule is `closesIssue`: `close`, `closes`, `closed`, `fix`,
`fixes`, `fixed`, `resolve`, `resolves`, or `resolved`, any letter case, then
spaces, then `#N` or `owner/repo#N` with the repository of `PATCHMILL_REPO`, and
no digit after `N`. The script uses `grep -E` with `-i`.

The draft check has no Draft handoff option. A Draft handoff workflow leaves out
the guard or uses its own script.

### `pr-merged`

Print `PR_STATE=<state>`, where the state is `merged`, `closed`, or `open`. Exit
0 for `merged`, 3 for `closed`, and 1 for `open`. When no pull request exists,
exit 1 with a stderr line, because the wait goes on. A merged pull request into
another base branch is exit 2, as `wrongTarget` makes it a case for a person.

### `pr-body-section <marker>`

Replace a marked section of the pull request body with stdin.

- The marker matches `^[a-z0-9][a-z0-9-]*$`. Else exit 2.
- The section is `<!-- <marker>:start -->`, a blank line, stdin without trailing
  new lines, a blank line, and `<!-- <marker>:end -->`. With the marker
  `patchmill-run-cost` and the cost table as stdin, the section is the same as
  the one that `upsertRunCostSection` writes.
- No markers in the body: append the section. Use the separator of
  `upsertRunCostSection`: none for an empty body or a body that ends with a
  blank line, one new line after one new line, else two.
- One start marker before one end marker: replace from the start marker to the
  end marker.
- Any other count or order: exit 2 with `Malformed <marker> markers`.
- When the new body is equal to the old body, do not write.
- GitHub writes with `gh pr edit <n> --body-file -`. Forgejo writes with
  `tea api --method PATCH /repos/{owner}/{repo}/pulls/<n>` and a JSON body that
  `jq` encodes, sent with `tea api -d @-`.

### `cleanup`

Remove the worktrees and local branches of the issue after its pull request
merged.

1. Do the `pr-merged` check with the same forge adapter. Continue only when the
   state is `merged`. Exit 1 for `open` or `closed`. Exit 2 for an error.
2. The targets are `PATCHMILL_BRANCH`, which must be an Issue branch of the
   issue and not a Planning branch, and each local or registered Planning branch
   of the issue. Each target has the worktree path of `workspace`.
3. Before any removal, check every target as `cleanupWorkspaces` does. Exit 2
   without a change when a target worktree:
   - contains the main checkout, the current directory, or another registered
     worktree;
   - is registered with another branch, or its branch is registered at another
     path; or
   - exists but is not registered.
4. For each target in order:
   - A registered worktree with uncommitted changes: keep it, print
     `Kept worktree <path>: it has uncommitted changes.`, and keep its branch.
   - Else `git worktree remove <path>`.
   - Then, if the branch still exists and its worktree is gone,
     `git branch -D <branch>`.
5. Exit 1 when something was kept. Else exit 0. A Git failure on one target is
   reported and the script continues with the next target, then exits 2.

`git branch -D` is safe here because step 1 confirms the merge. A squash merge
leaves the branch unmerged in Git terms, so `-d` does not work.

## Proof

Tests use `node:test` and run under `npm test`. They live in `scripts/`, which
the existing `scripts/*.test.mjs` pattern picks up, so the tests do not ship in
the skill pack. A test helper:

- creates a temporary bare origin, a main checkout, and its worktrees with real
  Git;
- puts a fake `gh` and a fake `tea` first on `PATH`. Each fake reads a JSON
  state file with issues and pull requests, answers the calls that the scripts
  make, changes the state for write calls, and records each call. An unknown
  call exits with an error, so a test sees each new forge call.
- sends the fake `gh` output through the real `jq` when a call has `--jq`. The
  tests therefore run each real filter of the GitHub scripts. The tests need
  `jq`, so the Nix build check and the devenv shell get it.

The tests prove these behaviors for each forge where the forge matters:

- `workspace` creates the worktree from the base, reuses a remote branch, reuses
  a local branch, reuses a registered worktree, and fails for two branches, a
  wrong registration, and a non-empty path. A second run gives the same output.
- The slug of `workspace` equals `branchName()` from `src/kernel/names.ts` for a
  table of ASCII titles, including an empty slug and the 48-character cut.
- `has-label` gives 0, 1, and 2 as the contract says, with a match that ignores
  letter case.
- `planning-pr-create` pushes, creates a ready or draft pull request, reuses an
  open one, and refuses a body that closes the issue. The body has `Refs #N`.
- `pr-ready` marks a draft ready on GitHub, removes each kind of prefix on
  Forgejo, leaves a ready pull request alone, and fails for a Forgejo draft
  without a prefix.
- `pr-check` passes a good pull request and prints each gap.
- `pr-merged` gives 0, 1, and 3 with `PR_STATE`, and 1 when no pull request
  exists.
- `pr-body-section` appends, replaces, writes nothing when the body is the same,
  and fails for malformed markers. A test compares its output for the cost
  marker with `upsertRunCostSection`.
- `cleanup` refuses before a merge, removes worktrees and local branches after
  it, keeps a dirty worktree, refuses unsafe targets, and exits 0 on a second
  run.
- Every script exits 2 with a reason when a required variable is missing or a
  forge call fails.
- The skill-pack installer copies the new directory. The existing installer
  tests already prove that it keeps the executable bit, so this issue adds no
  installer test. `npm run skills:sync`, then `npm run skills:check`, show that
  `.patchmill/skills` has the scripts.

## Visual explanation

The diagram shows how a later engine step reaches a Shared script, and which
parts this issue builds.

```mermaid
flowchart LR
  subgraph later["Later issues (#498, #499)"]
    E[Engine step<br/>command, wait, guard]
  end
  subgraph pack["skills/patchmill-workflow-scripts (this issue)"]
    G[github-gh/&lt;name&gt;]
    F[forgejo-tea/&lt;name&gt;]
    L[lib/*.sh<br/>names, workspace,<br/>cleanup, body splice]
  end
  E -- "PATCHMILL_* env, args, stdin" --> G
  E -- "PATCHMILL_* env, args, stdin" --> F
  G --> L
  F --> L
  G -- gh --> GH[(GitHub)]
  F -- "tea + jq" --> FJ[(Forgejo)]
  L -- git --> R[(Main checkout<br/>and worktrees)]
  G -. "stdout KEY=value<br/>exit 0/1/2/3" .-> E
  F -. "stdout KEY=value<br/>exit 0/1/2/3" .-> E
```

The exit code is the answer, and stdout carries only run variables:

```text
pr-merged
  merged  -> PR_STATE=merged  exit 0   wait ends: next step
  open    -> PR_STATE=open    exit 1   wait goes on
  closed  -> PR_STATE=closed  exit 3   wait ends: "closed" exit
  failure -> stderr reason    exit 2   engine reports an error
```

## Companion artifacts

- `GLOSSARY.md`: adds **Shared script**. [Glossary](../../GLOSSARY.md)
