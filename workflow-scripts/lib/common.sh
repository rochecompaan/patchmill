# shellcheck shell=bash
# Shared helpers for every Patchmill Shared script.
#
# Contract: stdout carries only KEY=value lines. Every message for people goes
# to stderr. Exit 0 means yes or done, 1 no or not yet, 2 an error, and 3 (only
# pr-merged) a pull request that closed without a merge.

set -euo pipefail

# The jq (Oniguruma) class content for JavaScript `\s`. The jq `\s` is ASCII
# only, so the scripts never use it.
JS_SPACE='\t\n\x{0B}\f\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}'

# Print a reason on stderr and exit 2.
die() {
  printf '%s\n' "$*" >&2
  exit 2
}

# Print a message for people on stderr.
note() {
  printf '%s\n' "$*" >&2
}

# Exit 2 when a tool is not on PATH.
need_tool() {
  local tool
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed"
  done
}

# Exit 2 when an environment variable is empty.
require_env() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || die "$name is not set"
  done
}

# Print `KEY=value` on stdout. A value with a new line is an error.
emit() {
  [[ "$2" != *$'\n'* ]] || die "Output value of $1 contains a new line"
  printf '%s=%s\n' "$1" "$2"
}

# The absolute path with the symlinks of its nearest existing ancestor
# resolved, and the missing rest appended. Portable: no GNU `realpath -m`.
canonical_path() {
  local path=$1 rest="" dir
  [[ "$path" == /* ]] || path="$PWD/$path"
  while [[ "$path" != / && "$path" == */ ]]; do path=${path%/}; done
  while [[ "$path" != / && ! -d "$path" ]]; do
    rest="/${path##*/}$rest"
    path=${path%/*}
    [[ -n "$path" ]] || path=/
  done
  dir=$(cd -P -- "$path" && pwd -P) || return 1
  [[ "$dir" != / ]] || dir=""
  dir+=$rest
  printf '%s\n' "${dir:-/}"
}

# expect_json <file> <type> <tool> [pages]
# Return 0 when the file holds exactly one JSON value of the type (object or
# array). With `pages`, it may hold one array for each page of a paginated
# list. Else print a reason and return 1, so an empty or odd answer is an error
# and never reads as "no" or "not yet".
expect_json() {
  if jq -se --arg t "$2" --arg pages "${4:-}" \
    '(if $pages == "pages" then length > 0 else length == 1 end)
      and all(.[]; type == $t)' \
    <"$1" >/dev/null 2>&1; then
    return 0
  fi
  printf '%s gave an unexpected answer: expected a JSON %s\n' "$3" "$2" >&2
  return 1
}

# jq definitions that check the fields a script reads, so a wrongly shaped
# record is an error and never reads as "no" or "not yet".
# The forge adapters use it.
# shellcheck disable=SC2016,SC2034 # jq variables, not shell variables.
JQ_CHECKS='
  def fail($what): error("unexpected answer: \($what)");
  def text_or_empty($what):
    if . == null then "" elif type == "string" then . else fail($what) end;
  def field_text($key):
    if type == "object" and has($key) then .[$key] | text_or_empty($key)
    else fail($key) end;
  def issue_labels:
    if (.labels | type) == "array" then
      .labels[] | (.name | if type == "string" then . else fail("label name") end)
    else fail("labels") end;
  def issue_state:
    if .state == "open" or .state == "closed" then .state else fail("issue state") end;
  def checked_pr:
    if (.number | type) == "number" and (.state == "open" or .state == "closed")
      and (.base | type) == "object" and (.base.ref | type) == "string"
      and (.head | type) == "object" and (.head.ref | type) == "string"
      and (.head.repo == null or ((.head.repo | type) == "object"
        and (.head.repo.full_name | type) == "string"))
    then . else fail("pull request record") end;'

# Return 0 when the file contains a NUL byte.
has_nul() {
  # shellcheck disable=SC2094 # Both sides only read the file.
  ! tr -d '\000' <"$1" | cmp -s - "$1"
}

# A jq regex that matches the text literally, with each ASCII letter as a class
# such as `[cC]`. The scripts use it instead of the jq `i` flag, whose Unicode
# case folding differs from JavaScript `/i`.
ascii_ci() {
  local text=$1 out="" c i
  # shellcheck disable=SC1003 # The backslash is a literal character.
  local meta='.^$|?*+()[]{}\'
  local LC_ALL=C
  for ((i = 0; i < ${#text}; i++)); do
    c=${text:i:1}
    if [[ "$c" == [a-zA-Z] ]]; then
      out+="[${c,,}${c^^}]"
    elif [[ "$meta" == *"$c"* ]]; then
      out+="\\$c"
    else
      out+=$c
    fi
  done
  printf '%s' "$out"
}

# A new temporary file in the script's own temporary directory. A failure is
# exit 2: call it as `x=$(tmp_file) || die ...` or `|| return 1`, so the
# caller stops also where errexit is off.
tmp_file() {
  mktemp "$PATCHMILL_SCRIPT_TMP/tmp.XXXXXX" || die "Cannot create a temporary file"
}

# Read a file into the named variable with its exact bytes, trailing new lines
# too. A failed read is exit 2, so it never looks like an empty file.
read_exact() {
  local __name=$1 __file=$2 __content
  __content=$(cat -- "$__file" && printf x) || die "Cannot read $__file"
  printf -v "$__name" '%s' "${__content%x}"
}

# Check the engine variables, find the main checkout, and load the forge
# adapter of the host.
load_context() {
  local host=$1
  require_env PATCHMILL_ISSUE PATCHMILL_HOST PATCHMILL_REPO PATCHMILL_BASE
  [[ "$PATCHMILL_ISSUE" =~ ^[1-9][0-9]*$ ]] ||
    die "PATCHMILL_ISSUE is not a positive integer: $PATCHMILL_ISSUE"
  [[ "$PATCHMILL_REPO" =~ ^[^/[:space:]]+/[^/[:space:]]+$ ]] ||
    die "PATCHMILL_REPO is not owner/repo: $PATCHMILL_REPO"
  [[ "$PATCHMILL_HOST" == "$host" ]] ||
    die "PATCHMILL_HOST is $PATCHMILL_HOST, but this script is for $host"
  case "$host" in
    github-gh) need_tool git jq gh ;;
    forgejo-tea) need_tool git jq tea ;;
    *) die "Unknown host: $host" ;;
  esac
  PATCHMILL_SCRIPT_TMP=$(mktemp -d) || die "Cannot create a temporary directory"
  # The trap reads the variable when it runs, so no path is parsed as code.
  trap 'rm -rf -- "$PATCHMILL_SCRIPT_TMP"' EXIT
  local list
  list=$(git worktree list --porcelain) ||
    die "Cannot read the Git worktrees. Run the script in the repository."
  MAIN_CHECKOUT=${list%%$'\n'*}
  [[ "$MAIN_CHECKOUT" == "worktree "* ]] || die "Cannot find the main checkout"
  MAIN_CHECKOUT=${MAIN_CHECKOUT#worktree }
  # shellcheck source=/dev/null
  source "$PATCHMILL_LIB/forge-$host.sh"
}

# Run git in the main checkout.
main_git() {
  git -C "$MAIN_CHECKOUT" "$@"
}

# Fetch every branch of origin and prune the remote-tracking branches that
# origin no longer has. The explicit refspec also prunes refs that a narrowed
# remote.origin.fetch would leave stale. `--refmap=` ignores the configured
# mappings, so the fetch changes no ref outside refs/remotes/origin/. Extra git
# options come first.
fetch_origin() {
  main_git "$@" fetch --prune --no-tags --no-recurse-submodules --refmap= origin \
    '+refs/heads/*:refs/remotes/origin/*' >&2 ||
    die "git fetch --prune origin failed"
}

PATCHMILL_LIB=$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=names.sh
source "$PATCHMILL_LIB/names.sh"
# shellcheck source=body.sh
source "$PATCHMILL_LIB/body.sh"
# shellcheck source=pr.sh
source "$PATCHMILL_LIB/pr.sh"
# shellcheck source=issue.sh
source "$PATCHMILL_LIB/issue.sh"
# shellcheck source=workspace.sh
source "$PATCHMILL_LIB/workspace.sh"
# shellcheck source=cleanup.sh
source "$PATCHMILL_LIB/cleanup.sh"
