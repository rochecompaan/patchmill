# Shared workflow scripts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement
> this plan task-by-task in this session. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** Ship eight `bash` Shared scripts for `gh` and `tea` in the skill pack,
with tests against fake forges, and no kernel change.

**Architecture:** `skills/patchmill-workflow-scripts/` holds `lib/` (shared
logic and one forge adapter per forge) and two entry directories, `github-gh/`
and `forgejo-tea/`, with the same eight script names. Tests in `scripts/` run
the real scripts against real temporary Git repositories and a fake `gh` or
`tea` on `PATH`.

**Tech Stack:** `bash` 4+, `git` 2.38+, `gh`, `tea`, `jq`, `node:test`.

**Spec:**
[`docs/specs/2026-12-18-issue-497-ship-shared-workflow-scripts-for-forge-actions-design.md`](../specs/2026-12-18-issue-497-ship-shared-workflow-scripts-for-forge-actions-design.md)

**Inputs:** the spec above, its `## Visual explanation`, `GLOSSARY.md` (Shared
script), and the Decided design of #337. There is no mockup, no HTML companion,
and no spec explainer.

**Execution:** inline, with the `executing-plans` skill. The implementation
review runs through `pr-review-loop`, as the implementation skill says.

## Global Constraints

- Scripts run under `bash`. `lib/common.sh` sets `set -euo pipefail` and
  `shopt -s inherit_errexit`.
- Path checks use `canonical_path` from `lib/common.sh`, never GNU
  `realpath -m`.
- `gh api` calls use explicit `repos/$PATCHMILL_REPO/...` paths. `gh pr` calls
  use `--repo "$PATCHMILL_REPO"`. `tea` calls use `--repo` and, when set,
  `--login "$PATCHMILL_TEA_LOGIN"`.
- The caller holds the Issue lock for `workspace` and `cleanup`. Scripts take no
  lock.
- stdout carries only `KEY=value` lines: `BRANCH`, `WORKTREE`, `PR`, `PR_URL`,
  `PR_STATE`. All other text goes to stderr.
- Exit codes: 0 yes or done, 1 no or not yet, 2 error, 3 only for `pr-merged`
  closed.
- Engine variables: `PATCHMILL_ISSUE`, `PATCHMILL_RUN_ID`, `PATCHMILL_RUN_DIR`,
  `PATCHMILL_HOST`, `PATCHMILL_REPO`, `PATCHMILL_BASE`. Run variables:
  `PATCHMILL_BRANCH`, `PATCHMILL_PR`, `PATCHMILL_WORKTREE_DIR` (default
  `.worktrees`), `PATCHMILL_PR_TITLE`, `PATCHMILL_TEA_LOGIN`.
- `PATCHMILL_HOST` must equal the entry script's directory name. Else exit 2.
- Never force-push. Never remove a dirty worktree.
- Do not change kernel behavior. The only `src/` change is one entry in
  `PATCHMILL_SKILLS`.
- After `skills/` changes: `npm ci`, `npm run skills:sync`, commit
  `.patchmill/skills`.
- `nix/package.nix` changes, so run `nix build .#patchmill`.

## Review Focus

1. A forge call that fails must give exit 2, never 1, so a wait step does not
   wait forever. Task 7 runs this case for every entry script.
2. `cleanup` must never remove work that no merge holds: a stale `PATCHMILL_PR`,
   a non-closing merge, or a local commit after the merge. Task 6 tests each
   case with no local change.
3. A pull request title or body with quotes, new lines, `$`, or Unicode must
   reach the forge unchanged. Task 4 and Task 5 pass such a body and title.
4. A body with `Refs #70`, `Closes #70`, or `Fixes` and `#7` on two lines must
   give the kernel's answer. Task 3 tests these through `pr-check`, and Task 5
   through `planning-pr-create`.
5. A second run of each write script must do no second write. Tasks 2, 4, 5, and
   6 assert the recorded fake calls of the second run.

---

### Task 1: Foundation, fixture, and `has-label`

**Files:**

