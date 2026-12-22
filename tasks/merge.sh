#!/bin/bash
# Merges origin/task/NNN into develop: only if the task is "done" there, the merge has no conflict and scripts/check.sh is
# green on the result. The merge commit removes the task file (it stays in the history). Pushes develop and then deletes the
# task branch on origin.
# Usage: tasks/merge.sh NNN
# Exit codes: 1 precondition missing, 2 conflict with develop, 3 checks red after the merge
main() {
  set -euo pipefail
  local nr=${1:?Usage: merge.sh NNN}
  local branch="origin/task/$nr"
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  local w
  # If this script runs inside the worktree itself, the next line switches its checkout: that is why everything is in
  # main(), which bash reads completely before running it.
  w=$(tasks/worktree.sh develop)
  cd "$w"
  git rev-parse -q --verify "$branch" >/dev/null || { echo "$branch missing" >&2; exit 1; }

  local file title status
  file=$(git ls-tree --name-only "$branch" tasks/ | grep -E "^tasks/$nr-" | head -1)
  [[ -n $file ]] || { echo "No task file tasks/$nr-* on $branch" >&2; exit 1; }
  title=$(git show "$branch:$file" | sed -n '1s/^# *//p')
  status=$(git show "$branch:$file" | sed -n 's/^Status: *//p' | head -1)
  [[ $status == done ]] || { echo "Task $nr has status \"$status\", not \"done\"" >&2; exit 1; }

  if ! git merge -q --no-ff "$branch" -m "Merge task/$nr: ${title#"$nr "}"; then
    git merge --abort
    echo "Conflict between task/$nr and develop. Implementer: git merge origin/develop in the branch, resolve, push." >&2
    exit 2
  fi
  git rm -q "$file"
  git commit -q --amend --no-edit
  if ! scripts/check.sh >&2; then
    git reset -q --hard "origin/develop"
    echo "After merging with develop, scripts/check.sh is red. Nothing pushed." >&2
    exit 3
  fi
  git push -q origin HEAD:develop
  git push -q origin --delete "task/$nr"
  echo "task/$nr is in develop ($(git rev-parse --short HEAD)), branch deleted."
}
main "$@"
exit
