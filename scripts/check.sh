#!/bin/bash
# All checks that must be green before a task counts as done.
# Usage: scripts/check.sh [backend|frontend|bridge|analyzer|desktop|android|setup]   (no argument: all; android only with an Android SDK)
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

if [[ $what == all || $what == analyzer ]]; then
  echo "== analyzer"
  (
    cd analyzer
    # Without the models: they need several GB, and the tests bring their own.
    uv sync --frozen --quiet --inexact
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

if [[ $what == all || $what == android ]]; then
  export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
  if [[ -z ${JAVA_HOME:-} && -d $HOME/Android/jdk-21 ]]; then export JAVA_HOME=$HOME/Android/jdk-21; fi
  if [[ -d $ANDROID_HOME/platforms ]] && { [[ -n ${JAVA_HOME:-} ]] || command -v java >/dev/null; }; then
    echo "== android"
    (cd android && ./gradlew --quiet --console=plain testDebugUnitTest lintDebug assembleDebug)
  elif [[ $what == android ]]; then
    echo "No Android SDK or JDK found, see android/README.md" >&2
    exit 1
  else
    echo "== android SKIPPED: no Android SDK or JDK found, see android/README.md"
  fi
fi
if [[ $what == all || $what == setup ]]; then
  echo "== setup"
  scripts/test-setup.sh
fi
echo "== all checks green"
