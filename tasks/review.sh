#!/bin/bash
# Reviews a task headless with DeepSeek in the review worktree. On "done" the reviewer merges it via tasks/merge.sh.
# Usage: tasks/review.sh NNN
# The script prepares the worktree itself so the model spends no tokens on it.
main() {
  set -euo pipefail
  [[ $# -ge 1 ]] || { echo "Usage: review.sh NNN" >&2; exit 1; }
  local nr=$1 w
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  w=$(tasks/worktree.sh "task/$nr") || { echo "origin/task/$nr missing: the implementer has not pushed yet." >&2; exit 1; }
  cd "$w"
  pi -p --approve --model "${REVIEW_MODEL:-deepseek/deepseek-v4-pro}" --thinking "${REVIEW_THINKING:-high}" \
    --name "review $nr" "/review $nr"
}
main "$@"
exit
