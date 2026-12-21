# 072 API tokens: schema and endpoints

Status: open
Depends on: 052
Milestone: M5

## Goal

A user can create, list and delete personal API tokens. A dependency `token_user` authenticates a request by such a token. Nothing
uses it yet (task 073).

## Background

- SPEC §3.8, §8 "API tokens", appendix A `api_tokens`, appendix B "API tokens and shortcut", appendix C `token_not_found`.
- Model `ApiToken` in `models.py` as in appendix A; index name `ix_api_tokens_user_id`; `name` `String(50)`.
- Migration by hand in the style of `0002`: `migrations/versions/0003_api_tokens.py`, `revision = "0003"`, `down_revision = "0002"`, only
  `op.create_table` and `op.create_index`.
- `security.py`:
  - `create_api_token(db, settings, user, name) -> tuple[ApiToken, str]`: token `"bs_" + secrets.token_urlsafe(32)`, stored as
    `session_id_for(token, settings.session_secret)`
  - `token_user(request, db) -> User`: header `Authorization: Bearer <token>` (scheme case-insensitive); missing, malformed or
    unknown → 401 `not_authenticated`. Sets `last_used_at` when it is null or older than 1 hour. Never looks at
    cookies.
- `api/tokens.py` (new router, prefix `/api/me/tokens`), all with `current_user`: GET, POST (`name` stripped, 1–50 characters, else 422),
  DELETE as in appendix B. Output models `ApiTokenOut` and `ApiTokenCreatedOut` (adds `token`) in this file, timestamps as
  `UtcDateTime`.
- `current_user` must stay cookie-only: a token gives no access to other endpoints.

## Files

- `backend/src/betterspotify/models.py`, `backend/src/betterspotify/security.py`
- New: `backend/src/betterspotify/migrations/versions/0003_api_tokens.py`, `backend/src/betterspotify/api/tokens.py`,
  `backend/tests/test_api_tokens.py`
- `backend/tests/test_models.py`: `api_tokens` in `EXPECTED_TABLES`; where a test expects `alembic_version` `0002` as the newest
  version, it is now `0003`

## Acceptance criteria

- [ ] POST `{name: " iPhone "}` → 201 with name `iPhone`, `last_used_at: null` and a `token` starting with `bs_`; GET lists it without
      `token`; the database contains only the HMAC
- [ ] Empty name and 51 characters → 422
- [ ] GET returns only own tokens, newest first; DELETE of another user's token → 404 `token_not_found` and it stays
- [ ] `token_user` (tested with a small test route or by calling it): valid token → its user and `last_used_at` set; a second call
      within the hour does not write again; wrong token, `Basic …`, no header → 401; a deleted token → 401
- [ ] `GET /api/tracks` with a valid token but no cookie → 401
- [ ] Deleting the user deletes the tokens; changing the password keeps them
- [ ] `test_models_match_migration` passes; upgrading a `0002` database keeps its data
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not edit the migrations `0001` and `0002`; no `batch_alter_table`.
- No expiry, scopes or token limits.
- Never log a token.

## Report

(written by the implementer)

## Review

(written by the reviewer)
