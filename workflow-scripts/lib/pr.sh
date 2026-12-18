# shellcheck shell=bash
# The pull request lookup and the pr-* commands.

# Set the PR_* variables from one adapter line. Other files read them.
# shellcheck disable=SC2034
set_pr_fields() {
  local -a fields
  readarray -d $'\t' -t fields < <(printf '%s' "$1")
  PR_NUMBER=${fields[0]:-}
  PR_STATE=${fields[1]:-}
  PR_DRAFT=${fields[2]:-}
  PR_BASE=${fields[3]:-}
  PR_URL=${fields[4]:-}
  PR_HEAD=${fields[5]:-}
  PR_HEAD_REPO=${fields[6]:-}
  PR_MERGE_COMMIT=${fields[7]:-}
}

# find_pr [--branch-only [<branch>]]
# Set PR_NUMBER, PR_STATE, PR_DRAFT, PR_BASE, PR_URL, PR_HEAD, PR_HEAD_REPO and
# PR_MERGE_COMMIT, or leave PR_NUMBER empty when no pull request exists. Without
# the option, PATCHMILL_PR wins over the branch, and its head must be
# PATCHMILL_BRANCH in PATCHMILL_REPO. The branch lookup takes the first open,
# then merged, then closed pull request, with a pull request into
# PATCHMILL_BASE first in each state, as findPullRequest does.
find_pr() {
  local branch_only=false branch=${PATCHMILL_BRANCH:-} list line state
  if [[ "${1:-}" == --branch-only ]]; then
    branch_only=true
    [[ -z "${2:-}" ]] || branch=$2
  fi
  [[ -n "$branch" ]] || die "PATCHMILL_BRANCH is not set"
  set_pr_fields ""
  list=$(tmp_file) || die "Cannot create a temporary file"
  if [[ "$branch_only" == false && -n "${PATCHMILL_PR:-}" ]]; then
    [[ "$PATCHMILL_PR" =~ ^[1-9][0-9]*$ ]] ||
      die "PATCHMILL_PR is not a pull request number: $PATCHMILL_PR"
    forge_pr "$list" "$PATCHMILL_PR" ||
      die "Cannot read pull request #$PATCHMILL_PR"
    IFS= read -r line <"$list" || die "Cannot read pull request #$PATCHMILL_PR"
    set_pr_fields "$line"
    if [[ "${PR_HEAD_REPO,,}" != "${PATCHMILL_REPO,,}" ||
      "$PR_HEAD" != "$branch" ]]; then
      die "Pull request #$PATCHMILL_PR has head ${PR_HEAD_REPO:-unknown}:$PR_HEAD, not $PATCHMILL_REPO:$branch"
    fi
    return 0
  fi
  forge_branch_prs "$list" "$branch" ||
    die "Cannot list the pull requests of $branch"
  local first=""
  for state in open merged closed; do
    first=""
    while IFS= read -r line; do
      set_pr_fields "$line"
      [[ "$PR_STATE" == "$state" ]] || continue
      [[ -n "$first" ]] || first=$line
      if [[ "$PR_BASE" == "$PATCHMILL_BASE" ]]; then
        first=$line
        break
      fi
    done <"$list"
    if [[ -n "$first" ]]; then
      set_pr_fields "$first"
      return 0
    fi
  done
  set_pr_fields ""
}

# pr-merged: PR_STATE=merged exit 0, open exit 1, closed exit 3.
cmd_pr_merged() {
  [[ $# -eq 0 ]] || die "Usage: pr-merged"
  find_pr
  if [[ -z "$PR_NUMBER" ]]; then
    note "No pull request exists for $PATCHMILL_BRANCH yet."
    exit 1
  fi
  if [[ "$PR_STATE" == merged && "$PR_BASE" != "$PATCHMILL_BASE" ]]; then
    die "Pull request #$PR_NUMBER merged into $PR_BASE, not $PATCHMILL_BASE."
  fi
  emit PR_STATE "$PR_STATE"
  case "$PR_STATE" in
    merged) exit 0 ;;
    open) exit 1 ;;
    closed) exit 3 ;;
    *) die "Pull request #$PR_NUMBER has an unknown state: $PR_STATE" ;;
  esac
}

