---
description: Review a task implemented by Qwen (branch task/NNN) against its acceptance criteria, write findings into the task file, merge into develop on "done"
argument-hint: "<NNN>"
---
Review task NNN = `$1`. Goal: few tokens, clear findings that a smaller local model can implement without asking back.
You do not change code. You only write into the task file. Scripts do the git work.

## 1. Worktree

If the current directory is already on `origin/task/NNN` (that is how `tasks/review.sh` starts): continue with 2.
Otherwise:

```sh
tasks/worktree.sh task/NNN    # prints the path W
```

All further commands run in W (`cd W && …`). Do not switch or commit anything in the main checkout. If the branch is
missing on origin: abort and say that Qwen has not pushed yet.

## 2. Read, sparingly

1. The whole task file `tasks/NNN-*.md` (goal, acceptance criteria, report, earlier reviews).
2. `git diff origin/develop...HEAD --stat`, then `git diff origin/develop...HEAD -- . ':!tasks/'`.
3. `.pi/guardrails/small-models.md`: the rules the implementer had to follow. The sections of docs/ the task names. Other code only where the diff cannot be judged without it. Do not explore the
   whole repo.

## 3. Verify yourself

Run the commands under "## Check commands" yourself, at least `scripts/check.sh`. Do not trust the report, only the
output. Never run `uv run pytest -m network`.

## 4. Judge

For each acceptance criterion: met, and proven by a test or output? Then check the diff for:

- Bugs: wrong logic, edge cases (empty, None, unicode, duplicates, concurrency, missing permission checks)
- Things that must change together (table in AGENTS.md): API models and `types.ts`, error codes and `errors.ts`, shared cases
- Tests that check nothing (only `is not None`, expectations copied from the code, test does not match the criterion),
  tests that hit the network
- Weakened or deleted existing tests
- Changes outside the named files, new dependencies, violations of AGENTS.md or the guardrails
- UI texts not in both languages, hard-coded strings

No matters of taste. A finding must change something that is wrong or misses a criterion.

## 5. Write findings

Under "## Review" replace the placeholder or append a new round:

```markdown
### Round N (DeepSeek, YYYY-MM-DD)
Checks: scripts/check.sh green, backend 52 passed, frontend 14 passed
- [ ] `backend/src/betterspotify/youtube_url.py:41` `parse_youtube_url`: <what is wrong>. Expected: <exact behavior or test case>. <How to fix, if not obvious>.
```

Every finding names file, line or function, the expected behavior and if possible a concrete test case. Check checked-off
findings of earlier rounds: really fixed? Otherwise add them as a new finding.

Set the status: `done` if no findings remain, otherwise `rework`. On `done`, check off the acceptance criteria.

## 6. Hand over

```sh
git add tasks/ && git commit -m "NNN: review round N" && git push origin HEAD:task/NNN
```

On `done`, merge into develop afterwards:

```sh
tasks/merge.sh NNN
```

The script merges only with status `done`, without conflict and with `scripts/check.sh` green on the result, pushes
develop and deletes the branch. If it fails (exit code 2: conflict, 3: red after the merge), record that as a finding in a
new round, set the status to `rework` and push as above. Do not merge or repair anything yourself.

Answer the user briefly: status, number of findings, on `done` the merge commit on develop.
