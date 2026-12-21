# Shared workflow scripts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement
> this plan task-by-task in this session. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** Ship eight `bash` Shared scripts for `gh` and `tea`, installed in
`.patchmill/workflow-scripts/`, with tests against fake forges, and no kernel
change.

**Architecture:** `workflow-scripts/` holds `lib/` (shared logic and one forge
adapter per forge) and two entry directories, `github-gh/` and `forgejo-tea/`,
with the same eight script names. Tests in `scripts/` run the real scripts
against real temporary Git repositories and a fake `gh` or `tea` on `PATH`. A
new installer copies `workflow-scripts/` to `.patchmill/workflow-scripts/` with
its own manifest.

**Tech Stack:** `bash` 4+, `git` 2.38+, `gh`, `tea`, `jq`, `node:test`.

**Spec:**
[`docs/specs/2026-12-18-issue-497-ship-shared-workflow-scripts-for-forge-actions-design.md`](../specs/2026-12-18-issue-497-ship-shared-workflow-scripts-for-forge-actions-design.md)

**Inputs:** the spec above, its `## Visual explanation`, `GLOSSARY.md` (Shared
script), and the Decided design of #337. There is no mockup, no HTML companion,
and no spec explainer.

**Execution:** inline, with the `executing-plans` skill. The implementation
review runs through `pr-review-loop`, as the implementation skill says.

## Global Constraints

- Scripts run under `bash` 4+. `lib/common.sh` sets `set -euo pipefail`. Each
  forge read writes to a temporary file and is followed by `|| die`; no script
  relies on `set -e` for a forge read.
- All JSON goes through `jq` on both forges, decoded with `jq -j` where text
  must keep its exact bytes. No script uses `gh --jq`.
- `lib/common.sh` defines `JS_SPACE`, the `jq` regex class for JavaScript `\s`
  (spec, `pr-check`), and `ascii_ci <text>`, which turns each ASCII letter into
  a class such as `[cC]` and escapes regex characters. The closing reference
  rule and the Forgejo draft prefix use both, and never the `jq` `i` flag or
  `\s`.
- Bodies, titles, and stdin that a script changes stay in files. A NUL character
  in one is exit 2 before any write (`has_nul <file>`).
- `cleanup` uses full ref names, never runs `git worktree prune`, and fetches
  with `-c maintenance.auto=false -c gc.auto=0`.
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
- Do not change kernel behavior. The `src/` changes are only in `src/cli`
  (installers, `init`, `skills update`), in Task 8.
- The scripts are not a skill: nothing goes in `skills/` or
  `.patchmill/skills/`.
- After `workflow-scripts/` changes (from Task 8 on): `npm run skills:sync`,
  commit `.patchmill/workflow-scripts`.
- `nix/package.nix` changes, so run `nix build .#patchmill`.

## Review Focus

1. A forge call that fails must give exit 2, never 1, so a wait step does not
   wait forever. Task 7 runs this case for every entry script.
2. `cleanup` must never remove work that no merge holds: a stale `PATCHMILL_PR`,
   a non-closing merge, or a local commit after the merge. Task 6 tests each
   case with no local change.
3. A pull request title or body with quotes, new lines, `$`, or Unicode must
   reach the forge unchanged. Task 4 and Task 5 pass such a body and title.
4. A closing reference must give the kernel's answer. Task 3 compares `pr-check`
   with `closesIssue` on a table, and Task 5 tests the same table through
   `planning-pr-create`.
5. A second run of each write script must do no second write. Tasks 2, 4, 5, and
   6 assert the recorded fake calls of the second run.

---

### Task 1: Foundation, fixture, and `has-label`

**Files:**

- Create: `workflow-scripts/README.md`
- Create: `workflow-scripts/lib/common.sh`
- Create: `workflow-scripts/lib/names.sh`
- Create: `workflow-scripts/lib/forge-github-gh.sh`
- Create: `workflow-scripts/lib/forge-forgejo-tea.sh`
- Create: `workflow-scripts/{github-gh,forgejo-tea}/has-label`
- Create: `scripts/workflow-scripts-fixture.mjs`
- Create: `scripts/workflow-scripts-fakes/fake-gh.mjs`,
  `scripts/workflow-scripts-fakes/fake-tea.mjs`
- Create: `scripts/workflow-scripts-label.test.mjs`

