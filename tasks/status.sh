#!/bin/bash
# Overview of all tasks: status on develop, status on the task branch, and what can be implemented next.
# "ready":  open, no branch yet, every task under "Depends on" is merged. merge.sh removes the file of a merged task, so a task
#           counts as merged when develop had its file once and has it no more.
# "ready?": like ready, but "Depends on" also names a condition only a human or agent can check.
# Usage: tasks/status.sh [--next|--new]   (--next: only the number of the first ready task, --new: the first number never used)
main() {
  set -euo pipefail
  cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
  git fetch -q --prune origin
  local base=origin/develop f nr title st_dev st_branch depends deps rest ready dep dst used
  used=$(git log --format= --name-only --diff-filter=A "$base" -- tasks/ | sed -nE 's|^tasks/([0-9]{3})-.*|\1|p' | sort -u)
  if [[ ${1:-} == --new ]]; then
    printf '%03d\n' $((10#$(tail -1 <<<"${used:-000}") + 1))
    return
  fi
  declare -A status_dev=()
  local files
  files=$(git ls-tree --name-only "$base" tasks/ | grep -E '^tasks/[0-9]{3}-' || true)
  for f in $files; do
    nr=${f#tasks/}; nr=${nr:0:3}
    status_dev[$nr]=$(git show "$base:$f" | sed -n 's/^Status: *//p' | head -1)
  done

  [[ ${1:-} == --next ]] || printf '%-4s %-12s %-12s %-10s %s\n' Nr develop branch "" Title
  for f in $files; do
    nr=${f#tasks/}; nr=${nr:0:3}
    title=$(git show "$base:$f" | sed -n '1s/^# *[0-9]* *//p')
    st_dev=${status_dev[$nr]}
    st_branch=–
    if git rev-parse -q --verify "origin/task/$nr" >/dev/null; then
      st_branch=$(git show "origin/task/$nr:$f" 2>/dev/null | sed -n 's/^Status: *//p' | head -1)
      st_branch=${st_branch:-?}
    fi
    depends=$(git show "$base:$f" | sed -n 's/^Depends on: *//p' | head -1)
    deps=$(grep -oE '\b[0-9]{3}\b' <<<"$depends" || true)
    rest=$(sed -E 's/\([^)]*\)//g; s/\b[0-9]{3}\b//g; s/[–,;:]|and| //g' <<<"$depends")
    ready=""
    if [[ $st_dev == open && $st_branch == – ]]; then
      ready=ready
      for dep in $deps; do
        dst=${status_dev[$dep]:-missing}
        [[ $dst == missing ]] && grep -qx "$dep" <<<"$used" && dst=done
        [[ $dst == done ]] || { ready="waits:$dep"; break; }
      done
      [[ $ready == ready && -n $rest ]] && ready="ready?"
    fi
    if [[ ${1:-} == --next ]]; then
      [[ $ready == ready ]] && { echo "$nr"; return; }
    else
      printf '%-4s %-12s %-12s %-10s %s\n' "$nr" "$st_dev" "$st_branch" "$ready" "$title"
    fi
  done
}
main "$@"
exit
