---
description: Turn a short wish into one or more task files under tasks/ on develop that the local Qwen model can implement without asking back
argument-hint: "<wish in one sentence>"
---
The user's wish: `$ARGUMENTS`

Turn it into task files following `tasks/_template.md`. The implementer is a local model (Qwen4-35B-A3B): good at code,
weak at deciding unclear things. The more precise files, functions and acceptance criteria, the less rework.

Tasks live on `develop`. Qwen branches off there, finished tasks are merged back there.

1. Get a worktree on develop: `tasks/worktree.sh develop` prints the path W. Read and write in W (`cd W && …`), not in
   the main checkout: it may be on another branch or have foreign changes.
2. `tasks/status.sh` shows existing tasks and their state. Create nothing twice.
3. Read only what is needed to cut the task: the matching section of docs/architecture.md, the affected files, existing tests for them.
4. If the wish leaves a product question open (behavior, permissions, texts, limits), ask the user before writing. Never
   leave a decision to the implementer. Write the answer into the task. A decision that stays important after the task
   is done (it looks like a bug, or its reason is not visible in the code) also goes into docs/architecture.md in the same commit.
5. Cut: one task is one session, guideline under ~250 changed lines without tests. Split bigger work into several tasks
   with "Depends on". Make tasks that change the same files depend on each other, otherwise the merges conflict.
6. Number: `tasks/status.sh --new`, then counting up. Files of merged tasks are gone, never reuse their numbers.
7. Per task:
   - Goal in one to three sentences.
   - Background only with what is not in the code (sections of docs/architecture.md, decisions, rejected approaches).
   - Files with function/class signatures and what to do.
   - Acceptance criteria as checkable statements with concrete inputs and outputs, ideally directly test cases.
   - Check commands (at least `scripts/check.sh`).
   - "Do not" with the obvious wrong way.
   - "Depends on": task numbers (fulfilled when merged into develop), other conditions written out.
8. Commit and push to develop, only the new task files (and docs/architecture.md if changed):
   ```sh
   cd W && git add tasks/NNN-*.md && git commit -m "Task NNN: <title>" && git push origin HEAD:develop
   ```
   If the push is rejected (develop moved on), `git pull --rebase origin develop` and push again.

Answer briefly: numbers, titles, dependencies.