- Modify: `nix/package.nix` (`nativeCheckInputs = [ jq ]`, with `jq` in the
  function arguments), `devenv.nix` (`pkgs.jq` in `packages`)

**Interfaces:**

- Produces in `lib/common.sh`:
  - `die <message>`: print to stderr, exit 2.
  - `need_tool <name>...`: exit 2 with `<name> is not installed` when a tool is
    missing.
  - `require_env <NAME>...`: exit 2 with `<NAME> is not set` when empty.
  - `canonical_path <path>`: prints the absolute path with symlinks of the
    nearest existing ancestor resolved (`cd -P`, `pwd -P`), and the missing rest
    appended.
  - `load_context <host>`: checks the engine variables (`PATCHMILL_ISSUE` a
    positive integer, `PATCHMILL_REPO` as `owner/repo`, `PATCHMILL_HOST` equal
    to `<host>`), sets `MAIN_CHECKOUT` from the first
    `git worktree list --porcelain` entry, and sources `lib/forge-<host>.sh`.
  - `has_nul <file>`: returns 0 when the file has a NUL byte.
  - `emit <KEY> <value>`: prints `KEY=value` on stdout. A value with a new line
    is an error.
- Produces in `lib/names.sh`:
  - `slugify <title>`: the `slugify` rule, with `LC_ALL=C`.
  - `issue_branch_name <issue> <title>`, `is_issue_branch <issue> <branch>`,
    `is_planning_branch <issue> <branch>`, `worktree_dir_name <branch>`.
- Produces the adapter functions of the spec's Forge adapter table. In this task
  implement `forge_issue_title`, `forge_issue_state`, and `forge_issue_labels`:
  - gh: `gh api "repos/$PATCHMILL_REPO/issues/$PATCHMILL_ISSUE"` into a temp
    file, then `jq -j .title`, `jq -r .state`, and `jq -r '.labels[].name'`.
  - tea:
    `tea api --repo "$PATCHMILL_REPO" [--login L] "/repos/{owner}/{repo}/issues/$N"`,
    then the same `jq` filters.
  - Each read function has the form `forge_x <out-file> [args]`. It runs the CLI
    through one wrapper per forge (`gh_call`, `tea_call`). The wrapper returns
    non-zero and prints `<tool> <args> failed: <stderr>` to stderr when the CLI
    or `jq` fails. The caller writes `forge_x "$tmp" || die ...`.
- Produces in `scripts/workflow-scripts-fixture.mjs`:
  `createScriptFixture({ host, issue = 7, title, labels = [], pulls = [] })`. It
  returns
  `{ root, origin, env, run(name, args = [], { stdin, env }), git(args, cwd = root), state(), update(fn), calls(), failNext(pattern) }`.
  `run` executes `<checkout>/workflow-scripts/<host>/<name>` of this checkout,
  not an installed copy. `run` resolves to `{ code, stdout, stderr }`. The state
  file holds
  `{ repo: "acme/widgets", issues: { [n]: { title, labels, state } }, pulls: [{ number, state, merged, draft, title, body, head, headRepo, headLabel, mergeCommit, base, url }] }`.
  `root` is a main checkout with a bare `origin` that has `main`.
- The fakes answer only the calls in this plan and exit 1 with `unknown call`
  for others, and also for a `--jq` option. Fake `gh` returns GitHub REST pull
  JSON (`merged_at`, `draft`, `head.ref`, `head.repo.full_name`, `base.ref`,
  `html_url`). Fake `tea` returns Forgejo pull JSON (`merged`, `draft`,
  `head.ref`, `head.label`, `head.repo.full_name`). `failNext(pattern)` makes
  the next call that matches the argv text exit 1 with `boom` on stderr.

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
      `feat(workflow-scripts): add shared workflow script foundation     and has-label`.

### Task 2: `workspace`

**Files:**

- Create: `workflow-scripts/lib/workspace.sh`
- Create: `workflow-scripts/{github-gh,forgejo-tea}/workspace`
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
- [ ] **Step 5: Commit**
      `feat(workflow-scripts): add the workspace shared script`.

### Task 3: Pull request lookup, `pr-merged`, and `pr-check`

**Files:**