- Create: `skills/patchmill-workflow-scripts/README.md`
- Create: `skills/patchmill-workflow-scripts/lib/common.sh`
- Create: `skills/patchmill-workflow-scripts/lib/names.sh`
- Create: `skills/patchmill-workflow-scripts/lib/forge-github-gh.sh`
- Create: `skills/patchmill-workflow-scripts/lib/forge-forgejo-tea.sh`
- Create: `skills/patchmill-workflow-scripts/{github-gh,forgejo-tea}/has-label`
- Create: `scripts/workflow-scripts-fixture.mjs`
- Create: `scripts/workflow-scripts-fakes/fake-gh.mjs`,
  `scripts/workflow-scripts-fakes/fake-tea.mjs`
- Create: `scripts/workflow-scripts-label.test.mjs`
- Modify: `src/cli/commands/init/skill-installer.ts` (add
  `"patchmill-workflow-scripts"` to `PATCHMILL_SKILLS`)
- Modify: `nix/package.nix` (`nativeCheckInputs = [ jq ]`, with `jq` in the
  function arguments), `devenv.nix` (`pkgs.jq` in `packages`)

**Interfaces:**

- Produces in `lib/common.sh`:
  - `die <message>`: print to stderr, exit 2.
  - `need_tool <name>...`: exit 2 with `<name> is not installed` when a tool is
    missing.
  - `require_env <NAME>...`: exit 2 with `<NAME> is not set` when empty.
    - `canonical_path <path>`: prints the absolute path with symlinks of the
      nearest existing ancestor resolved (`cd -P`, `pwd -P`), and the missing
      rest appended.
  - `load_context <host>`: checks the engine variables (`PATCHMILL_ISSUE` a
    positive integer, `PATCHMILL_REPO` as `owner/repo`, `PATCHMILL_HOST` equal
    to `<host>`), sets `MAIN_CHECKOUT` from the first
    `git worktree list --porcelain` entry, and sources `lib/forge-<host>.sh`.
  - `emit <KEY> <value>`: prints `KEY=value` on stdout. A value with a new line
    is an error.
- Produces in `lib/names.sh`:
  - `slugify <title>`: the `slugify` rule, with `LC_ALL=C`.
  - `issue_branch_name <issue> <title>`, `is_issue_branch <issue> <branch>`,
    `is_planning_branch <issue> <branch>`, `worktree_dir_name <branch>`.
- Produces the adapter functions of the spec's Forge adapter table. In this task
  implement `forge_issue_title`, `forge_issue_state`, and `forge_issue_labels`:
  - gh: `gh api "repos/$PATCHMILL_REPO/issues/$PATCHMILL_ISSUE"` with
    `--jq .title`, `--jq .state`, and `--jq '.labels[].name'`.
  - tea:
    `tea api --repo "$PATCHMILL_REPO" [--login L] "/repos/{owner}/{repo}/issues/$N"`,
    then `jq -r`.
  - An adapter call goes through one wrapper per forge (`gh_call`, `tea_call`)
    that turns a non-zero exit into `die "<tool> <args> failed: <stderr>"`.
- Produces in `scripts/workflow-scripts-fixture.mjs`:
  `createScriptFixture({ host, issue = 7, title, labels = [], pulls = [] })`. It
  returns
  `{ root, origin, env, run(name, args = [], { stdin, env }), git(args, cwd = root), state(), update(fn), calls(), failNext(pattern) }`.
  `run` resolves to `{ code, stdout, stderr }`. The state file holds
  `{ repo: "acme/widgets", issues: { [n]: { title, labels } }, pulls: [{ number, state, merged, draft, title, body, head, headRepo, headLabel, base, url }] }`.
  `root` is a main checkout with a bare `origin` that has `main`.
- The fakes answer only the calls in this plan and exit 1 with `unknown call`
  for others. Fake `gh` pipes its JSON through `jq -r <expr>` when `--jq` is
  present. Fake `gh` returns GitHub REST pull JSON (`merged_at`, `draft`,
  `head.ref`, `head.repo.full_name`, `base.ref`, `html_url`). Fake `tea` returns
  Forgejo pull JSON (`merged`, `draft`, `head.ref`, `head.label`,
  `head.repo.full_name`). `failNext(pattern)` makes the next call that matches
  the argv text exit 1 with `boom` on stderr.

