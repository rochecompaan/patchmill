# shellcheck shell=bash
# Branch and worktree names. These follow src/kernel/names.ts.

# The slug of a title: lowercase ASCII, each run of other characters as one
# `-`, no `-` at either end, at most 48 characters.
slugify() {
  local slug
  # shellcheck disable=SC2018,SC2019 # The slug lowercases ASCII only.
  slug=$(printf '%s' "$1" | LC_ALL=C tr 'A-Z' 'a-z' |
    LC_ALL=C tr -c 'a-z0-9' '-' | LC_ALL=C tr -s '-') ||
    die "Cannot make a slug of the title"
  slug=${slug#-}
  slug=${slug%-}
  slug=${slug:0:48}
  slug=${slug%-}
  printf '%s' "$slug"
}

# The Issue branch for a new issue: agent/issue-N-<slug>, or agent/issue-N.
issue_branch_name() {
  local slug
  slug=$(slugify "$2")
  if [[ -z "$slug" ]]; then
    printf 'agent/issue-%s' "$1"
  else
    printf 'agent/issue-%s-%s' "$1" "$slug"
  fi
}

# Return 0 when the branch belongs to the issue: agent/issue-N or
# agent/issue-N-*. Planning branches match too.
is_issue_branch() {
  [[ "$2" == "agent/issue-$1" || "$2" == "agent/issue-$1-"* ]]
}

# Return 0 for a Planning branch of the issue: agent/issue-N[-slug]--spec or
# --plan, with a slugify result of at most 48 characters as the slug.
is_planning_branch() {
  local re="^agent/issue-$1(-([a-z0-9]+(-[a-z0-9]+)*))?--(spec|plan)$"
  [[ "$2" =~ $re ]] || return 1
  ((${#BASH_REMATCH[2]} <= 48))
}

# The worktree directory name of a branch: each `/` becomes `-`.
worktree_dir_name() {
  printf '%s' "${1//\//-}"
}
