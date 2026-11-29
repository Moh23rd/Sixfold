#!/usr/bin/env bash
# One open issue per label, updated in place.
#
# Both the flake hunt's report job and the flake watchdog write through here for
# the same reason: a red night and a missed night are each a single entry in the
# tracker, not one entry per run. The label is the key, and the title is stable,
# so an edited issue still reads as the same problem.
#
# Requires GH_TOKEN with issues: write and GITHUB_REPOSITORY. A function that
# touches an issue prints its number, and everything it reports about progress
# goes to stderr, so a caller can capture the number with `$(...)`.

ci_issue_ensure_label() {
  local label="$1" description="$2" color="$3"
  # `gh label create` fails when the label already exists, and two workflows
  # racing to create it is not a reason to fail a run.
  gh label create "$label" \
    --repo "${GITHUB_REPOSITORY:?}" \
    --description "$description" \
    --color "$color" >/dev/null 2>&1 || true
}

ci_issue_number() {
  gh issue list \
    --repo "${GITHUB_REPOSITORY:?}" \
    --label "$1" \
    --state open \
    --limit 1 \
    --json number \
    --jq '.[0].number // empty'
}

# ci_issue_upsert LABEL TITLE BODY_FILE -> the issue number, opening it if the
# label has no open issue and rewriting its body if it does.
ci_issue_upsert() {
  local label="$1" title="$2" body="$3" number
  number=$(ci_issue_number "$label")
  if [ -n "$number" ]; then
    gh issue edit "$number" --repo "${GITHUB_REPOSITORY:?}" --body-file "$body" >/dev/null
    echo "Updated issue #$number." >&2
  else
    created=$(gh issue create \
      --repo "${GITHUB_REPOSITORY:?}" \
      --title "$title" \
      --body-file "$body" \
      --label "$label")
    # Not `ci_issue_number` here: `gh issue list` is backed by the search index,
    # which does not see an issue created a second ago, and reading it back that
    # way failed the step on the first live run. The create output's own URL is
    # exact.
    number=$(printf '%s\n' "$created" | sed -n 's#.*/issues/\([0-9][0-9]*\)$#\1#p' | tail -1)
    case "$number" in
      ''|*[!0-9]*)
        echo "::error::Could not read the new issue's number from: ${created}" >&2
        return 1
        ;;
    esac
    echo "Opened issue #$number." >&2
  fi
  printf '%s\n' "$number"
}

# ci_issue_close LABEL COMMENT -> the number it closed, empty when none was
# open. Comments first, so the issue says which run closed it. Nothing to close
# is not an error: that is the ordinary case.
ci_issue_close() {
  local label="$1" comment="$2" number
  number=$(ci_issue_number "$label")
  [ -n "$number" ] || return 0
  gh issue comment "$number" --repo "${GITHUB_REPOSITORY:?}" --body "$comment" >/dev/null
  gh issue close "$number" --repo "${GITHUB_REPOSITORY:?}" --reason completed >/dev/null
  echo "Closed issue #$number." >&2
  printf '%s\n' "$number"
}
