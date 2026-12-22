#!/bin/bash
# All checks that must be green before a task counts as done.
# Usage: scripts/check.sh [backend|frontend|bridge|desktop]   (no argument: all)
set -euo pipefail
cd "$(dirname "$0")/.."
what=${1:-all}

if [[ $what == all || $what == backend ]]; then
  echo "== backend"
  (
    cd backend
    uv sync --frozen --quiet
    uv run ruff format --check .
    uv run ruff check .
    uv run mypy
    uv run pytest
  )
fi

if [[ $what == all || $what == bridge ]]; then
  echo "== bridge"
  (
    cd bridge
    uv sync --frozen --quiet
    uv run ruff format --check .
    uv run ruff check .
    uv run mypy
    uv run pytest
  )
fi

if [[ $what == all || $what == frontend ]]; then
  echo "== frontend"
  (
    cd frontend
    pnpm install --frozen-lockfile --prefer-offline --silent
    pnpm typecheck
    pnpm test
    pnpm build >/dev/null
  )
fi

if [[ $what == all || $what == desktop ]]; then
  echo "== desktop"
  (
    cd desktop
    pnpm install --frozen-lockfile --prefer-offline --silent
    pnpm typecheck
    pnpm test
  )
fi
echo "== all checks green"
