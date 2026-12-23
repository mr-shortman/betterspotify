---
description: Work off the review findings of a task
argument-hint: "<NNN>"
---
Work off the review findings of task $1. Follow AGENTS.md and the guardrails.

1. `git status --porcelain` must be empty. Otherwise abort and list the uncommitted changes.
2. Get the branch and bring it up to date with develop:
   ```sh
   git fetch --prune origin
   git switch task/$1 2>/dev/null || git switch -c task/$1 origin/task/$1
   git reset --hard origin/task/$1
   git merge --no-edit origin/develop
   ```
   `reset --hard` is intended: the state on origin contains the review. Resolve merge conflicts first.
3. Read `tasks/$1-*.md` completely, especially "## Review". Open findings are the `- [ ]` items of the latest round.
4. Fix every open finding as described there. If you disagree, change nothing at that point and explain why at the
   finding.
5. Check off every fixed finding (`- [x]`) and add half a sentence on what you changed.
6. Run all commands under "## Check commands" until everything is green (at most three attempts per error, else status
   `blocked`).
7. Append a paragraph "Rework N" under "## Report": changed files, result of the check commands. Status `in review`.
8. Commit and push:
   ```sh
   git add -A && git commit -m "$1: rework" && git push -u origin task/$1
   ```

At the end answer with one line only: status and the most important point.
