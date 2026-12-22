# Tasks: Qwen implements, DeepSeek reviews

This workflow is for **small local models**. Frontier models (Claude, GPT, DeepSeek Pro, …) work directly from a wish, with
[AGENTS.md](../AGENTS.md) only, and need neither task files nor these scripts.

## Which model reads what

| File | Read by | Content |
|---|---|---|
| `AGENTS.md` (`CLAUDE.md` points to it) | every model in every harness | Only what cannot be seen in the code. Keep it short |
| `docs/architecture.md`, `docs/design.md` | every model, when the work touches them | Decisions and reasons |
| `.pi/guardrails/small-models.md` | small models in pi, automatically | Strict rules, map of the code, patterns |
| `.pi/prompts/*.md` | whoever runs the command | Steps of this workflow |

The extension `.pi/extensions/guardrails.ts` decides by the model's name and adds the guardrails to the system prompt; the footer of pi
then shows "guardrails on". Unknown models count as small. A new frontier model gets a line in its list; `GUARDRAILS=on pi` or
`GUARDRAILS=off pi` overrides it. A small model makes the same mistake twice: add a rule to the guardrails, not to `AGENTS.md`.

## Tasks

Every task is a file `NNN-short-name.md` following [_template.md](_template.md). It is small enough for one session
(guideline: under ~250 changed lines, generated migrations and tests not counted) and contains everything the
implementer needs. Nobody has to write prompts.

| Role | Model | Harness | Commands |
|---|---|---|---|
| Implementer | Qwen4-35B-A3B, local (`llama-cpp/qwen4-35b-a3b`) | pi | `/implement [NNN]`, `/rework NNN` |
| Orchestrator / reviewer | DeepSeek V4 Pro (`deepseek/deepseek-v4-pro`) | pi | `/task <wish>`, `/review NNN` |

Start the orchestrator with `pi --model deepseek/deepseek-v4-pro --thinking high` (needs `DEEPSEEK_API_KEY` or
`pi auth login`), the implementer with plain `pi` (default model is the local Qwen).

## Branches

```
develop ──┬──────────────── merge task/001 ──┬── merge task/002 ── …   (human: develop → main when it fits)
          └─ task/001 ──────┘                 └─ task/002 ─┘
```

- Tasks are created on `develop`; each implementation branches off `origin/develop` as `task/NNN`.
- Reviewed tasks are merged into `develop` by `tasks/merge.sh` (`--no-ff`), then the branch is deleted.
- Only the human changes `main`, by merging `develop`.
- Everything goes through origin: every step starts with `git fetch` and ends with a push, so implementer and reviewer can
  run on different machines.

## Flow

| Step | Who | Command | Result |
|---|---|---|---|
| 1 Write task | DeepSeek | `/task <one sentence>` | `tasks/NNN-*.md` on `develop`, status `open` |
| 2 Implement | Qwen | `/implement` (next ready) or `/implement NNN`; headless `tasks/implement.sh [NNN]` | branch `task/NNN`, report in the task, status `in review` |
| 3 Review | DeepSeek | `tasks/review.sh NNN` or `/review NNN` | findings in the task, status `rework` or `done` |
| 4 Rework | Qwen | `/rework NNN`; headless `tasks/rework.sh NNN` | findings checked off, status `in review` again, back to 3 |
| 5 Merge | DeepSeek, automatically on `done` | `tasks/merge.sh NNN` | merge into `develop`, task file removed, branch deleted |

`tasks/run.sh [count]` chains 2–5 for the next ready tasks: implement, review, up to 3 rework rounds, stop on `blocked`
or when nothing is ready.

## Scripts

| Script | Purpose |
|---|---|
| `status.sh` | All tasks with status on develop and on their branch; `ready` = open, no branch, dependencies merged. `--next` prints only the next ready number, `--new` the first unused one |
| `implement.sh [NNN]` | Qwen implements headless (`pi -p`) in the main checkout |
| `review.sh NNN` | DeepSeek reviews headless in the review worktree, merges on `done` |
| `rework.sh NNN` | Qwen works off the findings headless |
| `run.sh [count]` | Loop over implement → review → rework → merge |
| `merge.sh NNN` | Merge into develop, only with status `done`, no conflict, and `scripts/check.sh` green on the result. Removes the task file |
| `worktree.sh <branch>` | Puts the worktree `../betterspotify-review` on `origin/<branch>`. The reviewer works only there; the main checkout stays untouched |

Override models with `IMPLEMENT_MODEL` / `REVIEW_MODEL` (pi model patterns).

## Status

`open` → `in progress` → `in review` → (`rework` → `in review` …) → `done` → merged into develop, where the file is removed.
`blocked` when a dependency is missing or Qwen fails three times on the same error: the reason is in the report, and
DeepSeek or the human decides (split the task, clarify, or fix by hand). A task listed under "Depends on" counts as
fulfilled when it is merged into develop. Old tasks with their reports: `git log --diff-filter=D --name-only -- tasks/`.

## Writing good tasks (for the orchestrator)

The implementer is a local model: good at code, weak at deciding unclear things. The more precise the files, function
signatures and acceptance criteria, the less rework. Acceptance criteria are concrete inputs and outputs that become test
cases directly. Tasks that change the same files depend on each other, otherwise merges conflict. Everything that is
open is decided in the task, never by the implementer.