- Create: `workflow-scripts/lib/pr.sh`, `workflow-scripts/lib/body.sh`
- Create: `{github-gh,forgejo-tea}/pr-merged`,
  `{github-gh,forgejo-tea}/pr-check`
- Modify: both forge adapters (`forge_branch_prs`, `forge_pr`, `forge_pr_body`)
- Create: `scripts/workflow-scripts-pr-state.test.mjs`

**Interfaces:**

- Produces in `lib/pr.sh`: `find_pr [--branch-only [<branch>]]`. It sets the
  variables below in the calling shell, never in a subshell. `<branch>` defaults
  to `PATCHMILL_BRANCH`, which must not be empty (exit 2). It sets `PR_NUMBER`,
  `PR_STATE`, `PR_DRAFT`, `PR_BASE`, `PR_URL`, `PR_HEAD`, `PR_HEAD_REPO`,
  `PR_MERGE_COMMIT`, or leaves `PR_NUMBER` empty. Without the option it uses
  `PATCHMILL_PR` first, and always checks its head repository against
  `PATCHMILL_REPO` and its head branch against `PATCHMILL_BRANCH` (exit 2 on a
  mismatch). Else, and always with `--branch-only`, it uses
  `forge_branch_prs "$tmp" "$branch" || die`. `planning-pr-create` and `cleanup`
  call `find_pr --branch-only`. The order is open, merged, closed, and the base
  first in each state. Also `cmd_pr_merged` and `cmd_pr_check`.
- Produces in `lib/body.sh`: `closes_issue <body-file>`. It returns 0 when the
  body closes `PATCHMILL_ISSUE` by the `closesIssue` rule, 1 when it does not,
  and calls `die` when `jq` fails. Also `has_refs_line <body-file>` for Task 5.
- gh adapter:
  `gh api --paginate "repos/$R/pulls?state=all&head=$OWNER:$B&per_page=100"`
  into a temp file, then a `jq -r` filter that keeps `head.ref == $B` and
  `head.repo.full_name` equal to `$R` (any letter case), and prints the tab
  line. `merged_at != null` means `merged`. `--paginate` gives one JSON array
  per page, so the filter is `.[] | ...`. `forge_pr` uses
  `gh api "repos/$R/pulls/<n>"`.
