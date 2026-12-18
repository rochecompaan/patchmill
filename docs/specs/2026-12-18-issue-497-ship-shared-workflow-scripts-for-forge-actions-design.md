# Ship shared workflow scripts for forge actions

Issue: [#497](https://github.com/rochecompaan/patchmill/issues/497). Part of
[#337](https://github.com/rochecompaan/patchmill/issues/337).

## Intent

The kernel does forge actions in TypeScript at fixed points: it creates the
issue worktree, marks a draft ready, writes the cost report into the pull
request body, checks the pull request, waits for the merge, and cleans up.
Repositories cannot see, change, or reuse these actions.

The Decided design of #337 moves these actions into **Shared scripts**. A Shared
script is a small `bash` script that Patchmill ships and installs in
`.patchmill/workflow-scripts/`, with one version for each forge. The workflow
engine (#498) runs them as command, wait, and guard steps. The `issue` workflow
(#499) calls them. This issue only ships the scripts and their tests. The kernel
does not call them yet, and its behavior does not change.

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
   copies a script can read and change it. The Forgejo scripts need `jq` to read
   `tea api` output and to encode request bodies. The GitHub scripts use `jq`
   too, not the `--jq` option of `gh`, for two reasons. `gh --jq` adds a new
   line to the output, so a body does not keep its exact bytes. And the closing
   reference rule needs one regular expression engine for both forges (see
   [`pr-check`](#pr-check)).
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

The scripts are not a skill, so they do not live in `skills/` and do not install
into `.patchmill/skills/`. The source is a new top-level directory:

```text
workflow-scripts/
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
- The existing `scripts/` directory is not used. It holds the development tools
  and tests of this repository, and it does not ship in the npm package.

## Installation

The installed copy is `.patchmill/workflow-scripts/` in each repository, next to
`.patchmill/skills/`. The engine (#498) runs
`.patchmill/workflow-scripts/<host>/<name>` from the base branch in the main
checkout when the `issue` workflow (#499) calls a script. The repository commits
the directory, as it commits `.patchmill/skills/`.

- **Package.** `package.json` `files` gets `workflow-scripts`, and the
  `postInstall` of `nix/package.nix` copies it next to `skills`.
- **Installer.** A new module
  `src/cli/commands/init/workflow-script-installer.ts` exports
  `installWorkflowScripts({ repoRoot, packageRoot })`. It copies
  `<package>/workflow-scripts/` to `.patchmill/workflow-scripts/`, keeps the
  executable bit, and writes the manifest
  `.patchmill/workflow-scripts/patchmill-workflow-scripts.json` (`installedAt`,
  `sources.patchmill`, and `files` with path and SHA-256). Like the skill
  manifest, it is rewritten only when the sources or files change. The copy and
  manifest code moves from `skill-installer.ts` into a shared module
  `managed-tree.ts` that both installers use. It takes file and directory
  mappings, because the skill pack also copies a single upstream `LICENSE` file
  into some skills. The scripts map the whole `workflow-scripts/` directory,
  with its `README.md`, to the destination root. The skill pack output does not
  change.
- **Existing files.** A non-empty `.patchmill/workflow-scripts/` without a
  manifest may hold files of the repository. `patchmill init` and
  `patchmill skills update` both check this before they write anything, refuse
  with the path, and exit 1. An absent or empty directory is a first install.
- **`patchmill init`** installs the scripts after the skills and prints
  `Workflow scripts: <n> written, <m> unchanged`.
- **`patchmill skills update`** updates both trees with the same rules: it
  refuses edited or missing managed files, and removes files that the new
  version dropped. A missing scripts manifest follows **Existing files**. The
  command prints one summary line for each tree.
- **`npm run skills:sync` and `npm run skills:check`** cover both trees in this
  repository, so `.patchmill/workflow-scripts/` can never differ from
  `workflow-scripts/` without a failed check. A difference names the tree it is
  in.
- **Release.** `release-please-config.json` gets an `extra-files` entry for
  `$.sources.patchmill` of
  `.patchmill/workflow-scripts/patchmill-workflow-scripts.json`, as it has for
  the skill manifest. Else the release pull request fails `skills:check`.
- **Superpowers upgrade.** `scripts/update-superpowers.mjs` runs
  `patchmill skills update`, which now also writes the scripts tree. Its
  `trackedRoots` (snapshot, rollback, and changed-file report) and the
  `add-paths` of `.github/workflows/superpowers-upgrade.yml` get
  `.patchmill/workflow-scripts`.

This is a change in `src/cli`, not in the kernel. The kernel behavior does not
change.

## Script contract

### Input

Every script reads these engine variables. Each script fails with exit 2 when a
variable that it needs is empty or not valid.

| Variable            | Value                                                               |
| ------------------- | ------------------------------------------------------------------- |
| `PATCHMILL_ISSUE`   | The issue number, a positive integer.                               |
| `PATCHMILL_RUN_ID`  | The run ID. Scripts do not use it now.                              |
| `PATCHMILL_RUN_DIR` | The run directory. `cleanup` never removes it or its parent.        |
| `PATCHMILL_HOST`    | `github-gh` or `forgejo-tea`. It must match the script's directory. |
| `PATCHMILL_REPO`    | `owner/repo`, the repository that Patchmill pushes to.              |
| `PATCHMILL_BASE`    | The base branch.                                                    |

Scripts also read these run variables:

| Variable                 | Used by                                     | Value                                                                                         |
| ------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `PATCHMILL_BRANCH`       | all scripts except `has-label`, `workspace` | The head branch of the pull request. `workspace` prints it.                                   |
| `PATCHMILL_PR`           | `pr-*` except `planning-pr-create`          | Optional. A pull request number. It wins over the branch lookup. `cleanup` ignores it.        |
| `PATCHMILL_WORKTREE_DIR` | `workspace`, `cleanup`                      | Optional. The worktree directory, relative to the main checkout. The default is `.worktrees`. |
| `PATCHMILL_PR_TITLE`     | `planning-pr-create`                        | Optional. The default is `docs(planning): <issue title>`.                                     |
| `PATCHMILL_TEA_LOGIN`    | Forgejo scripts                             | Optional. The `tea` login. Empty means the default login.                                     |

A script starts in any directory of the repository. It finds the main checkout
as the first entry of `git worktree list --porcelain`, as `cleanupWorkspaces`
does. All Git commands run there.

The GitHub scripts name the repository in each call: `gh api` gets an explicit
`repos/$PATCHMILL_REPO/...` path, because `gh api` has no `--repo` option, and
`gh pr ...` gets `--repo "$PATCHMILL_REPO"`. The Forgejo scripts pass
`--repo "$PATCHMILL_REPO"` to `tea`, and `--login` when `PATCHMILL_TEA_LOGIN` is
set, as `ForgejoHost.run` does.

**Caller obligation.** The caller holds the Issue lock while `workspace` or
`cleanup` runs, as the kernel does today. The scripts do not take a lock.

**Trust.** The engine loads the scripts from the base branch in the main
checkout, never from the agent's worktree (#337, #498). The scripts load `lib/`
from their own directory, so they keep that trust rule.

**Shell rules.** `lib/common.sh` sets `set -euo pipefail`. The scripts do not
trust `set -e` for forge reads. Each adapter function writes its result to a
file that the caller gives, and the caller writes `|| die "<reason>"` after the
call. A failed forge read is therefore exit 2 in every context. Path checks use
a portable `canonical_path` function in `bash` (`cd -P` and `pwd -P` on the
nearest existing ancestor), not GNU `realpath -m`.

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

`bash` 4 or later, `git` 2.38 or later, `jq` 1.6 or later, and `gh` or `tea`. A
script that does not find a tool exits 2 with the tool name.

## Forge adapter

Each adapter defines these `bash` functions. Shared code calls only these
functions for forge data. A read function takes an output file as its first
argument and writes its result there, not on stdout. A write function reads the
text to send from a file. Each function returns non-zero and writes the reason
to stderr when the forge call fails. The caller then exits 2. Each function
decodes JSON with `jq -j` (no added new line), so text keeps its exact bytes.

**NUL characters.** A JSON string can hold U+0000, but a `bash` variable cannot.
A script exits 2 before any write when a body, a title, or stdin that it must
change contains a NUL character. It checks the file with
`tr -d '\000' < f | cmp -s - f`.

| Function                                                    | Result                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `forge_issue_title <out>`                                   | The issue title.                                                                                                                                                                                                                                                                     |
| `forge_issue_state <out>`                                   | `open` or `closed`.                                                                                                                                                                                                                                                                  |
| `forge_issue_labels <out>`                                  | One label name on each line.                                                                                                                                                                                                                                                         |
| `forge_branch_prs <out> <branch>`                           | One line for each pull request whose head is the branch in `PATCHMILL_REPO`: number, state (`open`, `merged`, `closed`), draft (`true`, `false`), base branch, URL, head branch, head repository, and merge commit SHA (`merge_commit_sha`, empty unless merged), separated by tabs. |
| `forge_pr <out> <number>`                                   | The same line for one pull request, with no head filter.                                                                                                                                                                                                                             |
| `forge_pr_body <out> <number>`                              | The pull request body, byte for byte. A null body is empty.                                                                                                                                                                                                                          |
| `forge_set_pr_body <number> <body-file>`                    | It writes the file as the body.                                                                                                                                                                                                                                                      |
| `forge_mark_ready <number>`                                 | It makes the draft ready, with the forge rule.                                                                                                                                                                                                                                       |
| `forge_create_pr <head> <base> <title> <draft> <body-file>` | It creates the pull request with the file as its body. `<draft>` is `true` or `false`.                                                                                                                                                                                               |

The adapters do the forge rules: the Forgejo draft prefix, the Forgejo head
branch from `head.label`, and the GitHub `--draft` option.

## Pull request lookup

Every script that reads a pull request needs `PATCHMILL_BRANCH`. A missing
`PATCHMILL_BRANCH` is exit 2.

- `pr-ready`, `pr-check`, `pr-merged`, and `pr-body-section` honor
  `PATCHMILL_PR`. When it is set, they use that pull request. Its head
  repository must be `PATCHMILL_REPO` (any letter case), and its head branch
  must be `PATCHMILL_BRANCH`, as `ownsPullRequest` requires. Else exit 2. A
  stale or wrong number therefore never acts on another pull request.
- `planning-pr-create` and `cleanup` ignore `PATCHMILL_PR`. They always use the
  branch lookup below.

The branch lookup works like this. List the pull requests whose head is
`PATCHMILL_BRANCH` in `PATCHMILL_REPO`. Ignore a head in a fork. Take the first
open one, then the first merged one, then the first closed one. In each state, a
pull request into `PATCHMILL_BASE` wins. This is `findPullRequest`.

On Forgejo, the head branch name comes from `head.label` when `head.ref` starts
with `refs/pull/`, as `headBranch` in `forgejo-tea.ts` does. A pull request is a
draft when `draft` is true or its title has the work-in-progress prefix.

## Scripts

### `workspace`

Choose the Issue branch and create its worktree. Print `BRANCH=<branch>` and
`WORKTREE=<absolute path>`.

1. Run `git fetch --prune origin`, then `git worktree prune`. The prune removes
   a registration whose directory is gone, as `ensureWorktree` does. A local
   branch keeps its commits, and step 6 adds its worktree again.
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

All preflight checks and reads come before the push: the body check, the lookup,
and the title. A refusal or a failed read in these steps therefore leaves the
remote branch as it was. A failure after the push (the create call or the lookup
of step 7) is exit 2. A second run then pushes nothing new and finds or creates
the pull request.

1. The body is stdin, then a blank line, then `Refs #N`. When stdin is empty,
   the body is `Refs #N` only. When the body has a closing reference to the
   issue (the `closesIssue` rule), exit 2.
2. Look up the open pull request of the branch. Exit 2 when it targets another
   base, closes the issue, or has no `Refs #N` line (`Refs #N` with no digit
   after `N`, any letter case).
3. When step 2 found no pull request, choose the title: `PATCHMILL_PR_TITLE`, or
   `docs(planning): <issue title>` with the title read from the forge.
4. Push the branch with `git push origin refs/heads/<b>:refs/heads/<b>`, from
   the main checkout, without force. A rejected push is exit 2.
5. If step 2 found an open pull request, print it and exit 0. Do not change it.
6. Else create it into `PATCHMILL_BASE`:
   - GitHub:
     `gh pr create --repo <R> --head <b> --base <base> --title <t> --body-file -`,
     with `--draft` for a draft.
   - Forgejo:
     `tea pulls create --head <b> --base <base> --title <t> --description <body>`.
     A draft gets the title `WIP: <t>`.
7. Find the new pull request with the lookup, and print it.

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
  merged pull request, as `wrongTarget` does. A closed pull request already has
  the `closed, not open` gap, and the kernel does not add a target gap for it.
  The scripts keep the kernel's gap texts, so #499 can keep today's comments.
- `The pull request body does not close #N.`

The closing reference rule is `closesIssue`. `lib/body.sh` runs it as one `jq`
`test` on the whole body. The regex is case-sensitive: each ASCII letter of the
keyword and of `owner/repo` becomes a class such as `[cC]`. The `jq` `i` flag
uses Unicode case folding, so `ſ` would match `s` and the lookbehind would
reject `ſFixes`. JavaScript `/i` folds only so that ASCII stays ASCII. The parts
of the regex:

- no ASCII letter, digit, or `_` before the keyword, which is JavaScript `\b`
  before a letter;
- `close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`, `resolves`,
  or `resolved`;
- one or more white-space characters of JavaScript `\s`, as an explicit class:
  tab, new line, vertical tab, form feed, carriage return, space, U+00A0,
  U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, and U+FEFF.
  The `jq` `\s` is ASCII only, so the script does not use it;
- `#N`, or `owner/repo#N` where `owner/repo` is `PATCHMILL_REPO` (any ASCII
  letter case);
- no ASCII digit after `N`.

A `jq` error is exit 2, not a "no" answer. The Forgejo draft prefix uses the
same rules: `JS_SPACE` for `\s`, and ASCII letter classes for the `i` flag.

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
- stdin must not contain the start or the end marker. Else exit 2 before any
  write. Such a section makes the next run fail as malformed.
- The script reads stdin into a temporary file and checks the read status. A
  failed read is exit 2. `forge_pr_body` gives the exact bytes of the body
  (`jq -j`), and the script keeps every byte outside the section, also trailing
  new lines. A read and a write with the same section therefore give the same
  body, and a second run writes nothing.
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
- GitHub writes with `gh pr edit <n> --repo <R> --body-file -`. Forgejo writes
  with `tea api --method PATCH /repos/{owner}/{repo}/pulls/<n>` and a JSON body
  that `jq` encodes, sent with `tea api -d @-`.

### `cleanup`

Remove the worktrees and local branches of the issue after its pull request
merged.

1. Confirm the merge as `mergedIdentity` in `merged-cleanup.ts` does.
   `PATCHMILL_BRANCH` must be an Issue branch of the issue and not a Planning
   branch. Else exit 2. The script ignores `PATCHMILL_PR` and uses the branch
   lookup. The pull request must be merged, target `PATCHMILL_BASE`, and close
   the issue, and the issue must be closed. An open pull request or an open
   issue is exit 1 (not yet). A closed pull request without a merge, or any
   other failed condition, is exit 1 with the reason. A forge error is exit 2.
2. Run `git -c maintenance.auto=false -c gc.auto=0 fetch --prune origin`. This
   updates remote-tracking refs only. The two settings stop the automatic
   `git gc` of a fetch, which can run `git worktree prune` on all registrations.
3. The targets are `PATCHMILL_BRANCH` and each local or registered Planning
   branch of the issue. Each target has the worktree path of `workspace`.
4. Before any removal, check every target as `cleanupWorkspaces` does. A
   registration whose directory is gone is not unsafe: step 6 removes it. Exit
   2, with no worktree, registration, or local branch changed, when a target
   worktree:
   - contains the main checkout, the current directory, `PATCHMILL_RUN_DIR`, the
     parent directory of `PATCHMILL_RUN_DIR` (which holds the Issue lock), or
     another registered worktree;
   - is registered with another branch, or its branch is registered at another
     path; or
   - exists but is not registered.
5. For each target, decide if its local branch is covered. Covered means that no
   change of the branch is lost when the local branch goes. Cleanup never
   removes a remote branch, so a remote ref keeps commits. All Git commands use
   full ref names (`refs/heads/<b>`, `refs/remotes/origin/<b>`), so a tag with
   the same name never counts. A branch is covered when one of these is true:
   - its tip is an ancestor of `refs/remotes/origin/<PATCHMILL_BASE>` (a merge
     commit or a fast-forward);
   - its tip is an ancestor of `refs/remotes/origin/<branch>` (the remote branch
     still holds every commit); or
   - the branch has a merged pull request whose merge commit `M` is a commit
     with one parent, `M` is an ancestor of
     `refs/remotes/origin/<PATCHMILL_BASE>`, and the tree of the tip equals the
     tree of `M`. Every file of the branch is then on the base, byte for byte.
     This covers a squash or a rebase merge whose remote branch is gone, when
     the merged result is exactly the tip. The forge value only names a commit,
     and Git checks it, so a wrong or moved value never makes a branch covered.
     Weaker proofs are not safe: two different changes can have the same patch
     ID, and a three-way merge of `M^` and the tip can hide a local revert of a
     line that the base also changed.

   A target without a local branch is covered. Each branch uses its own merged
   pull request for the third rule: the Issue branch uses the pull request of
   step 1, and a Planning branch uses the branch lookup on its own name. A
   branch with a local change that no ref holds, such as a revert after a squash
   merge or a commit after the merge, is never covered. A tree of `M` that
   differs from the tip (for example, because the base got another change first)
   fails only the third rule. When the two ancestor rules also fail, the branch
   is not covered, whatever the merge method; a person decides. The rule
   protects content, not branch history. Step 5 finishes for every target before
   step 6 removes anything. A forge or Git failure in step 5 is therefore exit 2
   with no change.

6. For each target in order:
   - A registered worktree with uncommitted changes: keep the worktree and the
     branch. Print `Kept worktree <path>: it has uncommitted changes.`
   - A branch that is not covered: keep the worktree and the branch. Print
     `Kept branch <branch>: it has commits that no remote branch has.`
   - Else remove what exists. A registered target worktree:
     `git worktree remove <path>` on its exact registered path, without
     `--force`. Git accepts a registration whose directory is gone, and keeps a
     locked worktree. Then a local branch: `git branch -D <branch>`. The script
     never runs `git worktree prune`, because it acts on all registrations.
7. Exit 1 when something was kept. Else exit 0. A Git failure on one target is
   reported and the script continues with the next target, then exits 2.

The coverage check of step 5 is stricter than the kernel. `cleanupMergedIssue`
removes a clean worktree and its branch after the merge, also when the branch
has a later local commit. The script keeps such a branch, because a person must
decide about work that no ref holds. `git branch -D` is still necessary for a
covered branch: a squash merge leaves it unmerged in Git terms, so `-d` fails.

## Proof

Tests use `node:test` and run under `npm test`. They live in `scripts/`, which
the existing `scripts/*.test.mjs` pattern picks up, so the tests do not ship. A
test helper:

- creates a temporary bare origin, a main checkout, and its worktrees with real
  Git;
- puts a fake `gh` and a fake `tea` first on `PATH`. Each fake reads a JSON
  state file with issues and pull requests, answers the calls that the scripts
  make, changes the state for write calls, and records each call. An unknown
  call exits with an error, so a test sees each new forge call.
- returns forge JSON, which the scripts decode with the real `jq`. The tests
  therefore run each real filter. The tests need `jq`, so the Nix build check
  and the devenv shell get it.

The tests prove these behaviors for each forge where the forge matters:

- `workspace` creates the worktree from the base, reuses a remote branch, reuses
  a local branch, reuses a registered worktree, recreates a worktree whose
  directory is gone without losing its local commit, and fails for two branches,
  a wrong registration, and a non-empty path. A second run gives the same
  output.
- The branch that `workspace` prints equals `branchName()` from
  `src/kernel/names.ts` for a table of ASCII titles, including an empty slug and
  the 48-character cut.
- `has-label` gives 0, 1, and 2 as the contract says, with a match that ignores
  letter case.
- `planning-pr-create` pushes, creates a ready or draft pull request into a base
  that is not `main`, reuses an open one, and refuses a body that closes the
  issue, an open pull request that closes it or has no `Refs #N`, and an open
  pull request into another base. In each refusal test, the local branch is one
  commit ahead of origin, and origin is unchanged after the run.
- `pr-ready` marks a draft ready on GitHub, removes each kind of prefix on
  Forgejo, leaves a ready pull request alone, and fails for a Forgejo draft
  without a prefix.
- `pr-check` passes a good pull request and prints each gap. A test table
  compares the closing reference answer of `pr-check` with `closesIssue` from
  `src/kernel/verify.ts`, also for a new line and a no-break space between the
  keyword and `#N`, a letter before the keyword, `ſFixes`, `KFixes` (Kelvin
  sign), `cloſes`, `#70`, and another repository.
- A `PATCHMILL_PR` whose head is another branch or a fork is exit 2. Each of the
  six scripts that read a pull request exits 2 without `PATCHMILL_BRANCH`.
  `planning-pr-create` ignores a stale `PATCHMILL_PR`.
- `pr-merged` gives 0, 1, and 3 with `PR_STATE`, and 1 when no pull request
  exists.
- `pr-body-section` appends, replaces, writes nothing when the body is the same,
  fails for malformed markers, and refuses stdin that contains a marker, and a
  body or stdin with a NUL character. A test compares its output for the cost
  marker with `upsertRunCostSection`.
- `cleanup` refuses before a merge, for a merge that does not close the issue,
  for an open issue, and for a stale `PATCHMILL_PR`, with no local change. It
  removes worktrees and local branches after a merge commit, after a squash
  merge with the remote branch kept, and after a squash merge with the remote
  branch deleted. With the remote branch deleted, it keeps the branch when the
  forge reports a merge commit that is not on the base, or that has another
  change, also one with the same patch ID. It keeps a dirty worktree, keeps a
  branch with a local commit that no remote has (also a revert after a squash
  merge), checks the branch and not a tag with the same name, removes a target
  whose directory is gone, leaves an unrelated stale registration alone even
  when automatic `git gc` would prune it, makes no change when the Planning pull
  request read fails, refuses unsafe targets (also a symlink to the main
  checkout and the run directory), and exits 0 on a second run.
- A table test runs every entry script of both forges with a missing required
  variable, with a failed first forge call, and, where a script reads more than
  once before it writes, with a failed last read. Each gives exit 2, a reason on
  stderr, empty stdout, no forge write, no push, and no new worktree or local
  branch. Only `git fetch` may have run, and `git worktree prune` in
  `workspace`.
- `installWorkflowScripts` installs every file with its executable bit, writes
  the manifest, and reports everything unchanged on a second run. The skill pack
  tests pass without a change after the move to `managed-tree.ts`.
- `patchmill init` installs both trees. `patchmill skills update` updates both,
  removes a dropped script, refuses an edited script, and installs into an
  absent directory. Both commands refuse a non-empty directory without a
  manifest and leave its bytes unchanged.
- The release configuration test lists the new manifest.
- A Superpowers upgrade that fails after `skills update` wrote a new scripts
  tree restores the tracked files of `.patchmill/workflow-scripts/` as they
  were: files that the run added are removed. Like the other tracked roots,
  rollback restores files only, not empty directories. An empty
  `.patchmill/workflow-scripts/` from before the run may be gone after a
  rollback. Git does not track empty directories, so this loses nothing.
- `skills:check` fails when an installed script differs from `workflow-scripts/`
  or is missing, and passes after `skills:sync`.
- `.patchmill/skills/patchmill-workflow-scripts/` does not exist.

## Visual explanation

The diagram shows how a later engine step reaches a Shared script, and which
parts this issue builds.

```mermaid
flowchart LR
  subgraph later["Later issues (#498, #499)"]
    E[Engine step<br/>command, wait, guard]
  end
    subgraph pack["workflow-scripts/ → .patchmill/workflow-scripts/ (this issue)"]
    G[github-gh/&lt;name&gt;]
    F[forgejo-tea/&lt;name&gt;]
    L[lib/*.sh<br/>names, workspace,<br/>cleanup, body splice]
  end
  E -- "PATCHMILL_* env, args, stdin" --> G
  E -- "PATCHMILL_* env, args, stdin" --> F
  G -- "sources" --> L
  F -- "sources" --> L
    L -- "forge-github-gh.sh" --> GHC[gh CLI + jq]
  L -- "forge-forgejo-tea.sh" --> TEAC[tea CLI + jq]
  GHC --> GH[(GitHub)]
  TEAC --> FJ[(Forgejo)]
  L -- git --> R[(Main checkout<br/>and worktrees)]
  T[Tests: fake gh and tea<br/>first on PATH] -. "replace" .-> GHC
  T -. "replace" .-> TEAC
  G -. "stdout KEY=value<br/>exit 0/1/2/3" .-> E
  F -. "stdout KEY=value<br/>exit 0/1/2/3" .-> E
```

The entry scripts only load `lib/` and their forge adapter. The adapter is the
forge seam. Tests replace the CLI behind it through `PATH`. The engine loads all
of it from the base branch in the main checkout.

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
