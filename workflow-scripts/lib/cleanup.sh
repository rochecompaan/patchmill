# shellcheck shell=bash
# The cleanup command: remove the worktrees and local branches of the issue
# after its pull request merged. This follows cleanupWorkspaces and
# cleanupMergedIssue, with a stricter check that no local work is lost.

# Run `git merge-base --is-ancestor`. Return 0 or 1, and exit 2 on an error.
is_ancestor() {
  local rc=0
  main_git merge-base --is-ancestor "$1" "$2" || rc=$?
  case "$rc" in
    0) return 0 ;;
    1) return 1 ;;
    *) die "Cannot compare $1 with $2" ;;
  esac
}

# Return 0 when the ref exists, 1 when it does not, and exit 2 on an error.
ref_exists() {
  local rc=0
  main_git show-ref --verify --quiet "$1" || rc=$?
  case "$rc" in
    0) return 0 ;;
    1) return 1 ;;
    *) die "Cannot read the ref $1" ;;
  esac
}

# The commit of a local branch.
branch_tip() {
  main_git rev-parse --verify --quiet "refs/heads/$1^{commit}" ||
    die "Cannot read the branch $1"
}

# tip_on_origin <branch> <tip>
# Return 0 when the tip is on the base or on the remote branch. These checks
# need Git only.
tip_on_origin() {
  is_ancestor "$2" "refs/remotes/origin/$PATCHMILL_BASE" && return 0
  ref_exists "refs/remotes/origin/$1" || return 1
  is_ancestor "$2" "refs/remotes/origin/$1"
}