- tea adapter: `tea api` on
  `/repos/{owner}/{repo}/pulls?state=all&page=P&limit=50` until a short page.
  Head branch from `head.label` after the last `:` when `head.ref` starts with
  `refs/pull/`. Draft is `draft == true` or the title matches the draft prefix
  (`DRAFT_PREFIX` in `jq`: `^\\[?` then `ascii_ci` of `draft` or `wip`, `\\]?`,
  `JS_SPACE*`, then `:`, `-`, or one `JS_SPACE` character, case-sensitive).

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
  - `pr-check closing references`: a table of bodies, each compared with
    `closesIssue(body, 7, { owner: "acme", repo: "widgets" })` from
    `../src/kernel/verify.ts`: `Fixes #7`, `closes acme/widgets#7`,
    `RESOLVED #7`, `"Fixes\n#7"`, `"Fixes\u00a0#7"`, `"Fixes\u3000#7"`,
    `"éfixes #7"`, `"ſFixes #7"`, `"\u212aFixes #7"`, `"cloſes #7"`,
    `prefixes #7`, `Refs #7`, `Closes #70`, `Closes other/repo#7`. The table is
    exported from `scripts/workflow-scripts-fixture.mjs` as
    `CLOSING_REFERENCE_CASES` for Task 5.
  - Forgejo only: `pr-check treats a WIP title as a draft`.
  - `pr-check exits 2 when the forge fails`.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-pr-state.test.mjs`.
      Expected: FAIL.
- [ ] **Step 3: Implement** `lib/pr.sh` (the merge commit field is
      `merge_commit_sha` on both forges, set only when merged), `lib/body.sh`
      (`closes_issue` with `jq -Rse --arg re "$re" 'test($re)' < "$body_file"`,
      where `$re` is `(?<![A-Za-z0-9_])(` + the `ascii_ci` form of each keyword
      joined by `|` + `)` + `JS_SPACE+` + `(` + `ascii_ci "$PATCHMILL_REPO"` +
      `)?#<N>(?![0-9])`, with no `i` flag; `jq -e` exit 1 means no match, any
      other non-zero is `die`), the adapter functions, and the four entry
      scripts.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(workflow-scripts): add pr-merged and pr-check shared scripts`.

### Task 4: `pr-ready` and `pr-body-section`

**Files:**

- Modify: `lib/pr.sh` (`cmd_pr_ready`, `cmd_pr_body_section`), `lib/body.sh`
  (`splice_section <marker> <body-file> <content-file> <out-file>`), both
  adapters (`forge_mark_ready`, `forge_set_pr_body`)
- Create: `{github-gh,forgejo-tea}/pr-ready`,
  `{github-gh,forgejo-tea}/pr-body-section`
- Create: `scripts/workflow-scripts-pr-edit.test.mjs`

**Interfaces:**

- gh: `gh pr ready <n> --repo R`, and `gh pr edit <n> --repo R --body-file -`.
- tea: read the title, strip the prefix with the same `jq` pattern, then leading
  `JS_SPACE` characters, and send `{"title": ...}`. The body write sends
  `jq -n --arg body "$body" '{body: $body}'` to
  `tea api --method PATCH "/repos/{owner}/{repo}/pulls/<n>" -d @-`.
- `splice_section` writes the new body to a file. It keeps the body bytes
  outside the section, including trailing new lines. Read stdin with
  `cat > "$in" || die`. Read the body with `forge_pr_body "$bodyf" <n> || die`;
  the adapter decodes with `jq -j '.body // ""'`, so it adds no new line. Call
  `has_nul` on both files and `die` on a NUL. Only then load each file into a
  variable with a sentinel
  (`content=$(cat -- "$f" && printf x) || die "cannot read $f"`, then
  `content=${content%x}`), so a failed read never looks like an empty body.
  Write the result to a file and pass it to `forge_set_pr_body <n> <file>`.
  Compare old and new with `cmp -s`.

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
  - `pr-body-section refuses a NUL character`: stdin with a NUL, and a stored
    body with `\u0000`: exit 2, no write call.
  - `pr-body-section stops on a failed local read`: the fixture puts a `cat`
    wrapper first on `PATH`. It runs the real `cat`, but exits 1 when a file
    argument contains `FAIL-LOCAL-READ`. The stored body contains that text, so
    the forge read and the temporary file succeed and the sentinel read of the
    body file fails: exit 2, no write call. A second case puts the text in
    stdin.
  - Forgejo only: `pr-ready refuses a title with a NUL character`: exit 2, no
    write call.
  - `pr-body-section refuses stdin with a marker`: stdin that contains
    `<!-- patchmill-run-cost:end -->`: exit 2, no write call.
  - `pr-body-section keeps trailing new lines of the body`: body
    `"<old section>\n\ntail\n\n"` keeps `"\n\ntail\n\n"` after the new section.
    A second run with the same stdin makes no write call.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-pr-edit.test.mjs`.
      Expected: FAIL.
- [ ] **Step 3: Implement** the functions and entry scripts above.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(workflow-scripts): add pr-ready and pr-body-section shared scripts`.

### Task 5: `planning-pr-create`

**Files:**

- Modify: `lib/pr.sh` (`cmd_planning_pr_create`), both adapters
  (`forge_create_pr`)
- Create: `{github-gh,forgejo-tea}/planning-pr-create`
- Create: `scripts/workflow-scripts-planning-pr.test.mjs`

**Interfaces:**

- Consumes: `find_pr --branch-only`, `closes_issue`, `has_refs_line`,
  `forge_issue_title`, `emit`.
- gh:
  `gh pr create --repo R --head B --base "$PATCHMILL_BASE" --title T --body-file -`
  plus `--draft`.
- tea:
  `tea pulls create --repo R [--login L] --head B --base "$PATCHMILL_BASE" --title T --description <body>`.
  A draft title is `WIP: T`.

- [ ] **Step 1: Write the failing tests** (both hosts). In every refusal test,
      the origin branch exists and the local branch is one commit ahead of it,
      so a push would change origin:
  - `creates a ready planning pull request`: `PATCHMILL_BASE=develop` (origin
    has `develop`), a local branch `agent/issue-7-x` with one commit, stdin
    `"Spec and plan."`. The branch is on origin. The pull request base is
    `develop`. stdout has `PR=<n>` and `PR_URL=<url>`. The body is
    `"Spec and plan.\n\nRefs #7"`. The title is `docs(planning): <issue title>`.
  - `uses PATCHMILL_PR_TITLE`: a title with quotes and `$` arrives unchanged.
  - `creates a draft`: GitHub `draft: true`. Forgejo title `WIP: <title>`.
  - `reuses an open pull request`: second run gives the same stdout and makes no
    create call.
  - `refuses a body that closes the issue`: for each case of
    `CLOSING_REFERENCE_CASES` where `closesIssue` is true, stdin is that body:
    exit 2, origin unchanged. For each case where it is false, the script does
    not refuse.
  - `refuses an open pull request into another base`,
    `refuses an existing open pull request that closes the issue`, and
    `refuses an existing open pull request without Refs #7`: exit 2. The origin
    branch ref is the same before and after the run, and there is no create
    call.
  - `fails when the push is rejected`: origin has a different commit on the
    branch: exit 2, no create call.
  - `reads the title before the push`: no `PATCHMILL_PR_TITLE`, and the issue
    title read fails: exit 2, origin unchanged.
  - `ignores a stale PATCHMILL_PR`: it names another branch's open pull request:
    the script creates or reuses the pull request of `PATCHMILL_BRANCH`.
  - `refuses stdin with a NUL character`: exit 2, origin unchanged.
