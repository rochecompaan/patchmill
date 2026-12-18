# shellcheck shell=bash
# The workspace command: choose the Issue branch and create its worktree. This
# follows workspaceSource and ensureWorktree in src/kernel/git.ts.

# The absolute worktree path of a branch in the main checkout.
worktree_path() {
  printf '%s/%s/%s' "$MAIN_CHECKOUT" "${PATCHMILL_WORKTREE_DIR:-.worktrees}" \
    "$(worktree_dir_name "$1")"
}

# Write one `path<TAB>branch` line for each registered worktree. The branch is
# empty for a detached worktree.
worktree_registrations() {
  local out=$1 raw field path="" branch=""
  raw=$(tmp_file) || return 1
  main_git worktree list --porcelain -z >"$raw" || return 1
  # Each write is checked: the caller runs this with `||`, so errexit is off
  # and a failed write would otherwise leave out a worktree.
  : >"$out" || return 1
  while IFS= read -r -d '' field; do
    if [[ -z "$field" ]]; then
      if [[ -n "$path" ]]; then
        printf '%s\t%s\n' "$path" "$branch" >>"$out" || return 1
      fi
      path=""
      branch=""
    elif [[ "$field" == "worktree "* ]]; then
      path=${field#worktree }
    elif [[ "$field" == "branch refs/heads/"* ]]; then
      branch=${field#branch refs/heads/}
    fi
  done <"$raw"
  if [[ -n "$path" ]]; then
    printf '%s\t%s\n' "$path" "$branch" >>"$out" || return 1
  fi
}

# Set the named array to the Issue branches (not Planning branches) of the
# issue under a ref prefix.
issue_branches_under() {
  local -n __branches=$1
  local prefix=$2 strip=$3 refs ref
  __branches=()
  refs=$(tmp_file) || die "Cannot create a temporary file"
  main_git for-each-ref --format="%(refname:strip=$strip)" "$prefix" >"$refs" ||
    die "Cannot list the branches under $prefix"
  while IFS= read -r ref; do
    if is_issue_branch "$PATCHMILL_ISSUE" "$ref" &&
      ! is_planning_branch "$PATCHMILL_ISSUE" "$ref"; then
      __branches+=("$ref")
    fi
  done <"$refs"
}

cmd_workspace() {
  [[ $# -eq 0 ]] || die "Usage: workspace"
  local n=$PATCHMILL_ISSUE branch="" path canonical title_file title
  local -a remote local_branches
  fetch_origin
  main_git worktree prune >&2 || die "git worktree prune failed"

  issue_branches_under remote refs/remotes/origin/ 3
  if ((${#remote[@]} > 1)); then
    die "Issue #$n has more than one remote branch: ${remote[*]}"
  elif ((${#remote[@]} == 1)); then
    branch=${remote[0]}
  else
    issue_branches_under local_branches refs/heads/ 2
    if ((${#local_branches[@]} > 1)); then
      die "Issue #$n has more than one local branch: ${local_branches[*]}"
    elif ((${#local_branches[@]} == 1)); then
      branch=${local_branches[0]}
    fi
  fi
  if [[ -z "$branch" ]]; then
    title_file=$(tmp_file) || die "Cannot create a temporary file"
    forge_issue_title "$title_file" || die "Cannot read the title of issue #$n"
    read_exact title "$title_file"
    branch=$(issue_branch_name "$n" "$title")
  fi

  path=$(worktree_path "$branch")
  if [[ -e "$path" || -L "$path" ]]; then
    canonical=$(canonical_path "$path") || die "Cannot resolve $path"
    local regs reg_path reg_branch registered=false
    regs=$(tmp_file) || die "Cannot create a temporary file"
    worktree_registrations "$regs" || die "Cannot read the Git worktrees"
    while IFS=$'\t' read -r reg_path reg_branch; do
      [[ "$(canonical_path "$reg_path")" == "$canonical" ]] || continue
      registered=true
      [[ "$reg_branch" == "$branch" ]] ||
        die "Worktree $path: expected branch $branch, found ${reg_branch:-a detached HEAD}."
    done <"$regs"
    if [[ "$registered" == true ]]; then
      emit BRANCH "$branch"
      emit WORKTREE "$path"
      return 0
    fi
    [[ -d "$path" && -z "$(ls -A -- "$path")" ]] ||
      die "Unregistered worktree path is not empty: $path"
    rmdir -- "$path" || die "Cannot remove the empty directory $path"
  fi

  local rc=0
  main_git show-ref --verify --quiet "refs/heads/$branch" || rc=$?
  if ((rc == 0)); then
    main_git worktree add "$path" "$branch" >&2 ||
      die "Cannot add the worktree $path"
  elif ((rc != 1)); then
    die "Cannot read the branch $branch"
  elif [[ "${#remote[@]}" -eq 1 ]]; then
    main_git worktree add --track -b "$branch" "$path" "origin/$branch" >&2 ||
      die "Cannot add the worktree $path"
  else
    main_git worktree add -b "$branch" "$path" "origin/$PATCHMILL_BASE" >&2 ||
      die "Cannot add the worktree $path"
  fi
  emit BRANCH "$branch"
  emit WORKTREE "$path"
}