- [ ] **Step 1: Write the failing tests** in
      `scripts/workflow-scripts-label.test.mjs`, one loop over both hosts:
  - `has-label exits 0 for a label in another letter case`: labels
    `["Spec-Explainer"]`, arg `spec-explainer`: `code === 0`, `stdout === ""`.
  - `has-label exits 1 for a missing label`: `code === 1`.
  - `has-label exits 2 for an empty label`: `code === 2`, stderr names the
    usage.
  - `has-label exits 2 when PATCHMILL_ISSUE is missing`: stderr has
    `PATCHMILL_ISSUE`.
  - `has-label exits 2 when PATCHMILL_HOST names the other forge`.
    - `has-label exits 2 when the forge call fails`: `failNext("issues/7")`,
      stderr has `boom`.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-label.test.mjs`.
      Expected: FAIL, the scripts do not exist.
- [ ] **Step 3: Implement** the files above. Each entry script is: resolve `LIB`
      from `${BASH_SOURCE[0]}`, source `common.sh`, run
      `load_context <dir name>`, then the command. Make entry scripts executable
      (`chmod +x`). Write `README.md` with the contract tables of the spec
      (input, output, exit codes, prerequisites, adapter functions).
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(skills): add shared workflow script foundation     and has-label`.

### Task 2: `workspace`

**Files:**

- Create: `skills/patchmill-workflow-scripts/lib/workspace.sh`
- Create: `skills/patchmill-workflow-scripts/{github-gh,forgejo-tea}/workspace`
- Create: `scripts/workflow-scripts-workspace.test.mjs`

**Interfaces:**

- Consumes: `load_context`, `emit`, `issue_branch_name`, `is_issue_branch`,
  `is_planning_branch`, `worktree_dir_name`, `forge_issue_title`.
- Produces: `cmd_workspace` in `lib/workspace.sh`, and `worktree_path <branch>`
  (absolute path under `$MAIN_CHECKOUT/${PATCHMILL_WORKTREE_DIR:-.worktrees}`),
  and `worktree_registrations` (path and branch pairs from
  `git worktree list --porcelain -z`), which Task 6 uses.

- [ ] **Step 1: Write the failing tests** (both hosts):
  - `creates the Issue branch from the base`: title `"Ship it"`. stdout is
    `BRANCH=agent/issue-7-ship-it\nWORKTREE=<root>/.worktrees/agent-issue-7-ship-it\n`.
    `git -C <worktree> rev-parse HEAD` equals `origin/main`.
  - `reuses the one remote Issue branch`: push `agent/issue-7-old-title` to
    origin, then run. `BRANCH=agent/issue-7-old-title`. The new local branch
    tracks `origin/agent/issue-7-old-title`. No title call in `calls()`.
  - `ignores Planning branches`: origin also has `agent/issue-7-x--spec`.
  - `does not take another issue's branch`: origin has `agent/issue-70-x`.
  - `reuses a local branch` and `reuses a registered worktree`: second run gives
    the same stdout, exit 0, and no new `git worktree` entry.
  - `fails for two remote Issue branches`: exit 2, stderr lists both.
  - `fails for a registered worktree on another branch` and
    `fails for a non-empty unregistered path`: exit 2.
    - `honors PATCHMILL_WORKTREE_DIR`: `"wt"` gives `WORKTREE=<root>/wt/...`.
  - `recreates a worktree whose directory is gone`: add a local commit in the
    worktree, delete the directory with `rm -rf`, run again: exit 0, the
    worktree exists, and its `HEAD` is the local commit.
  - `prints the branch of branchName`: for titles `"Ship shared scripts!"`,
    `""`, `"!!!"`, `"Ünïcödé title"`, `"a".repeat(60)`, and a 47-letter word
    plus `" b"`, a fresh fixture per title prints `BRANCH=` equal to
    `branchName(7, title)` from `../src/kernel/names.ts`.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-workspace.test.mjs`.
      Expected: FAIL.
- [ ] **Step 3: Implement `cmd_workspace`** with the spec's six steps. Use
      `git for-each-ref --format='%(refname:strip=3)' refs/remotes/origin/` and
      `refs/heads/` (strip 2), and `git worktree list --porcelain -z` for
      registrations. Compare paths with `canonical_path`.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(skills): add the workspace shared script`.