- [ ] **Step 2: Run**
      `node --test scripts/workflow-scripts-planning-pr.test.mjs`. Expected:
      FAIL.
- [ ] **Step 3: Implement** `cmd_planning_pr_create` with the spec's seven steps
      and the entry scripts. All preflight checks and reads, the title too, run
      before the push.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(workflow-scripts): add the planning-pr-create shared script`.

### Task 6: `cleanup`

**Files:**

- Create: `workflow-scripts/lib/cleanup.sh`
- Create: `{github-gh,forgejo-tea}/cleanup`
- Create: `scripts/workflow-scripts-cleanup.test.mjs`

**Interfaces:**

- Consumes: `find_pr --branch-only`, `closes_issue`, `forge_issue_state`,
  `worktree_path`, `worktree_registrations`, `canonical_path`,
  `is_issue_branch`, `is_planning_branch`.
- Produces: `cmd_cleanup`, and `branch_covered <branch> <merge-commit>`. With
  `tip=$(git rev-parse --verify refs/heads/<branch>)`, it returns 0 when:
  - `git merge-base --is-ancestor "$tip" refs/remotes/origin/$PATCHMILL_BASE`
    succeeds;
  - `refs/remotes/origin/<branch>` exists and
    `git merge-base --is-ancestor "$tip" refs/remotes/origin/<branch>` succeeds;
    or
  - `<merge-commit>` is not empty, `git rev-list --parents -n1` shows one
    parent, it is an ancestor of `refs/remotes/origin/$PATCHMILL_BASE`, and
    `git rev-parse "$tip^{tree}"` equals `git rev-parse "$M^{tree}"`.

  Else it returns 1. Git exit codes other than 0 and 1 call `die`. The Issue
  branch passes `PR_MERGE_COMMIT` of step 1. For a Planning branch,
  `cmd_cleanup` calls `find_pr --branch-only <planning branch>` in its own shell
  and passes `PR_MERGE_COMMIT` when the state is `merged`, else an empty string.
  A failed read calls `die` before any removal. `cmd_cleanup` decides coverage
  for all targets before it removes anything.

- [ ] **Step 1: Write the failing tests** (GitHub for the Git cases, both hosts
      for the merge check):
  - `refuses before the merge`: open pull request: exit 1, worktree and branch
    stay. Closed without a merge: exit 1. Merged but the body has only
    `Refs #7`: exit 1. Merged but the issue is open: exit 1. Merged into `dev`:
    exit 1. Forge failure: exit 2.
  - `ignores a stale PATCHMILL_PR`: `PATCHMILL_PR` names a merged Planning pull
    request, the Issue branch pull request is open: exit 1, no change.
  - `keeps a branch with a local commit that no remote has`: squash-merge the
    branch into origin `main` with `mergeCommit` set to the squash commit, then
    add a local commit in the Issue worktree: exit 1, stderr has `Kept branch`,
    the worktree and branch stay. Same result when the remote branch is deleted.
  - `keeps a revert after a squash merge`: squash-merge, delete the remote
    branch, then revert the feature commit locally: exit 1, branch and worktree
    stay.
  - `checks the branch, not a tag`: a tag named like the Issue branch points at
    a commit on `main`, and the branch has a local commit: exit 1, the branch
    stays.
  - `removes the worktrees and branches of the issue`: three cases with exit 0
    and no worktree or local branch of the issue left, `agent/issue-70-y`
    untouched: a merge commit; a squash merge with the remote branches kept; a
    squash merge with the remote branches deleted and `mergeCommit` set to the
    squash commit, on a `main` that did not move after the branch.
  - `keeps a squash-merged branch when main moved and the remote is gone`:
    `main` gets a base-only file before the squash, so the squash tree differs
    from the tip: exit 1, the branch stays (a person decides).
  - `does not trust the forge merge commit`: remote branch deleted, and
    `mergeCommit` names a commit that is not on `main`, or a squash commit of
    another change: exit 1, the branch stays. One case has the same patch ID:
    the squash commit sets `mode: "read write"` and the local tip sets
    `mode: "readwrite"` on the same line. Another case: the base and the branch
    both turn a flag on, the squash `M` has the flag and a feature, and the
    local tip reverts only the flag after the squash.
  - `makes no change when the Planning pull request read fails`: `failNext` on
    the lookup of `agent/issue-7-x--spec`: exit 2, every worktree and branch
    stays.
  - `does not let automatic gc prune`: in the main checkout set `gc.auto=1`,
    `gc.autoDetach=false`, `gc.worktreePruneExpire=now`, and
    `maintenance.auto=true`. Write loose blobs with `git hash-object -w` until
    `.git/objects/17/` holds at least two objects, which makes `gc --auto` run
    (the plain-fetch control below proves that gc ran). Register an unrelated
    worktree whose directory is gone. Control: a copy of this setup with a plain
    `git fetch --prune origin` succeeds and loses the registration. Then
    `cleanup` in a separate fixture succeeds and leaves it registered. The Issue
    branch and `agent/issue-7-x--spec` each have their own merged pull request
    in the fixture.
  - `removes a target whose directory is gone`: the Issue worktree directory is
    deleted by hand: exit 0, no registration and no branch left.
  - `leaves an unrelated stale registration alone`: a worktree of
    `agent/issue-70-y` whose directory is gone stays registered.
  - `refuses an invalid PATCHMILL_BRANCH`: `agent/issue-70-x`: exit 2.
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
      Run each removal command only for what exists. Remove a worktree with
      `git worktree remove <registered path>` without `--force`.
