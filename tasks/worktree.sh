#!/bin/bash
# Puts the review worktree ../betterspotify-review on origin/<branch> (detached, no local branch) and prints its path.
# The main checkout stays untouched, whatever branch is checked out there.
# Usage: tasks/worktree.sh <branch>   e.g. develop or task/001
main() {
  set -euo pipefail
  local branch=${1:?Usage: worktree.sh <branch>}
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  local w
  w=$(realpath -m ../betterspotify-review)
  git fetch -q --prune origin
  git rev-parse -q --verify "origin/$branch" >/dev/null || { echo "origin/$branch missing" >&2; exit 1; }
  [[ -d $w ]] || git worktree add -q --detach "$w" "origin/$branch"
  if ! git -C "$w" diff --quiet || ! git -C "$w" diff --cached --quiet; then
    echo "$w has uncommitted changes, please look at them first" >&2
    exit 1
  fi
  git -C "$w" switch -q --detach "origin/$branch"
  (
    cd "$w/backend" && uv sync --frozen --quiet
    cd "$w/frontend" && pnpm install --frozen-lockfile --prefer-offline --silent
  ) >&2
  echo "$w"
}
main "$@"
exit
