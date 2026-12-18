# shellcheck shell=bash
# Forge adapter for GitHub through the `gh` CLI. A read function writes its
# result to the file in its first argument. Every function returns non-zero
# and writes the reason to stderr when the forge call fails.

# Run gh with stdout into a file. On failure, print the command and its
# stderr.
gh_call() {
  local out=$1 err
  shift
  err=$(tmp_file) || return 1
  if gh "$@" >"$out" 2>"$err"; then
    return 0
  fi
  printf 'gh %s failed: %s\n' "$*" "$(cat -- "$err")" >&2
  return 1
}

# gh_api <out> <type> <gh api arguments>...
# Run `gh api` and check that the answer is JSON of the type.
gh_api() {
  local out=$1 type=$2 pages=""
  shift 2
  # `gh api --paginate` prints one array for each page.
  [[ " $* " != *" --paginate "* ]] || pages=pages
  gh_call "$out" api "$@" && expect_json "$out" "$type" gh "$pages"
}

# Run a jq filter on a file into another file.
jq_file() {
  local out=$1 in=$2
  shift 2
  if jq "$@" <"$in" >"$out"; then
    return 0
  fi
  printf 'jq could not read the answer of gh\n' >&2
  return 1
}

# One tab-separated line for each pull request: number, state, draft, base,
# URL, head branch, head repository, merge commit.
# shellcheck disable=SC2016 # jq variables, not shell variables.
GH_PR_LINE='
  (if has("merged_at") | not then error("unexpected answer: no merged_at")
   elif .merged_at == null then false
   elif (.merged_at | type) == "string" and .merged_at != ""
     and .state == "closed" then true
   else error("unexpected answer: merged_at") end) as $merged
  | if (.draft | type) != "boolean" then error("unexpected answer: draft")
    else . end
  | [ .number,
      (if $merged then "merged" elif .state == "open" then "open" else "closed" end),
      (.draft == true),
      .base.ref,
      .html_url,
      .head.ref,
      (.head.repo.full_name // ""),
      (if $merged then (.merge_commit_sha // "") else "" end) ]
  | map(tostring) | join("\t")'

gh_issue() {
  gh_api "$1" object "repos/$PATCHMILL_REPO/issues/$PATCHMILL_ISSUE"
}

forge_issue_title() {
  local raw
  raw=$(tmp_file) || return 1
  gh_issue "$raw" && jq_file "$1" "$raw" -j "$JQ_CHECKS .title | text_or_empty(\"title\")"
}

forge_issue_state() {
  local raw
  raw=$(tmp_file) || return 1
  gh_issue "$raw" && jq_file "$1" "$raw" -j "$JQ_CHECKS issue_state"
}

forge_issue_labels() {
  local raw
  raw=$(tmp_file) || return 1
  gh_issue "$raw" && jq_file "$1" "$raw" -r "$JQ_CHECKS issue_labels"
}

forge_branch_prs() {
  local raw owner=${PATCHMILL_REPO%%/*}
  raw=$(tmp_file) || return 1
  # gh encodes the -f fields of a GET as query parameters, so a branch name
  # with +, & or # stays as it is.
  gh_api "$raw" array --paginate --method GET "repos/$PATCHMILL_REPO/pulls" \
    -f state=all -f "head=$owner:$2" -f per_page=100 &&
    jq_file "$1" "$raw" -r --arg b "$2" --arg r "$PATCHMILL_REPO" "$JQ_CHECKS
      .[] | checked_pr | select(.head.ref == \$b
        and ((.head.repo.full_name // \"\") | ascii_downcase) == (\$r | ascii_downcase))
      | $GH_PR_LINE"
}

forge_pr() {
  local raw
  raw=$(tmp_file) || return 1
  gh_api "$raw" object "repos/$PATCHMILL_REPO/pulls/$2" &&
    jq_file "$1" "$raw" -r "$JQ_CHECKS checked_pr | $GH_PR_LINE"
}

forge_pr_body() {
  local raw
  raw=$(tmp_file) || return 1
  gh_api "$raw" object "repos/$PATCHMILL_REPO/pulls/$2" &&
    jq_file "$1" "$raw" -j "$JQ_CHECKS field_text(\"body\")"
}

forge_set_pr_body() {
  local sink
  sink=$(tmp_file) || return 1
  gh_call "$sink" pr edit "$1" --repo "$PATCHMILL_REPO" --body-file - <"$2"
}

forge_mark_ready() {
  local sink
  sink=$(tmp_file) || return 1
  gh_call "$sink" pr ready "$1" --repo "$PATCHMILL_REPO"
}

# forge_create_pr <head> <base> <title> <draft> <body-file>
forge_create_pr() {
  local sink args
  sink=$(tmp_file) || return 1
  args=(pr create --repo "$PATCHMILL_REPO" --head "$1" --base "$2"
    --title "$3" --body-file -)
  [[ "$4" != true ]] || args+=(--draft)
  gh_call "$sink" "${args[@]}" <"$5"
}
