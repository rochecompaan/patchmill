# Find merged planning pull requests after Forgejo deletes the head branch

Issue: [#440](https://github.com/rochecompaan/patchmill/issues/440)

## Intent

A merged planning pull request is the approval of its gate. The approval must
stay valid when the host deletes the head branch after the merge. Then the next
`run-once` continues with the next stage from the base branch.

## Current behavior

The kernel finds the pull request of a planning branch through one rule.
`findPullRequest` in `src/kernel/pull-request.ts` asks the host for the pull
requests of the branch name. Then it keeps the pull requests that
`ownsPullRequest` accepts: `headBranch` must equal the branch name, and
`headRepository` must equal the push repository.

`planningWorkspace` in `src/kernel/planning-workspace.ts` already supports a
deleted head branch. When no remote branch exists for a stage, `stageBranch`
tries candidate names from the slugs of the other stage, the base artifacts, the
issue title, and the empty slug. A merged pull request for one of these
candidates passes the gate. The fake hosts in the kernel tests do not change
`headBranch` after a branch deletion, so these tests pass.

The Forgejo adapter `src/host/forgejo-tea.ts` breaks this. `mapPull` copies
`head.ref` into `headBranch`, and `listPullRequests` filters on `head.ref`. When
the head branch is gone, Forgejo (and Gitea) reports `head.ref` as
`refs/pull/N/head`. The branch name stays only in `head.label`. Thus
`listPullRequests(branch)` returns no pull request. The stage stays at the gate.
The verification in `src/kernel/verify.ts` then reports "The remote branch does
not exist. No planning pull request exists for the branch." and labels the issue
`needs-info`.

The GitHub adapter does not have this problem. `gh pr list --head <branch>`
finds a merged pull request after the branch deletion, and `headRefName` keeps
the branch name. A check against this repository confirmed it: the head branch
of pull request #437 is deleted, and the command still returns the merged pull
request with its branch name. The GitHub open pull request parser in
`src/host/github-open-pulls.ts` reads REST `head.ref`, which GitHub also keeps.

## Goals

- The Forgejo adapter reports the original head branch name of a pull request
  after the head branch is deleted.
- `listPullRequests(branch)` on Forgejo returns merged and closed pull requests
  whose head branch was `branch` and is now deleted.
- A merged planning pull request with a deleted head branch passes its gate. The
  run continues with the next stage.

## Non-goals

- No change to the GitHub adapter. It already keeps the branch name.
- No change to `findPullRequest`, `ownsPullRequest`, or `planningWorkspace`.
  They already handle a deleted branch when the adapter reports the true branch
  name.
- No lookup by document path on the base branch. The issue offers it as an
  alternative. The branch-name lookup is sufficient and keeps one identity rule
  for pull requests.
- No new handling for a remote planning branch with a different slug for the
  same stage. That state occurs only after the manual workaround pushes a branch
  with a wrong name. Without the workaround, no remote branch exists after the
  merge, and `stageBranch` tries all known slugs, including the empty slug. To
  recover an issue in that state after the upgrade, delete the stray remote
  planning branch. The next run then finds the merged pull request.
- No cleanup of a stale local planning worktree or branch. The issue says that
  they do not cause the problem. `planningWorkspace` reads only remote branches.

## Design

### Head branch name in the Forgejo adapter

Add `label?: string` to the `head` field of `RawPull` in
`src/host/forgejo-tea.ts`. Add a small private function, for example
`headBranch(raw)`, that returns the head branch name:

1. If `head.ref` does not start with `refs/pull/`, return `head.ref`. This keeps
   the current behavior for each pull request whose branch exists.
2. Else, if `head.label` is a non-empty string, return `head.label` after the
   last `:`. Forgejo gives the bare branch name. A Git branch name cannot
   contain `:`, so removing an `owner:` prefix is safe if a host version adds
   one.
3. Else, return `head.ref`. The pull request then matches no branch name. This
   is the current behavior, and it is safe.

`mapPull` sets `headBranch` from this function. `listPullRequests` filters on
the mapped `headBranch`, not on `raw.head.ref`. `listOpenPullRequests` uses
`mapPull`, so an open pull request with a deleted branch also gets its true
name. Other users of `headBranch` get the same correct name: the web board
projection in `src/web/board-projection.ts` and the merge conflict check in
`src/kernel/merge-conflicts.ts`. The conflict check now sees an open pull
request whose branch was deleted. It then reports a failed check for that pull
request, not a silent skip. This state is rare, and the report is acceptable.

`headRepository` does not change. Forgejo keeps `head.repo` after the branch
deletion while the head repository exists. `ownsPullRequest` therefore still
accepts the pull request.

### Interface

The `Host.listPullRequests` contract in `src/host/types.ts` says: "Pull requests
into this repository whose head branch is named `branch`". The fix makes the
Forgejo adapter obey this contract for deleted branches. Update the comment to
say that the head branch can be deleted, and that `headBranch` is the original
name in that case. No type changes.

### Run flow after the fix

1. A human merges the spec pull request in the web interface. Forgejo deletes
   `agent/issue-N-<slug>--spec`.
2. `selectWorkspace` in `src/kernel/facts.ts` finds no remote branch for the
   spec stage.
3. `stageBranch("spec")` tries the candidate names. `findPullRequest` now gets
   the merged pull request for the original name, because the adapter reports
   `headBranch` from `head.label`.
4. The spec stage goes into `merged`. The run selects the next stage from the
   base branch.

## Architecture and domain

This change does not define or change architecture. It corrects one host adapter
behind the existing `Host` seam, so that the adapter obeys its current
interface. Domain modeling and codebase design do not apply. The domain terms
**Planning pull request** and gate approval in `GLOSSARY.md` do not change.

## Frontend design

Frontend design does not apply. The change is in a backend host adapter.

## Companion artifacts

None.

## Visual explanation

The diff shows the change in the Forgejo adapter's mapping of the head branch:

```diff
 mapPull(raw)
-  headBranch = raw.head.ref            # "refs/pull/N/head" after deletion
+  headBranch = headBranch(raw)
+
+headBranch(raw)
+  if raw.head.ref does not start with "refs/pull/"
+    return raw.head.ref                # branch still exists
+  if raw.head.label is a non-empty string
+    return text after the last ":" in raw.head.label
+  return raw.head.ref                  # no name known: match nothing

 listPullRequests(branch)
-  keep raw where raw.head.ref == branch
+  keep pr where mapPull(raw).headBranch == branch
```

```mermaid
sequenceDiagram
    participant K as planningWorkspace
    participant F as findPullRequest
    participant H as ForgejoHost
    participant A as Forgejo API
    K->>F: candidate agent/issue-N-slug--spec
    F->>H: listPullRequests(branch)
    H->>A: GET pulls?state=all
    A-->>H: head.ref=refs/pull/7/head, head.label=agent/issue-N-slug--spec
    H-->>F: headBranch=agent/issue-N-slug--spec, state=merged
    F-->>K: merged planning pull request
    K->>K: spec gate passed, select next stage
```

## Acceptance

1. On Forgejo, `listPullRequests(branch)` returns a merged pull request whose
   `head.ref` is `refs/pull/N/head` and whose `head.label` is `branch`, with
   `headBranch` equal to `branch`. Verify with a test in
   `src/host/forgejo-tea.test.ts`.
2. `listPullRequests(branch)` does not return a pull request whose label is a
   different branch. Verify with the same test.
3. A pull request whose branch exists keeps `headBranch` equal to `head.ref`.
   The existing tests in `src/host/forgejo-tea.test.ts` verify it.
4. `listOpenPullRequests` maps an open pull request with a deleted branch to its
   label name. Verify with a test in `src/host/forgejo-tea.test.ts`.
5. A merged planning pull request with a deleted head branch on Forgejo passes
   its gate in `planningWorkspace`. Verify with a test that connects a real
   `ForgejoHost` with a recording runner to `planningWorkspace`.
6. `npm test` and `npm run lint` pass.

## Left to the builder

- The exact name and place of the private head branch function.
- The test fixture shapes, if they follow the existing tests.

## Calls the planner made

- Fix only the Forgejo adapter. The GitHub adapter keeps the name, as the check
  against pull request #437 shows.
- Use `head.label` only when `head.ref` is a `refs/pull/` reference. This keeps
  the current behavior for each pull request whose branch exists.
- Keep the different-slug branch case out of scope. The maintainer chose a
  recovery note: delete the stray remote planning branch.
- Do not add a lookup by document path. One identity rule for pull requests
  stays in `findPullRequest`.

## Planning review

### Pass 1

- Scope: specification and implementation plan together (other document:
  `docs/plans/2026-11-28-issue-440-run-does-not-advance-after-a-merged-planning-pr-plan.md`).
- Reviewer: canonical `reviewer` agent, model `claude-bridge/claude-opus-5-5`,
  thinking `high`, base revision `879a7a0`.
- Reviewed body SHA-256: the initial pass read the uncommitted drafts. Their
  hashes were not recorded before the accepted suggestion edits below.
- Survey: the defect is in `mapPull` and `listPullRequests` in
  `src/host/forgejo-tea.ts`. `findPullRequest` and `planningWorkspace` already
  handle a deleted branch. The GitHub adapter keeps `headRefName`. The reviewer
  applied the plan in a scratch copy: the four new tests fail before the fix and
  pass after it. Types, ESLint, and Prettier pass.
- Findings: no blockers.
  - S1 (spec, suggestion): the merge conflict check also reads `headBranch`.
    Accepted: the spec names this consumer and accepts its effect.
  - S2 (spec, suggestion): an issue stuck after the workaround with a
    different-slug branch stays stuck. Maintainer ruling: keep it out of scope
    and add a recovery note. Accepted: the spec non-goal gives the recovery
    step.
  - S3 (plan, suggestion): the revert step in Task 2 depends on the commit
    layout. Accepted: Task 2 restores from `879a7a0` and checks `git status`.
- Inspection limits: no live Forgejo check of `head.label`; the evidence is the
  maintainer comment. No `node_modules` in the worktree; the reviewer used the
  main checkout's modules in a scratch copy.
- Confirmation: not required, because no blocker was found. The edits apply only
  accepted suggestions.
- Final body SHA-256:
  `d5af080a9010e13abbe0da89721f08a804e57147e23da5fdd825c71a20f79735`.
- Outcome: `ready`.
