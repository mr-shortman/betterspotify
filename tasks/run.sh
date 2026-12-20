#!/bin/bash
# Runs the whole loop for the next ready tasks: implement (Qwen) → review (DeepSeek) → up to 3 rework rounds → merge.
# Stops when nothing is ready, a task is blocked, or a task is still not done after 3 rework rounds.
# Usage: tasks/run.sh [count]   (default: 1 task)
main() {
  set -euo pipefail
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  local count=${1:-1} i nr round
  for ((i = 0; i < count; i++)); do
    nr=$(tasks/status.sh --next)
    [[ -n $nr ]] || { echo "No ready task."; tasks/status.sh; return 0; }
    echo "== task $nr: implement"
    tasks/implement.sh "$nr"
    # Up to 4 reviews with 3 rework rounds in between.
    for round in 1 2 3 4; do
      [[ $(branch_status "$nr") == "in review" ]] || break
      echo "== task $nr: review (round $round)"
      tasks/review.sh "$nr"
      [[ $(branch_status "$nr") == rework && $round -lt 4 ]] || break
      echo "== task $nr: rework (round $round)"
      tasks/rework.sh "$nr"
    done
    if git rev-parse -q --verify "origin/task/$nr" >/dev/null; then
      echo "Task $nr stopped with status \"$(branch_status "$nr")\" on task/$nr. Look at tasks/$nr-*.md." >&2
      return 1
    fi
    echo "== task $nr merged into develop"
  done
}

branch_status() {
  git fetch -q --prune origin
  local file
  file=$(git ls-tree --name-only "origin/task/$1" tasks/ 2>/dev/null | grep -E "^tasks/$1-" | head -1) || true
  [[ -n $file ]] || { echo merged; return; }
  git show "origin/task/$1:$file" | sed -n 's/^Status: *//p' | head -1
}

main "$@"
exit
