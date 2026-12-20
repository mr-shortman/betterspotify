#!/bin/bash
# Implements a task headless with the local Qwen in the main checkout (pi print mode).
# Usage: tasks/implement.sh [NNN]   (no number: next ready task)
main() {
  set -euo pipefail
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  pi -p --approve --model "${IMPLEMENT_MODEL:-llama-cpp/qwen4-35b-a3b}" --name "implement ${1:-next}" \
    "/implement ${1:-next}"
}
main "$@"
exit
