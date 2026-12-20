#!/bin/bash
# Works off the review findings of a task headless with the local Qwen in the main checkout.
# Usage: tasks/rework.sh NNN
main() {
  set -euo pipefail
  local nr=${1:?Usage: rework.sh NNN}
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  pi -p --approve --model "${IMPLEMENT_MODEL:-llama-cpp/qwen4-35b-a3b}" --name "rework $nr" "/rework $nr"
}
main "$@"
exit