- [ ] **Step 4: Run the test again.** Expected: PASS.
- [ ] **Step 5: Commit**
      `feat(workflow-scripts): add the cleanup shared script`.

### Task 7: Contract table for every entry script

**Files:**

- Create: `scripts/workflow-scripts-contract.test.mjs`

**Interfaces:**

- Consumes: every entry script, `createScriptFixture`, `failNext`.

- [ ] **Step 1: Write the test.** For each host and each of the eight entry
      scripts, with arguments and state that would succeed. The fixture's origin
      has a commit that the main checkout has not fetched yet, so a skipped
      fetch would show. "No change" means: no forge write call, no push (origin
      refs equal), and no new or removed worktree or local branch. `git fetch`
      may have run, and `git worktree prune` in `workspace`. In each case the
      local branch is one commit ahead of origin, so a push would show.
  - `<host>/<name> needs PATCHMILL_ISSUE`: unset it. Exit 2, stderr has
    `PATCHMILL_ISSUE`, stdout empty, no change.
  - `<host>/<name> needs PATCHMILL_BRANCH`: for the six scripts that read a pull
    request, unset it. Exit 2, stderr has `PATCHMILL_BRANCH`, stdout empty, no
    change.
  - `<host>/<name> reports a failed first forge call`: `failNext` on the first
    forge call. Exit 2, stderr has `boom`, stdout empty, no change. `pr-merged`
    is in the table, so a wait step sees 2 and not 1.
  - `<host>/<name> reports a failed last read`: for the scripts that read more
    than once before a write, `failNext` on the last read: `pr-body-section`
    (body read after the lookup), `pr-ready` on Forgejo (title read after the
    lookup), `planning-pr-create` (issue title after the lookup, and the body
    read of an existing open pull request), `pr-check` (body read after the
    lookup), and `cleanup` (issue state after the lookup). Exit 2, stderr has
    `boom`, stdout empty, no change.
  - `every entry script is executable and names its host directory`.
