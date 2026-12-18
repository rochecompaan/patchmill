# shellcheck shell=bash
# Forge adapter for Forgejo and Gitea through the `tea` CLI. A read function
# writes its result to the file in its first argument. Every function returns
# non-zero and writes the reason to stderr when the forge call fails.

# The work-in-progress title prefix that makes a Forgejo pull request a draft,
# as DRAFT_PREFIX in src/host/forgejo-tea.ts: an optional `[`, `draft` or
# `wip` in any letter case, an optional `]`, spaces, then `:`, `-` or a space.
TEA_DRAFT_RE="^\\[?(?:$(ascii_ci draft)|$(ascii_ci wip))\\]?[$JS_SPACE]*[:\\-$JS_SPACE]"

# Run tea with the repository and login options, stdout into a file. On
# failure, print the command and its stderr.
tea_call() {
  local out=$1 err args
  shift
  err=$(tmp_file) || return 1
  args=("$@" --repo "$PATCHMILL_REPO")
  [[ -z "${PATCHMILL_TEA_LOGIN:-}" ]] || args+=(--login "$PATCHMILL_TEA_LOGIN")
  if tea "${args[@]}" >"$out" 2>"$err"; then
    return 0
  fi
  printf 'tea %s failed: %s\n' "${args[*]}" "$(cat -- "$err")" >&2
  return 1
}

# tea_api <out> <type> <tea api arguments>...
# Run `tea api` and check that the answer is JSON of the type.
tea_api() {
  local out=$1 type=$2
  shift 2
  tea_call "$out" api "$@" && expect_json "$out" "$type" tea
}

# Run a jq filter on a file into another file.
jq_file() {
  local out=$1 in=$2
  shift 2
  if jq "$@" <"$in" >"$out"; then
    return 0
  fi
  printf 'jq could not read the answer of tea\n' >&2
  return 1
}

