---
description: Implement a task from tasks/ and push it as a branch off develop (no number: next ready task)
argument-hint: "[NNN]"
---
Implement a task from `tasks/`. Follow AGENTS.md and the guardrails. Work through these steps in order.

0. Determine the number: requested is `${1:-next}`. If it says `next`, run `tasks/status.sh --next` and take that number.
   If the script prints nothing, show me `tasks/status.sh` and stop. Below, NNN is that number.
1. Create the branch off develop:
   ```sh
   git fetch --prune origin
   git switch -c task/NNN origin/develop
   ```
   If `origin/task/NNN` already exists, the task is in progress: stop and tell me to use `/rework NNN`.
   If the checkout has uncommitted changes that do not belong to this task: abort and tell me.
2. Read the whole task: `ls tasks/NNN-*.md`, then the file.
3. Dependencies: `tasks/status.sh` shows them. Every task under "Depends on" must be merged into develop, every other
   condition there must hold in the checkout. Otherwise: status `blocked`, reason under "## Report", continue with 8.
4. Set the status to `in progress`.
5. Read the files under "## Files" and the sections of docs/ the task names. Other files only when you need them.
6. Implement in small steps. After each change run the fast checks of the part you touched
   (`cd backend && uv run pytest -q && uv run mypy` or `cd frontend && pnpm typecheck && pnpm test`).
   Write the tests from the acceptance criteria. Run `cd backend && uv run ruff format . && uv run ruff check --fix .`
   before committing backend code.
7. Run every command under "## Check commands". If something is red, fix it. If the same error fails three times: stop,
   status `blocked`, error and attempts in the report.
8. Replace the placeholder under "## Report" with:
   - changed files, one sentence each
   - result of each check command in one line (e.g. "scripts/check.sh: green, backend 52 passed, frontend 14 passed")
   - each acceptance criterion: met or not, and why
   - deviations from the task and open questions
   Check off met acceptance criteria (`- [x]`). Status `in review` (or `blocked`).
9. Commit, bring up to date with develop, push:
   ```sh
   git add -A && git commit -m "NNN: <task title>"
   git fetch origin && git merge --no-edit origin/develop
   ```
   On conflicts resolve them and run the check commands again. Then:
   ```sh
   git push -u origin task/NNN
   ```

At the end answer with one line only: number, status and the most important point.