# pr-check: exit 0 when the pull request is open, ready, into PATCHMILL_BASE,
# and closes the issue. Else print each gap, as pullRequestGaps does.
cmd_pr_check() {
  [[ $# -eq 0 ]] || die "Usage: pr-check"
  find_pr
  if [[ -z "$PR_NUMBER" ]]; then
    note "No pull request exists for the branch."
    exit 1
  fi
  local body gaps=()
  body=$(tmp_file) || die "Cannot create a temporary file"
  forge_pr_body "$body" "$PR_NUMBER" ||
    die "Cannot read the body of pull request #$PR_NUMBER"
  [[ "$PR_STATE" == open ]] ||
    gaps+=("The pull request is $PR_STATE, not open.")
  [[ "$PR_DRAFT" != true ]] || gaps+=("The pull request is a draft.")
  if [[ "$PR_STATE" != closed && "$PR_BASE" != "$PATCHMILL_BASE" ]]; then
    gaps+=("The pull request targets $PR_BASE, not $PATCHMILL_BASE.")
  fi
  closes_issue "$body" ||
    gaps+=("The pull request body does not close #$PATCHMILL_ISSUE.")
  ((${#gaps[@]} > 0)) || exit 0
  printf '%s\n' "${gaps[@]}" >&2
  exit 1
}

# pr-ready: mark the draft pull request ready.
cmd_pr_ready() {
  [[ $# -eq 0 ]] || die "Usage: pr-ready"
  find_pr
  [[ -n "$PR_NUMBER" ]] || die "No pull request exists for $PATCHMILL_BRANCH."
  [[ "$PR_STATE" == open ]] ||
    die "Pull request #$PR_NUMBER is $PR_STATE, not open."
  if [[ "$PR_DRAFT" != true ]]; then
    note "Pull request #$PR_NUMBER is already ready."
    exit 0
  fi
  forge_mark_ready "$PR_NUMBER" ||
    die "Cannot mark pull request #$PR_NUMBER ready"
  note "Marked pull request #$PR_NUMBER ready."
}

# pr-body-section <marker>: replace the marked section of the body with stdin.
cmd_pr_body_section() {
  [[ $# -eq 1 ]] || die "Usage: pr-body-section <marker>"
  local marker=$1 input body new content
  [[ "$marker" =~ ^[a-z0-9][a-z0-9-]*$ ]] ||
    die "The marker must match ^[a-z0-9][a-z0-9-]*\$: $marker"
  input=$(tmp_file) || die "Cannot create a temporary file"
  cat >"$input" || die "Cannot read stdin"
  ! has_nul "$input" || die "stdin contains a NUL character"
  read_exact content "$input"
  if [[ "$content" == *"<!-- $marker:start -->"* ||
    "$content" == *"<!-- $marker:end -->"* ]]; then
    die "stdin contains a $marker marker"
  fi
  find_pr
  [[ -n "$PR_NUMBER" ]] || die "No pull request exists for $PATCHMILL_BRANCH."
  body=$(tmp_file) || die "Cannot create a temporary file"
  new=$(tmp_file) || die "Cannot create a temporary file"
  forge_pr_body "$body" "$PR_NUMBER" ||
    die "Cannot read the body of pull request #$PR_NUMBER"
  ! has_nul "$body" ||
    die "The body of pull request #$PR_NUMBER contains a NUL character"
  splice_section "$marker" "$body" "$input" "$new"
  if cmp -s -- "$body" "$new"; then
    note "The $marker section of pull request #$PR_NUMBER is up to date."
    exit 0
  fi
  forge_set_pr_body "$PR_NUMBER" "$new" ||
    die "Cannot write the body of pull request #$PR_NUMBER"
  note "Updated the $marker section of pull request #$PR_NUMBER."
}

# planning-pr-create [--draft]: open a Planning pull request that says Refs #N.
cmd_planning_pr_create() {
  local draft=false
  case "$*" in
    "") ;;
    --draft) draft=true ;;
    *) die "Usage: planning-pr-create [--draft]" ;;
  esac
  require_env PATCHMILL_BRANCH
  local branch=$PATCHMILL_BRANCH n=$PATCHMILL_ISSUE input content body
  local existing title_file title rc=0
  input=$(tmp_file) || die "Cannot create a temporary file"
  body=$(tmp_file) || die "Cannot create a temporary file"
  cat >"$input" || die "Cannot read stdin"
  ! has_nul "$input" || die "stdin contains a NUL character"
  read_exact content "$input"
  trim_trailing_newlines content
  if [[ -z "$content" ]]; then
    printf 'Refs #%s' "$n" >"$body"
  else
    printf '%s\n\nRefs #%s' "$content" "$n" >"$body"
  fi
  ! closes_issue "$body" ||
    die "The planning pull request body must not close #$n. Use Refs #$n."
  main_git show-ref --verify --quiet "refs/heads/$branch" || rc=$?
  ((rc == 0)) || die "The local branch $branch does not exist"

  find_pr --branch-only
  [[ "$PR_STATE" == open ]] || set_pr_fields ""
  existing=$PR_NUMBER
  if [[ -n "$existing" ]]; then
    [[ "$PR_BASE" == "$PATCHMILL_BASE" ]] ||
      die "Pull request #$existing targets $PR_BASE, not $PATCHMILL_BASE."
    local existing_body
    existing_body=$(tmp_file) || die "Cannot create a temporary file"
    forge_pr_body "$existing_body" "$existing" ||
      die "Cannot read the body of pull request #$existing"
    ! closes_issue "$existing_body" ||
      die "Pull request #$existing closes #$n. A planning pull request must say Refs #$n."
    has_refs_line "$existing_body" ||
      die "Pull request #$existing has no Refs #$n line."
  else
    if [[ -n "${PATCHMILL_PR_TITLE:-}" ]]; then
      title=$PATCHMILL_PR_TITLE
    else
      title_file=$(tmp_file) || die "Cannot create a temporary file"
      forge_issue_title "$title_file" ||
        die "Cannot read the title of issue #$n"
      ! has_nul "$title_file" || die "The issue title contains a NUL character"
      read_exact title "$title_file"
      title="docs(planning): $title"
    fi
  fi

  main_git push origin "refs/heads/$branch:refs/heads/$branch" >&2 ||
    die "Cannot push $branch to origin"
  if [[ -z "$existing" ]]; then
    forge_create_pr "$branch" "$PATCHMILL_BASE" "$title" "$draft" "$body" ||
      die "Cannot create the planning pull request for $branch"
    find_pr --branch-only
    [[ "$PR_STATE" == open ]] ||
      die "Cannot find the new planning pull request for $branch"
  fi
  emit PR "$PR_NUMBER"
  emit PR_URL "$PR_URL"
}