# One tab-separated line for each pull request: number, state, draft, base,
# URL, head branch, head repository, merge commit. The head branch comes from
# head.label when head.ref is a refs/pull/ ref, as headBranch does.
# shellcheck disable=SC2016 # jq variables, not shell variables.
TEA_PR_DEFS='
  def head_branch:
    (.head.ref // "") as $ref
    | if ($ref | startswith("refs/pull/")) then
        ((.head.label // "") | sub("^.*:"; "")) as $label
        | if $label == "" then $ref else $label end
      else $ref end;
  def line:
    (if .merged == false then false
     elif .merged == true and .state == "closed" then true
     else error("unexpected answer: merged") end) as $merged
    | [ .number,
        (if $merged then "merged" elif .state == "open" then "open" else "closed" end),
        ((.draft == true) or ((.title // "") | test($draft_re))),
        .base.ref,
        .html_url,
        head_branch,
        (.head.repo.full_name // ""),
        (if $merged then (.merge_commit_sha // "") else "" end) ]
    | map(tostring) | join("\t");'

tea_issue() {
  tea_api "$1" object "/repos/{owner}/{repo}/issues/$PATCHMILL_ISSUE"
}

forge_issue_title() {
  local raw
  raw=$(tmp_file) || return 1
  tea_issue "$raw" && jq_file "$1" "$raw" -j "$JQ_CHECKS .title | text_or_empty(\"title\")"
}

forge_issue_state() {
  local raw
  raw=$(tmp_file) || return 1
  tea_issue "$raw" && jq_file "$1" "$raw" -j "$JQ_CHECKS issue_state"
}

forge_issue_labels() {
  local raw
  raw=$(tmp_file) || return 1
  tea_issue "$raw" && jq_file "$1" "$raw" -r "$JQ_CHECKS issue_labels"
}

forge_branch_prs() {
  local out=$1 branch=$2 raw page count lines
  raw=$(tmp_file) || return 1
  lines=$(tmp_file) || return 1
  : >"$out"
  for ((page = 1; ; page++)); do
    tea_api "$raw" array \
      "/repos/{owner}/{repo}/pulls?state=all&page=$page&limit=50" || return 1
    jq_file "$lines" "$raw" -r --arg b "$branch" --arg r "$PATCHMILL_REPO" \
      --arg draft_re "$TEA_DRAFT_RE" "$JQ_CHECKS $TEA_PR_DEFS
      if type != \"array\" then error(\"tea returned a non-array JSON payload\")
      else .[] | checked_pr | select(head_branch == \$b
        and ((.head.repo.full_name // \"\") | ascii_downcase) == (\$r | ascii_downcase))
      | line end" || return 1
    cat -- "$lines" >>"$out" || return 1
    # A server can cap a page below the limit, so only an empty page ends
    # the list.
    count=$(jq 'length' <"$raw") || return 1
    ((count > 0)) || return 0
    if ((page >= 1000)); then
      printf 'tea listed more than 1000 pages of pull requests.\n' >&2
      return 1
    fi
  done
}

forge_pr() {
  local raw
  raw=$(tmp_file) || return 1
  tea_api "$raw" object "/repos/{owner}/{repo}/pulls/$2" &&
    jq_file "$1" "$raw" -r --arg draft_re "$TEA_DRAFT_RE" "$JQ_CHECKS $TEA_PR_DEFS checked_pr | line"
}

forge_pr_body() {
  local raw
  raw=$(tmp_file) || return 1
  tea_api "$raw" object "/repos/{owner}/{repo}/pulls/$2" &&
    jq_file "$1" "$raw" -j "$JQ_CHECKS field_text(\"body\")"
}

forge_set_pr_body() {
  local sink data
  sink=$(tmp_file) || return 1
  data=$(tmp_file) || return 1
  jq_file "$data" "$2" -Rs '{body: .}' &&
    tea_call "$sink" api --method PATCH "/repos/{owner}/{repo}/pulls/$1" \
      -d @- <"$data"
}

# Remove the work-in-progress prefix from the title, then leading spaces, as
# markPullRequestReady does. Repeat while a prefix is left, so one write makes
# the pull request ready.
forge_mark_ready() {
  local raw title new data sink
  raw=$(tmp_file) || return 1
  title=$(tmp_file) || return 1
  new=$(tmp_file) || return 1
  data=$(tmp_file) || return 1
  sink=$(tmp_file) || return 1
  tea_api "$raw" object "/repos/{owner}/{repo}/pulls/$1" || return 1
  jq_file "$title" "$raw" -j '.title // ""' || return 1
  if has_nul "$title"; then
    printf 'The title of pull request #%s contains a NUL character.\n' "$1" >&2
    return 1
  fi
  # shellcheck disable=SC2016 # jq variables, not shell variables.
  jq_file "$new" "$raw" -j --arg draft_re "$TEA_DRAFT_RE" --arg sp "^[$JS_SPACE]+" \
    'def strip: if test($draft_re) then sub($draft_re; "") | sub($sp; "") | strip
      else . end;
    (.title // "") | strip' || return 1
  if cmp -s -- "$title" "$new"; then
    if [[ "$(jq -r '.draft == true' <"$raw")" == true ]]; then
      printf 'Pull request #%s is a draft, but its title has no known work-in-progress prefix.\n' "$1" >&2
      return 1
    fi
    return 0
  fi
  # Forgejo ignores an empty title, so the pull request would stay a draft.
  if [[ ! -s "$new" ]]; then
    printf 'Pull request #%s would get an empty title. Give it a title, then rerun.\n' "$1" >&2
    return 1
  fi
  jq_file "$data" "$new" -Rs '{title: .}' &&
    tea_call "$sink" api --method PATCH "/repos/{owner}/{repo}/pulls/$1" \
      -d @- <"$data"
}

# forge_create_pr <head> <base> <title> <draft> <body-file>
forge_create_pr() {
  local sink title=$3 body
  sink=$(tmp_file) || return 1
  read_exact body "$5"
  [[ "$4" != true ]] || title="WIP: $title"
  tea_call "$sink" pulls create --head "$1" --base "$2" --title "$title" \
    --description "$body"
}