### Task 3: Pull request lookup, `pr-merged`, and `pr-check`

**Files:**

- Create: `skills/patchmill-workflow-scripts/lib/pr.sh`,
  `skills/patchmill-workflow-scripts/lib/body.sh`
- Create: `{github-gh,forgejo-tea}/pr-merged`,
  `{github-gh,forgejo-tea}/pr-check`
- Modify: both forge adapters (`forge_branch_prs`, `forge_pr`, `forge_pr_body`)
- Create: `scripts/workflow-scripts-pr-state.test.mjs`

**Interfaces:**

- Produces in `lib/pr.sh`: `find_pr [branch]`. It sets `PR_NUMBER`, `PR_STATE`,
  `PR_DRAFT`, `PR_BASE`, `PR_URL`, `PR_HEAD`, `PR_HEAD_REPO`, `PR_HEAD_SHA`, or
  leaves `PR_NUMBER` empty. Without an argument it uses `PATCHMILL_PR` first,
  checked against `PATCHMILL_REPO` and `PATCHMILL_BRANCH` (exit 2 on a
  mismatch), else `forge_branch_prs "$PATCHMILL_BRANCH"`. With a branch argument
  it ignores `PATCHMILL_PR`. The order is open, merged, closed, and the base
  first in each state. Also `cmd_pr_merged` and `cmd_pr_check`.
- Produces in `lib/body.sh`: `closes_issue <body>`. It returns 0 when the body
  closes `PATCHMILL_ISSUE` by the `closesIssue` rule.
- gh adapter:
  `gh api --paginate "repos/$R/pulls?state=all&head=$OWNER:$B&per_page=100"`
  with a `--jq` filter that keeps `head.ref == $B` and `head.repo.full_name`
  equal to `$R` (any letter case), and prints the tab line (`head.sha` is the
  head SHA). `merged_at != null` means `merged`. `forge_pr` uses
  `gh api "repos/$R/pulls/<n>"`.
- tea adapter: `tea api` on
  `/repos/{owner}/{repo}/pulls?state=all&page=P&limit=50` until a short page.
  Head branch from `head.label` after the last `:` when `head.ref` starts with
  `refs/pull/`. Draft is `draft == true` or the title matches the draft prefix
  (`jq test("^\\[?(draft|wip)\\]?\\s*[:\\-\\s]"; "i")`).