- [ ] **Step 2: Run** `node --test scripts/workflow-scripts-contract.test.mjs`.
      Expected: PASS. If a case fails, fix the script, not the test.
- [ ] **Step 3: Commit**
      `test(workflow-scripts): pin the shared script failure contract`.

### Task 8: Install into `.patchmill/workflow-scripts/`

**Files:**

- Create: `src/cli/commands/init/managed-tree.ts`
- Modify: `src/cli/commands/init/skill-installer.ts` (use `managed-tree.ts`)
- Create: `src/cli/commands/init/workflow-script-installer.ts`,
  `src/cli/commands/init/workflow-script-installer.test.ts`
- Modify: `src/cli/commands/init/main.ts`, `src/cli/commands/init/main.test.ts`
- Modify: `src/cli/commands/skills/main.ts`,
  `src/cli/commands/skills/main.test.ts`
- Modify: `scripts/skill-pack-lib.mjs`, `scripts/skill-pack-lib.test.mjs`,
  `scripts/skill-pack.mjs`, `scripts/skill-pack-fixture.mjs`,
  `scripts/update-superpowers.test.mjs`
- Modify: `release-please-config.json`, `bin/release-config.test.ts`
- Modify: `scripts/update-superpowers.mjs` (`trackedRoots`),
  `.github/workflows/superpowers-upgrade.yml` (`add-paths`)
- Modify: `package.json` (`files`), `nix/package.nix` (`postInstall` copy)
- Create: `.patchmill/workflow-scripts/` (generated)

**Interfaces:**

- Produces in `managed-tree.ts`:
  `installManagedTree({ destination, manifestName, sources, entries })`, where
  `entries` is a list of `{ source, path }` mappings. A `source` is a file or a
  directory; `path: "."` maps a directory to the destination root. It copies
  each entry, keeps the mode as `skill-installer.ts` does today, writes the
  manifest only when `sources` or `files` change, and returns
  `{ written, unchanged }`. Also `readManagedManifest`, `editedManagedFiles`,
  and `removeManagedFile`, moved from `skills/main.ts`.
- `installSkills` keeps its signature and output, built on `installManagedTree`.
- Produces in `workflow-script-installer.ts`: `WORKFLOW_SCRIPT_DIR`
  (`.patchmill/workflow-scripts`), `WORKFLOW_SCRIPT_MANIFEST`
  (`patchmill-workflow-scripts.json`), and
  `installWorkflowScripts({ repoRoot, packageRoot })`. The manifest sources are
  `{ patchmill: <version> }`. Also `assertWorkflowScriptsInstallable(repoRoot)`:
  it throws with the path when the directory is not empty and has no manifest.

- [ ] **Step 1: Move the copy and manifest code** into `managed-tree.ts`, with
      file and directory mappings (the `LICENSE` copies stay). Add
      `src/cli/commands/init/managed-tree.ts` to the copied list of
      `writeSkillPackSources` in `scripts/skill-pack-fixture.mjs`. Run
      `node --test src/cli/commands/init/skill-installer.test.ts src/cli/commands/skills/main.test.ts scripts/skill-pack-lib.test.mjs`.
      Expected: PASS with no test change.
