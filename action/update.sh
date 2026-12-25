#!/usr/bin/env bash
set -euo pipefail

# A job can run this step more than once, so each run reads only files that it wrote itself.
work=$(mktemp -d "$RUNNER_TEMP/niksi-update.XXXXXX")
report="$work/report.md"
body="$work/pull-request.md"
before="$work/skills-before.json"
# GitHub drops a job summary over 1 MiB and refuses a pull request body over 65,536 characters.
summary_limit=1000000
body_limit=60000
bot_name="github-actions[bot]"
bot_email="41898282+github-actions[bot]@users.noreply.github.com"

check_ref() {
  if [ "$INPUT_PULL_REQUEST" = true ] && [[ "${GITHUB_REF:-}" != refs/heads/* ]]; then
    echo "::error::Update mode opens a pull request only from a branch, and this run is on ${GITHUB_REF:-no ref}. Set pull-request to false to write only the report."
    exit 2
  fi
  if [ "$INPUT_PULL_REQUEST" = true ] && [ "$INPUT_BRANCH" = "${GITHUB_REF#refs/heads/}" ]; then
    echo "::error::branch must differ from ${GITHUB_REF#refs/heads/}, the branch this run is on."
    exit 2
  fi
}

# actions/checkout leaves GITHUB_TOKEN in the Git config. Replace it with the token input.
use_token() {
  if [ -z "${INPUT_TOKEN:-}" ]; then return; fi
  export GH_TOKEN="$INPUT_TOKEN"
  local basic
  basic=$(printf 'x-access-token:%s' "$INPUT_TOKEN" | base64 | tr -d '\n')
  echo "::add-mask::$basic"
  export GIT_CONFIG_COUNT=2
  export GIT_CONFIG_KEY_0="http.$GITHUB_SERVER_URL/.extraheader" GIT_CONFIG_VALUE_0=""
  export GIT_CONFIG_KEY_1="http.$GITHUB_SERVER_URL/.extraheader" GIT_CONFIG_VALUE_1="AUTHORIZATION: basic $basic"
}

# Prints the report in at most $1 bytes, after the notice $2 when that leaves something out.
fit_report() {
  if [ "$(wc -c < "$report")" -gt "$1" ]; then printf '%s\n\n' "$2"; fi
  LC_ALL=C awk -v limit="$1" -f "$(dirname "${BASH_SOURCE[0]}")/fit-report.awk" "$report"
}

write_body() {
  {
    echo "\`nik update\` found skill updates. Read its review before you merge."
    echo
    if [ "${INPUT_DEFAULT_TOKEN:-}" = true ]; then
      echo "GitHub starts no workflows for a pull request that \`GITHUB_TOKEN\` opens. To start pending checks, someone with write access can select ‘Approve workflows to run’ on this pull request."
      echo
    fi
    fit_report "$body_limit" "GitHub limits the length of a pull request, so this review is not complete. Read more of it in the job summary: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
  } > "$body"
}

push_branch() {
  if git fetch -q origin "refs/heads/$INPUT_BRANCH" 2> /dev/null \
    && [ "$(git rev-parse 'FETCH_HEAD^{tree}')" = "$(git rev-parse 'HEAD^{tree}')" ]; then
    echo "$INPUT_BRANCH already has these changes."
    return
  fi
  git push -q --force origin "HEAD:refs/heads/$INPUT_BRANCH"
}

# The lockfile entry of a skill changes only when nik update landed the skill. Commit the lockfile
# and the copies of those skills, and nothing when there are none: a failed update may have written
# some of its copies, and earlier steps of the job other files. The paths are NUL-separated so that
# any path survives. `nik list` adds what is on disk to each entry, so that part is not compared.
updated_paths() {
  nik list --project --json > "$work/skills-after.json"
  jq -j --slurpfile before "$before" '
    def entry: del(.state, .modified, .agents, .links);
    ($before[0].skills | map({key: .name, value: entry}) | from_entries) as $recorded
    | (.lockfile | sub("/[^/]*$"; "")) as $root
    | [.skills[] | select(entry != $recorded[.name])] as $landed
    | if $landed == [] then empty else
        (.lockfile,
        ($landed[] | select(.copy == true)
          | if .copyPath == "." then "\($root)/\(.name)"
            elif .copyPath then "\($root)/\(.copyPath)/\(.name)"
            else .links[] end)) + "\u0000"
      end' "$work/skills-after.json"
}

stage_update() {
  local updated=() path untracked="$work/untracked-paths"
  update_paths=()
  updated_paths > "$work/updated-paths"
  while IFS= read -r -d '' path; do updated+=("$path"); done < "$work/updated-paths"
  if [ "${#updated[@]}" -eq 0 ]; then return; fi

  # Ignored files stay out, as they did when the action staged the whole tree. A copy can hold
  # more new files than fit in one command line, so Git reads them from a file.
  GIT_LITERAL_PATHSPECS=1 git ls-files -z --others --exclude-standard -- "${updated[@]}" > "$untracked"
  if [ -s "$untracked" ]; then
    GIT_LITERAL_PATHSPECS=1 git add --pathspec-from-file="$untracked" --pathspec-file-nul
  fi

  for path in "${updated[@]}"; do
    if [ -n "$(GIT_LITERAL_PATHSPECS=1 git ls-files -- "$path")" ]; then update_paths+=("$path"); fi
  done
  if [ "${#update_paths[@]}" -gt 0 ]; then GIT_LITERAL_PATHSPECS=1 git add -u -- "${update_paths[@]}"; fi
}

open_pull_request() {
  local base="${GITHUB_REF#refs/heads/}" open number url
  open=$(gh pr list --head "$INPUT_BRANCH" --base "$base" --state open --json number,url \
    --jq '.[0] | select(.) | "\(.number) \(.url)"')
  number="${open%% *}"
  url="${open#* }"

  stage_update
  if [ "${#update_paths[@]}" -eq 0 ] \
    || GIT_LITERAL_PATHSPECS=1 git diff --cached --quiet -- "${update_paths[@]}"; then
    echo "Nothing to update."
    if [ -n "$open" ] && [ "$status" -eq 0 ]; then
      gh pr close "$number" --delete-branch --comment "\`nik update\` found no update to apply, so this pull request is no longer needed. The job summary lists any skill that waits for the cooldown."
    fi
    return
  fi

  git switch -q -C "$INPUT_BRANCH"
  GIT_LITERAL_PATHSPECS=1 git -c user.name="$bot_name" -c user.email="$bot_email" \
    commit -q -m "$INPUT_TITLE" -- "${update_paths[@]}"
  push_branch
  write_body
  if [ -n "$open" ]; then
    gh pr edit "$number" --title "$INPUT_TITLE" --body-file "$body" > /dev/null
  else
    url=$(gh pr create --head "$INPUT_BRANCH" --base "$base" --title "$INPUT_TITLE" --body-file "$body")
  fi
  echo "pull-request-url=$url" >> "$GITHUB_OUTPUT"
}

stop_without_pull_request() {
  echo "::error::nik update exited $status. See https://github.com/osrim/niksi/blob/main/docs/ci.md#exit-codes"
  exit "$status"
}

check_ref

args=(update --project --yes --report "$report")
if [ -n "${INPUT_SOURCE:-}" ]; then args+=(--source "$INPUT_SOURCE"); else args+=(--all); fi
if [ "$INPUT_PULL_REQUEST" = true ] && ! nik list --project --json > "$before"; then
  echo "::error::The action could not list the skills before the update, so it updated nothing."
  exit 1
fi
status=0
nik "${args[@]}" || status=$?
if [ -s "$report" ]; then
  fit_report "$summary_limit" "GitHub limits a job summary to 1 MiB, so this review is not complete. The \`report\` output of this step names the file with all of it." >> "$GITHUB_STEP_SUMMARY"
  echo "report=$report" >> "$GITHUB_OUTPUT"
else
  stop_without_pull_request
fi

case "$status" in
  0) ;;
  1) echo "::error::A skill failed to update. The job summary lists each one under Not updated." ;;
  3) echo "::error::A skill needs a person. Findings need approval in a terminal with nik update <skill>, or niksi.json doesn't allow its source. The job summary lists each one under Needs a person." ;;
  *) stop_without_pull_request ;;
esac
if [ "$INPUT_PULL_REQUEST" = true ]; then
  use_token
  open_pull_request
fi
exit "$status"
