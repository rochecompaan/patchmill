# shellcheck shell=bash
# Issue commands.

# has-label <label>: exit 0 when the issue has the label in any letter case,
# as specExplainerRequest matches it.
cmd_has_label() {
  [[ $# -eq 1 && -n "$1" ]] || die "Usage: has-label <label>"
  local labels label want=${1,,}
  labels=$(tmp_file) || die "Cannot create a temporary file"
  forge_issue_labels "$labels" ||
    die "Cannot read the labels of issue #$PATCHMILL_ISSUE"
  while IFS= read -r label; do
    [[ "${label,,}" != "$want" ]] || exit 0
  done <"$labels"
  exit 1
}