# tip_in_merge <tip> <merge-commit>
# Return 0 when a one-parent merge commit on the base has the same tree as the
# tip, as a squash or rebase merge of the tip makes.
tip_in_merge() {
  local tip=$1 merge=$2 base="refs/remotes/origin/$PATCHMILL_BASE"
  local parents tip_tree merge_tree
  [[ "$merge" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]] || return 1
  main_git cat-file -e "$merge^{commit}" 2>/dev/null || return 1
  parents=$(main_git rev-list --parents -n 1 "$merge") ||
    die "Cannot read the commit $merge"
  read -ra parents <<<"$parents"
  ((${#parents[@]} == 2)) || return 1
  is_ancestor "$merge" "$base" || return 1
  tip_tree=$(main_git rev-parse --verify "$tip^{tree}") ||
    die "Cannot read the tree of $tip"
  merge_tree=$(main_git rev-parse --verify "$merge^{tree}") ||
    die "Cannot read the tree of $merge"
  [[ "$tip_tree" == "$merge_tree" ]]
}

# Return 0 when the path equals the container or is inside it.
path_within() {
  [[ "$1" == "$2" || "$1" == "$2"/* ]]
}

# Step 1: confirm the merge as mergedIdentity does. Exit 1 when it is not yet
# or not proven, and 2 on an error. Sets ISSUE_MERGE_COMMIT.
cleanup_confirm_merge() {
  local n=$PATCHMILL_ISSUE body state_file state
  find_pr --branch-only
  if [[ -z "$PR_NUMBER" ]]; then
    note "No pull request exists for $PATCHMILL_BRANCH."
    exit 1
  fi
  case "$PR_STATE" in
    open)
      note "Pull request #$PR_NUMBER is open, not merged yet."
      exit 1
      ;;
    closed)
      note "Pull request #$PR_NUMBER is closed without a merge."
      exit 1
      ;;
  esac
  if [[ "$PR_BASE" != "$PATCHMILL_BASE" ]]; then
    note "Pull request #$PR_NUMBER merged into $PR_BASE, not $PATCHMILL_BASE."
    exit 1
  fi
  ISSUE_MERGE_COMMIT=$PR_MERGE_COMMIT
  body=$(tmp_file) || die "Cannot create a temporary file"
  forge_pr_body "$body" "$PR_NUMBER" ||
    die "Cannot read the body of pull request #$PR_NUMBER"
  if ! closes_issue "$body"; then
    note "Pull request #$PR_NUMBER does not close #$n."
    exit 1
  fi
  state_file=$(tmp_file) || die "Cannot create a temporary file"
  forge_issue_state "$state_file" || die "Cannot read the state of issue #$n"
  read_exact state "$state_file"
  if [[ "$state" != closed ]]; then
    note "Issue #$n is still open."
    exit 1
  fi
}

# Step 3: the targets are PATCHMILL_BRANCH and each local or registered
# Planning branch of the issue.
cleanup_targets() {
  local -n __targets=$1
  local regs=$2 heads names ref seen=$'\n'"$PATCHMILL_BRANCH"$'\n'
  __targets=("$PATCHMILL_BRANCH")
  heads=$(tmp_file) || die "Cannot create a temporary file"
  names=$(tmp_file) || die "Cannot create a temporary file"
  main_git for-each-ref --format='%(refname:strip=2)' refs/heads/ >"$heads" ||
    die "Cannot list the local branches"
  # Build the list in a file first: a failed read in a process substitution
  # would go unseen and leave out targets.
  { cat -- "$heads" && cut -f2 -- "$regs"; } >"$names" ||
    die "Cannot read the list of branches"
  while IFS= read -r ref; do
    is_planning_branch "$PATCHMILL_ISSUE" "$ref" || continue
    [[ "$seen" != *$'\n'"$ref"$'\n'* ]] || continue
    __targets+=("$ref")
    seen+="$ref"$'\n'
  done <"$names"
}

# Step 4: exit 2 with no change when removing a target is unsafe, as
# cleanupWorkspaces checks it.
cleanup_check_target() {
  local target=$1 regs=$2 path canonical reg_path reg_canonical reg_branch
  local registered_here=false protected
  path=$(worktree_path "$target")
  canonical=$(canonical_path "$path") || die "Cannot resolve $path"
  while IFS=$'\t' read -r reg_path reg_branch; do
    reg_canonical=$(canonical_path "$reg_path") || die "Cannot resolve $reg_path"
    if [[ "$reg_canonical" == "$canonical" ]]; then
      [[ "$reg_branch" == "$target" ]] ||
        die "Worktree $path is registered with ${reg_branch:-a detached HEAD}, not $target."
      registered_here=true
    elif [[ "$reg_branch" == "$target" ]]; then
      die "Branch $target is registered at $reg_path, not $path."
    elif path_within "$reg_canonical" "$canonical"; then
      die "Worktree $path contains the worktree $reg_path."
    fi
  done <"$regs"
  if [[ "$registered_here" == false && (-e "$path" || -L "$path") ]]; then
    die "Worktree $path exists but is not registered."
  fi
  for protected in "$MAIN_CHECKOUT" "$PWD" "$PATCHMILL_RUN_DIR" \
    "$(dirname -- "$PATCHMILL_RUN_DIR")"; do
    protected=$(canonical_path "$protected") || die "Cannot resolve $protected"
    ! path_within "$protected" "$canonical" ||
      die "Worktree $path contains $protected."
  done
  CHECKED_PATH=$path
  CHECKED_REGISTERED=$registered_here
}

# Step 6: remove one target, or keep it with a reason. The tip is the commit
# that the coverage check proved, or empty when the branch does not exist.
# Return 1 when the target was kept, and 2 on a Git failure.
cleanup_remove_target() {
  local target=$1 path=$2 registered=$3 covered=$4 tip=$5 status flags now
  if [[ "$registered" == true && -d "$path" ]]; then
    # Git status skips assume-unchanged and skip-worktree files, so an edit
    # there would look clean. Keep such a worktree.
    flags=$(git -C "$path" ls-files -v) || {
      note "Cannot read the index of $path."
      return 2
    }
    if [[ "$flags" =~ (^|$'\n')[a-zS]' ' ]]; then
      note "Kept worktree $path: it has assume-unchanged or skip-worktree files."
      return 1
    fi
    # Show every untracked file, whatever status.showUntrackedFiles says.
    status=$(git -C "$path" status --porcelain --untracked-files=all) || {
      note "Cannot read the status of $path."
      return 2
    }
    if [[ -n "$status" ]]; then
      note "Kept worktree $path: it has uncommitted changes."
      return 1
    fi
  fi
  if [[ "$covered" != true ]]; then
    note "Kept branch $target: it has commits that no remote branch has."
    return 1
  fi
  if [[ -n "$tip" ]] && [[ "$(branch_tip "$target")" != "$tip" ]]; then
    note "Kept branch $target: its tip changed during cleanup."
    return 1
  fi
  if [[ "$registered" == true ]]; then
    # Git checks the worktree with its own status call: make it see every
    # untracked file too.
    main_git -c status.showUntrackedFiles=all worktree remove "$path" >&2 || {
      note "Cannot remove the worktree $path."
      return 2
    }
    note "Removed worktree $path."
  fi
  ref_exists "refs/heads/$target" || return 0
  # Delete the ref only while it still points at the checked tip.
  if [[ -n "$tip" ]] && main_git update-ref -d "refs/heads/$target" "$tip"; then
    return 0
  fi
  now=$(main_git rev-parse --verify --quiet "refs/heads/$target") || now=""
  if [[ -n "$now" && "$now" != "$tip" ]]; then
    note "Kept branch $target: its tip changed during cleanup."
    return 1
  fi
  note "Cannot remove the branch $target."
  return 2
}

cmd_cleanup() {
  [[ $# -eq 0 ]] || die "Usage: cleanup"
  require_env PATCHMILL_BRANCH PATCHMILL_RUN_DIR
  local n=$PATCHMILL_ISSUE target regs i merge rc kept=false failed=false
  local -a targets paths registered covered tips
  if ! is_issue_branch "$n" "$PATCHMILL_BRANCH" ||
    is_planning_branch "$n" "$PATCHMILL_BRANCH"; then
    die "PATCHMILL_BRANCH is not an Issue branch of #$n: $PATCHMILL_BRANCH"
  fi
  cleanup_confirm_merge
  # Prove coverage with the real objects: a local replace object or a graft
  # file must not make a tip look like the merge.
  # The graft file path does not exist, so Git reads no grafts.
  export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE="$PATCHMILL_SCRIPT_TMP/no-grafts"
  fetch_origin -c maintenance.auto=false -c gc.auto=0

  regs=$(tmp_file) || die "Cannot create a temporary file"
  worktree_registrations "$regs" || die "Cannot read the Git worktrees"
  cleanup_targets targets "$regs"
  for i in "${!targets[@]}"; do
    cleanup_check_target "${targets[$i]}" "$regs"
    paths[i]=$CHECKED_PATH
    registered[i]=$CHECKED_REGISTERED
  done

  # Step 5: prove each tip with Git first. Read the forge only for a tip that
  # only a squash or rebase merge can hold.
  for i in "${!targets[@]}"; do
    target=${targets[$i]}
    covered[i]=true
    tips[i]=""
    ref_exists "refs/heads/$target" || continue
    tips[i]=$(branch_tip "$target")
    tip_on_origin "$target" "${tips[$i]}" && continue
    if [[ "$target" == "$PATCHMILL_BRANCH" ]]; then
      merge=$ISSUE_MERGE_COMMIT
    else
      find_pr --branch-only "$target"
      merge=""
      [[ "$PR_STATE" != merged ]] || merge=$PR_MERGE_COMMIT
    fi
    tip_in_merge "${tips[$i]}" "$merge" || covered[i]=false
  done

  for i in "${!targets[@]}"; do
    rc=0
    cleanup_remove_target "${targets[$i]}" "${paths[$i]}" \
      "${registered[$i]}" "${covered[$i]}" "${tips[$i]}" || rc=$?
    case "$rc" in
      0) ;;
      1) kept=true ;;
      *) failed=true ;;
    esac
  done
  [[ "$failed" == false ]] || exit 2
  [[ "$kept" == false ]] || exit 1
  note "Removed the worktrees and local branches of issue #$n."
}