- [ ] **Step 2: Write the failing tests:**
  - `workflow-script-installer.test.ts`: a package root with
    `workflow-scripts/github-gh/has-label` (mode 755) and `lib/common.sh` (644).
    The install writes both with their modes and the manifest. A second run
    gives `written: 0` and does not rewrite the manifest.
  - `init/main.test.ts`: `patchmill init` creates
    `.patchmill/workflow-scripts/github-gh/cleanup` and prints
    `Workflow scripts:`. `.patchmill/skills/patchmill-workflow-scripts/` does
    not exist. With a non-empty `.patchmill/workflow-scripts/` that has no
    manifest and no config file, `init` exits 1, names the path, leaves the
    bytes unchanged, and writes no config file and no skill; with an empty
    directory it installs. The existing re-run test expects one more summary
    line (`Workflow scripts:`, six lines in all).
  - `skills/main.test.ts`: `update` removes a script that the new package
    dropped; refuses an edited managed script and names it; installs into an
    absent `.patchmill/workflow-scripts/`; refuses a non-empty directory without
    a manifest, names the path, and leaves the bytes unchanged, while the skill
    pack would have changed: the skill manifest stays unchanged too; prints one
    line for each tree.
  - `skill-pack-lib.test.mjs`: `skillPackProblems` reports a changed, a missing,
    and a non-executable installed script, and nothing after `syncSkillPack`.
    The message names `.patchmill/workflow-scripts/`.
    - `scripts/update-superpowers.test.mjs`: the success-summary failure test
      and the successful-upgrade test start without
      `.patchmill/workflow-scripts/`; the validate-only tests start with it
      installed. After the failed run, no file below
      `.patchmill/workflow-scripts/` exists (rollback restores files only, not
      empty directories). The successful run lists
      `.patchmill/workflow-scripts/...` in `changedFiles`.
  - `bin/release-config.test.ts`: `extra-files` also has
    `{ type: "json", path: ".patchmill/workflow-scripts/patchmill-workflow-scripts.json", jsonpath: "$.sources.patchmill" }`.
- [ ] **Step 3: Run them.** Expected: FAIL.
- [ ] **Step 4: Implement** the installer, `init`, `skills update`, and the sync
      and check of both trees. `init` and `update` call
      `assertWorkflowScriptsInstallable` before their first write (in `init`,
      before the config file). Sync and check messages name the tree. In
      `scripts/skill-pack-fixture.mjs`, also copy `workflow-script-installer.ts`
      and write a small fake `workflow-scripts/` tree. In
      `scripts/update-superpowers.test.mjs`, preinstall both trees only in the
      validate-only fixtures, as Step 2 says. Add the release `extra-files`
      entry, `.patchmill/workflow-scripts` to `trackedRoots` in
      `scripts/update-superpowers.mjs`, and to `add-paths` in
      `.github/workflows/superpowers-upgrade.yml`. Add `workflow-scripts` to
      `files` in `package.json`, and
      `cp -R "$package_dir/workflow-scripts" "$out/share/${pname}/workflow-scripts"`
      to `nix/package.nix`.
- [ ] **Step 5: Run the tests again**, and
      `node --test scripts/update-superpowers.test.mjs bin/release-config.test.ts`.
      Expected: PASS.
- [ ] **Step 6:** Run `npm run skills:sync`. Expected:
      `.patchmill/workflow-scripts/` exists, entry scripts are executable
      (`test -x`), and `patchmill-workflow-scripts.json` lists them.
      `.patchmill/skills/` is unchanged.
- [ ] **Step 7: Commit**
      `feat(workflow-scripts): install shared scripts in .patchmill/workflow-scripts`.

### Task 9: Verify

**Files:**

- Modify: `workflow-scripts/README.md` if a task changed the contract.

- [ ] **Step 1:** Run `npm run skills:check`. Expected: exit 0.
- [ ] **Step 2:** Run
      `for f in workflow-scripts/{lib/*.sh,*/[a-z]*}; do bash -n "$f"; done`.
      Expected: no output. Run `shellcheck` on the same files when it is
      installed, and fix its warnings.
- [ ] **Step 3:** Run `npm test` and `npm run lint`. Expected: both pass.
- [ ] **Step 4:** Run `nix build .#patchmill`. Expected: success; the check
      phase runs the new tests with `jq`, and
      `result/share/patchmill/workflow-scripts/github-gh/cleanup` exists.
- [ ] **Step 5: Commit** any fixes as `fix(workflow-scripts): <what>`.

## Visual explanation

The tasks build the shared base first, then one script group per task. Task 7
pins the failure contract of all scripts. Task 8 installs them into
`.patchmill/workflow-scripts/`, and Task 9 checks everything.

```mermaid
flowchart TD
  T1["Task 1: lib/common, names, adapters,<br/>fixture, has-label"]
  T2["Task 2: workspace"]
  T3["Task 3: lookup, pr-merged, pr-check"]
  T4["Task 4: pr-ready, pr-body-section"]
  T5["Task 5: planning-pr-create"]
  T6["Task 6: cleanup"]
  T7["Task 7: contract table for all scripts"]
    T8["Task 8: installer, init, skills update, sync and check"]
  T9["Task 9: lint, npm test, nix build"]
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
  T8 --> T9
```