- [ ] **Step 1: Write the failing tests** (both hosts):
  - `pr-merged reports merged, open, and closed`: `PR_STATE=merged` exit 0,
    `PR_STATE=open` exit 1, `PR_STATE=closed` exit 3.
  - `pr-merged waits when no pull request exists`: exit 1, stderr says so,
    stdout empty.
  - `pr-merged fails for a merge into another base`: exit 2.
  - `lookup prefers open over merged and the base in a state`.
  - `lookup ignores a fork head` (`headRepo: "fork/widgets"`).
    - `PATCHMILL_PR wins over the branch`.
  - `PATCHMILL_PR with another head branch or a fork head is exit 2`.
  - Forgejo only: `lookup finds a deleted head through head.label`.
  - `pr-check passes an open ready pull request that closes the issue`: exit 0.
  - `pr-check prints each gap`: a closed draft into `dev` without a closing
    reference gives exit 1 and the stderr lines
    `The pull request is closed, not open.`, `The pull request is a draft.`,
    `The pull request body does not close #7.`. (`wrongTarget` skips a closed
    one.) An open one into `dev` adds `The pull request targets dev, not main.`.
  - `pr-check closing references`: `Fixes #7`, `closes acme/widgets#7`,
    `RESOLVED #7`, and `"Fixes\n#7"` pass. `Refs #7`, `Closes #70`,
    `Closes other/repo#7` fail.
  - Forgejo only: `pr-check treats a WIP title as a draft`.
  - `pr-check exits 2 when the forge fails`.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-pr-state.test.mjs`.
      Expected: FAIL.
- [ ] **Step 3: Implement** `lib/pr.sh`, `lib/body.sh` (`closes_issue` with
      `printf '%s' "$body" | grep -Eiqz` and the pattern
      `(^|[^[:alnum:]_])(close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)[[:space:]]+(<repo>)?#<N>([^0-9]|$)`,
      with the regex characters of `<repo>` escaped), the adapter functions, and
      the four entry scripts.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(skills): add pr-merged and pr-check shared scripts`.

### Task 4: `pr-ready` and `pr-body-section`

**Files:**

- Modify: `lib/pr.sh` (`cmd_pr_ready`, `cmd_pr_body_section`), `lib/body.sh`
  (`splice_section <marker> <body> <content>`), both adapters
  (`forge_mark_ready`, `forge_set_pr_body`)
- Create: `{github-gh,forgejo-tea}/pr-ready`,
  `{github-gh,forgejo-tea}/pr-body-section`
- Create: `scripts/workflow-scripts-pr-edit.test.mjs`

**Interfaces:**

- gh: `gh pr ready <n> --repo R`, and `gh pr edit <n> --repo R --body-file -`.
- tea: read the title, strip the prefix with the same `jq` pattern, then
  `sub("^\\s+"; "")`, and send `{"title": ...}`. The body write sends
  `jq -n --arg body "$body" '{body: $body}'` to
  `tea api --method PATCH "/repos/{owner}/{repo}/pulls/<n>" -d @-`.
- `splice_section` prints the new body. It keeps the body bytes outside the
  section, including trailing new lines. Read stdin with `cat > "$tmp"` and
  check its status, then read the file with a sentinel
  (`content=$(cat "$tmp"; printf x); content=${content%x}`). Read the body the
  same way from `forge_pr_body`; `inherit_errexit` makes a failed forge read
  stop the script.

- [ ] **Step 1: Write the failing tests** (both hosts unless noted):
  - `pr-ready marks a draft ready`: GitHub records `pr ready 12`, state draft
    false. Forgejo titles `WIP: Add x`, `[WIP] Add x`, `Draft - Add x`,
    `wip:Add x` all become `Add x`.
  - `pr-ready leaves a ready pull request alone`: exit 0, no write call.
  - `pr-ready fails for a closed pull request`: exit 2.
  - Forgejo only: `pr-ready fails for a draft flag without a prefix`: exit 2,
    stderr has `no known work-in-progress prefix`.
  - `pr-body-section appends a section`: body `"Intro"`, stdin `"Cost\n"`,
    marker `patchmill-run-cost`: the body is
    `"Intro\n\n<!-- patchmill-run-cost:start -->\n\nCost\n\n<!-- patchmill-run-cost:end -->"`.
  - `pr-body-section replaces a section and keeps the text after it`.
  - `pr-body-section matches upsertRunCostSection`: for bodies `""`, `"a\n"`,
    `"a\n\n"`, `"a"`, and a body with an old section, compare the result with
    `upsertRunCostSection(body, report)` from `../src/kernel/pr-cost.ts`. The
    stdin is the text between the markers of that result, without the blank
    lines next to the markers.
  - `pr-body-section keeps quotes, $, new lines, and Unicode`: stdin
    `"\"q\" $HOME é\n\nline"` arrives in the stored body unchanged.
  - `pr-body-section does not write an equal body`: second run, no write call.
  - `pr-body-section rejects malformed markers` (two starts, end before start)
    and a bad marker name (`"Bad Marker"`): exit 2.
  - `pr-body-section refuses stdin with a marker`: stdin that contains
    `<!-- patchmill-run-cost:end -->`: exit 2, no write call.
  - `pr-body-section keeps trailing new lines of the body`: body
    `"<old section>\n\ntail\n\n"` keeps `"\n\ntail\n\n"` after the new section.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-pr-edit.test.mjs`.
      Expected: FAIL.
