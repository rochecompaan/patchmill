# shellcheck shell=bash
# Pull request body rules: the closing reference, the Refs line, and the
# marked section splice.

# Run a jq regex test on the whole file. Return 0 for a match, 1 for none, and
# exit 2 when jq fails.
body_matches() {
  local rc=0
  jq -Rse --arg re "$2" 'test($re)' <"$1" >/dev/null || rc=$?
  case "$rc" in
    0) return 0 ;;
    1) return 1 ;;
    *) die "jq could not check the pull request body" ;;
  esac
}

# Return 0 when the body file closes PATCHMILL_ISSUE, by the closesIssue rule
# of src/kernel/verify.ts: no ASCII word character before the keyword, a
# keyword in any ASCII letter case, JavaScript white space, then #N or
# owner/repo#N, with no digit after N.
closes_issue() {
  local keyword keywords=""
  for keyword in close closes closed fix fixes fixed resolve resolves resolved; do
    keywords+="${keywords:+|}$(ascii_ci "$keyword")"
  done
  body_matches "$1" "(?<![A-Za-z0-9_])(?:$keywords)[$JS_SPACE]+(?:$(ascii_ci "$PATCHMILL_REPO"))?#$PATCHMILL_ISSUE(?![0-9])"
}

# Return 0 when the body file has `Refs #N` in any letter case, with no digit
# after N.
has_refs_line() {
  body_matches "$1" "(?<![A-Za-z0-9_])$(ascii_ci refs)[$JS_SPACE]+#$PATCHMILL_ISSUE(?![0-9])"
}

# Remove trailing new lines from the named variable.
trim_trailing_newlines() {
  local -n __text=$1
  while [[ "$__text" == *$'\n' ]]; do __text=${__text%$'\n'}; done
}

# The number of times the needle occurs in the text.
count_of() {
  local rest=${1//"$2"/}
  printf '%s' $(((${#1} - ${#rest}) / ${#2}))
}

# splice_section <marker> <body-file> <content-file> <out-file>
# Write the body with the marked section set to the content. The bytes outside
# the section stay as they are. This follows upsertRunCostSection.
splice_section() {
  local start="<!-- $1:start -->" end="<!-- $1:end -->"
  local body content section starts ends before_start before_end separator
  read_exact body "$2"
  read_exact content "$3"
  trim_trailing_newlines content
  section="$start"$'\n\n'"$content"$'\n\n'"$end"
  starts=$(count_of "$body" "$start")
  ends=$(count_of "$body" "$end")
  if ((starts == 0 && ends == 0)); then
    if [[ -z "$body" || "$body" == *$'\n\n' ]]; then
      separator=""
    elif [[ "$body" == *$'\n' ]]; then
      separator=$'\n'
    else
      separator=$'\n\n'
    fi
    printf '%s' "$body$separator$section" >"$4" || die "Cannot write $4"
    return 0
  fi
  before_start=${body%%"$start"*}
  before_end=${body%%"$end"*}
  if ((starts != 1 || ends != 1 || ${#before_end} < ${#before_start})); then
    die "Malformed $1 markers"
  fi
  printf '%s' "$before_start$section${body#*"$end"}" >"$4" ||
    die "Cannot write $4"
}