- [ ] **Step 3: Implement** the functions and entry scripts above.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(skills): add pr-ready and pr-body-section shared scripts`.

### Task 5: `planning-pr-create`

**Files:**

- Modify: `lib/pr.sh` (`cmd_planning_pr_create`), both adapters
  (`forge_create_pr`)
- Create: `{github-gh,forgejo-tea}/planning-pr-create`
- Create: `scripts/workflow-scripts-planning-pr.test.mjs`

**Interfaces:**

- Consumes: `find_pr`, `closes_issue`, `forge_issue_title`, `emit`.
- gh:
  `gh pr create --repo R --head B --base "$PATCHMILL_BASE" --title T --body-file -`
  plus `--draft`.
- tea:
  `tea pulls create --repo R [--login L] --head B --base "$PATCHMILL_BASE" --title T --description <body>`.
  A draft title is `WIP: T`.

- [ ] **Step 1: Write the failing tests** (both hosts):
  - `creates a ready planning pull request`: `PATCHMILL_BASE=develop` (origin
    has `develop`), a local branch `agent/issue-7-x` with one commit, stdin
    `"Spec and plan."`. The branch is on origin. The pull request base is
    `develop`. stdout has `PR=<n>` and `PR_URL=<url>`. The body is
    `"Spec and plan.\n\nRefs #7"`. The title is `docs(planning): <issue title>`.
  - `uses PATCHMILL_PR_TITLE`: a title with quotes and `$` arrives unchanged.
  - `creates a draft`: GitHub `draft: true`. Forgejo title `WIP: <title>`.
  - `reuses an open pull request`: second run gives the same stdout and makes no
    create call.
    - `refuses a body that closes the issue`: stdin `"Closes #7"` and stdin
      `"Fixes\n#7"`: exit 2 and no push (origin has no branch).
  - `refuses an open pull request into another base`,
    `refuses an existing open pull request that closes the issue`, and
    `refuses an existing open pull request without Refs #7`: exit 2. The origin
    branch ref is the same before and after the run, and there is no create
    call.
  - `fails when the push is rejected`: origin has a different commit on the
    branch: exit 2, no create call.
- [ ] **Step 2: Run**
      `node --test scripts/workflow-scripts-planning-pr.test.mjs`. Expected:
      FAIL.
- [ ] **Step 3: Implement** `cmd_planning_pr_create` with the spec's six steps
      and the entry scripts. All checks run before the push.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(skills): add the planning-pr-create shared script`.

### Task 6: `cleanup`

**Files:**

- Create: `skills/patchmill-workflow-scripts/lib/cleanup.sh`
- Create: `{github-gh,forgejo-tea}/cleanup`
- Create: `scripts/workflow-scripts-cleanup.test.mjs`

**Interfaces:**

- Consumes: `find_pr <branch>`, `closes_issue`, `forge_issue_state`,
  `worktree_path`, `worktree_registrations`, `canonical_path`,
  `is_issue_branch`, `is_planning_branch`.
- Produces: `cmd_cleanup`, and `branch_covered <branch> <head-sha>` (0 when the
  local tip equals the SHA, is its ancestor when the commit exists locally, or
  is an ancestor of `origin/$PATCHMILL_BASE`).

- [ ] **Step 1: Write the failing tests** (GitHub for the Git cases, both hosts
      for the merge check):
  - `refuses before the merge`: open pull request: exit 1, worktree and branch
    stay. Closed without a merge: exit 1. Merged but the body has only
    `Refs #7`: exit 1. Merged but the issue is open: exit 1. Merged into `dev`:
    exit 1. Forge failure: exit 2.
  - `ignores a stale PATCHMILL_PR`: `PATCHMILL_PR` names a merged Planning pull
    request, the Issue branch pull request is open: exit 1, no change.
  - `keeps a clean branch with a commit after the merge`: commit in the Issue
    worktree after the head SHA: exit 1, stderr has `Kept branch`, the worktree
    and branch stay.
  - `keeps a Planning branch whose pull request is not merged`.
  - `removes the worktrees and branches of the issue`: Issue branch and
    `agent/issue-7-x--spec` worktrees, merged pull request: exit 0. No worktree
    or local branch of the issue is left. `agent/issue-70-y` stays.
  - `keeps a dirty worktree and its branch`: exit 1, stderr has `Kept worktree`.
    The other target is removed.
  - `exits 0 on a second run`.
  - `refuses a Planning branch as PATCHMILL_BRANCH`: exit 2.
  - `refuses unsafe targets without a change`: a worktree path that is a symlink
    to the main checkout, a worktree path that contains `PATCHMILL_RUN_DIR`, a
    branch registered at another path, and an unregistered directory at the
    path. Each gives exit 2, and `git worktree list` is unchanged.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-cleanup.test.mjs`.
      Expected: FAIL.
- [ ] **Step 3: Implement `cmd_cleanup`** with the spec's seven steps. Check all
      targets before the first removal. Use `canonical_path` for containment.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(skills): add the cleanup shared script`.

### Task 7: Contract table for every entry script

**Files:**

- Create: `scripts/workflow-scripts-contract.test.mjs`

**Interfaces:**

- Consumes: every entry script, `createScriptFixture`, `failNext`.

- [ ] **Step 1: Write the test.** For each host and each of the eight entry
      scripts, with arguments and state that would succeed:
  - `<host>/<name> needs PATCHMILL_ISSUE`: unset it. Exit 2, stderr has
    `PATCHMILL_ISSUE`, stdout empty, no forge write call.
  - `<host>/<name> reports a forge failure`: `failNext` on the first forge call
    the script makes (`gh` or `tea`). Exit 2, stderr has `boom`, stdout empty,
    no forge write call, no Git ref change. `pr-merged` is in the table, so a
    wait step sees 2 and not 1.
  - `every entry script is executable and names its host directory`.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-contract.test.mjs`.
      Expected: PASS. If a case fails, fix the script, not the test.
- [ ] **Step 3: Commit** `test(skills): pin the shared script failure contract`.

### Task 8: Install and verify

**Files:**

- Modify: `.patchmill/skills/` (generated), `README.md` of the script directory
  if a task changed the contract.

- [ ] **Step 1:** Run `npm ci`, then `npm run skills:sync`. Expected:
      `.patchmill/skills/patchmill-workflow-scripts/` exists, entry scripts are
      executable (`test -x`), and `patchmill-skill-pack.json` lists them.
- [ ] **Step 2:** Run `npm run skills:check`. Expected: exit 0.
- [ ] **Step 3:** Run
      `for f in skills/patchmill-workflow-scripts/{lib/*.sh,*/[a-z]*}; do bash -n "$f"; done`.
      Expected: no output. Run `shellcheck` on the same files when it is
      installed, and fix its warnings.
- [ ] **Step 4:** Run `npm test` and `npm run lint`. Expected: both pass.
- [ ] **Step 5:** Run `nix build .#patchmill`. Expected: success; the check
      phase runs the new tests with `jq`.
- [ ] **Step 6: Commit** `chore(skills): install the shared workflow scripts`.

## Visual explanation

The tasks build the shared base first, then one script group per task. Task 7
pins the failure contract of all scripts, and Task 8 installs and checks
everything.

```mermaid
flowchart TD
  T1["Task 1: lib/common, names, adapters,<br/>fixture, has-label"]
  T2["Task 2: workspace"]
  T3["Task 3: lookup, pr-merged, pr-check"]
  T4["Task 4: pr-ready, pr-body-section"]
  T5["Task 5: planning-pr-create"]
  T6["Task 6: cleanup"]
    T7["Task 7: contract table for all scripts"]
  T8["Task 8: skills sync, lint, npm test, nix build"]
  T1 --> T2
  T1 --> T3
  T3 --> T4
  T3 --> T5
  T2 --> T6
  T3 --> T6
    T2 --> T7
  T4 --> T7
  T5 --> T7
  T6 --> T7
  T7 --> T8
```
