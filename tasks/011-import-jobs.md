# 011 Create import jobs for single videos

Status: done
Depends on: 010
Milestone: M1

## Goal

`POST /api/import` with `mode: "video"` creates an import job with one item, reuses existing tracks (duplicate check by
YouTube ID) or creates a `pending` track, and the jobs can be listed and read. Nothing is downloaded yet (task 012).

## Background

- SPEC §3.2 (duplicate rules), appendix A (`import_jobs`, `import_job_items`, job status rules) and appendix B "Import".
- New track fields: `title`/`artist` from the request overrides if given (stripped, non-empty), else from
  `extract_metadata(info.raw)`; artist via `catalog.get_or_create_artist`; album via `get_or_create_album` if the metadata
  has one; `year`, `duration_s = info.duration_s`, `source_title = info.title`, `source_channel = info.channel`,
  `status = "pending"`, `added_by = user.id`, `added_at = utcnow()`. Then `catalog.reindex_tracks([track.id])`.
- Duplicate rules: existing track with status other than `failed` → item `reused` with `track_id`, no download.
  Existing `failed` track → set it to `pending`, clear `error_code`/`error`, item `queued`. Overrides are ignored for
  existing tracks.
- Job: `url = ref.canonical_url()`, `type = "video"`, `title` = the track title, `user_id`.
- `mode: "playlist"` and `playlist_id` are implemented in task 029. Until then both answer
  `AppError(400, "bad_request", "Playlist import is not available yet")` /
  `AppError(400, "bad_request", "Target playlists are not available yet")`.
- After commit, the endpoint publishes a `job` event (user_id = owner) and, for a newly created or reset track, a `track`
  event `{id, youtube_id, status}` (user_id None).

## Files

- `backend/src/betterspotify/importer.py`:
  ```python
  class JobItemOut(ApiModel): ...        # appendix B JobItem
  class JobOut(ApiModel): ...            # appendix B Job, user: UserRefOut, timestamps UtcDateTime
  class JobDetailOut(JobOut): items: list[JobItemOut]
  def job_out(job: ImportJob) -> JobOut: ...
  def job_detail_out(job: ImportJob) -> JobDetailOut: ...

  class ImportRequest(BaseModel):
      url: str
      mode: Literal["video", "playlist"]
      playlist_id: int | None = None
      title: str | None = None
      artist: str | None = None

  def refresh_job(job: ImportJob) -> None: ...
      # recompute total/done/failed/skipped and status per appendix A; set finished_at when status becomes done/failed,
      # clear it when the job becomes active again
  def create_import(db: Session, downloader: Downloader, cache: PreviewCache, user: User,
                    req: ImportRequest) -> tuple[ImportJob, list[Track]]: ...
      # returns the job and the tracks that were created or reset (for track events); commits
  ```
- `backend/src/betterspotify/api/imports.py`: `POST /api/import` (201, `JobDetailOut`),
  `GET /api/import/jobs?scope=mine|all` (newest first, max 100, `JobOut`; `all` for non-admins → 403 `forbidden`),
  `GET /api/import/jobs/{id}` (owner or admin, else 404 `job_not_found`)
- `backend/tests/test_import_jobs.py` (new)

## Acceptance criteria

- [x] New video → 201, job `status: "queued"`, `total: 1`, one item `queued`; a track with status `pending`, title
      `Fake Song`, artist `Fake Artist`, `added_by` = the user; the track is found by `catalog.search_track_ids("fake song")`
- [x] With overrides `title: "Real Title", artist: "Real Artist"` the new track has these values
- [x] Same video again (track `pending` or `ready`) → second job with item `reused`, job `status: "done"`, `done: 1`,
      `finished_at` set; still one track row
- [x] Track `failed` → importing again resets it to `pending` (error fields cleared), item `queued`
- [x] `mode: "video"` on a playlist-only URL → 400 `unsupported_url`
- [x] `refresh_job` unit cases: items (queued) → queued; (downloading, queued) → running; (done, failed) → done;
      (failed, skipped) → failed; (skipped) → failed; (reused) → done
- [x] `GET /api/import/jobs` returns only own jobs; `scope=all` as user → 403, as admin → all users' jobs
- [x] `GET /api/import/jobs/{id}` of another user's job → 404 `job_not_found` for users, 200 for admins
- [x] With `app.state.events` replaced by a recorder (class with `publish(event)` appending to a list; endpoints read
      `request.app.state.events` per request) the import publishes a `job` event and a `track` event with status `pending`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not start downloads or threads here.
- Do not fetch metadata again when the preview cache has it.

## Report

**Changed files**

- `backend/src/betterspotify/importer.py`: added the appendix B job models (`JobItemOut`, `JobOut`, `JobDetailOut`)
  with `job_out`/`job_detail_out`, `ImportRequest`, `refresh_job` (counters + status per appendix A, `finished_at`
  handling) and `create_import` (duplicate check by YouTube id: reuse, reset a failed track or create a pending
  track with overrides/heuristic metadata, `reindex_tracks`, one queued item, commit).
- `backend/src/betterspotify/api/imports.py`: added `POST /api/import` (201 `JobDetailOut`, publishes the `job` and
  `track` events after commit, reading `request.app.state.events` per request), `GET /api/import/jobs?scope=mine|all`
  (newest first, max 100, `all` admin-only) and `GET /api/import/jobs/{id}` (owner or admin, else 404 `job_not_found`).
- `backend/tests/test_import_jobs.py` (new): 16 test functions (22 cases with parametrization) covering every
  acceptance criterion plus the playlist-mode/target-playlist guards and the override rules; local `add_track` and
  `EventRecorder` helpers, `FakeDownloader`/`fake_video`, no network.
- `tasks/011-import-jobs.md`: status and report.

**Check commands**

- `scripts/check.sh`: green — backend ruff format/check/mypy clean, 203 pytest passed (1 network deselected);
  frontend typecheck, 5 tests passed, build OK.

**Acceptance criteria** — all met:

- New video → 201, queued job, pending track `Fake Song`/`Fake Artist`, `added_by` the user, found via
  `search_track_ids("fake song", 10)` → `test_new_video_creates_queued_job_and_pending_track`.
- Overrides `Real Title`/`Real Artist` land on the new track (and the job/item title) → `test_overrides_apply_to_new_track`;
  blank overrides fall back to the metadata → `test_blank_overrides_are_ignored`.
- Same video again → second job `done`, `done: 1`, `finished_at` set, item `reused`, one track row →
  `test_same_video_twice_reuses_track`; pre-existing `pending`/`ready` tracks reused without reset →
  `test_existing_track_is_reused_without_reset`; overrides ignored for existing tracks → `test_overrides_ignored_for_existing_track`.
- Failed track reset to `pending` with error fields cleared, item `queued` → `test_failed_track_is_reset_to_pending`.
- `mode: "video"` on a playlist-only URL → 400 `unsupported_url`, no downloader call → `test_video_mode_on_playlist_url_returns_400`.
- `refresh_job` unit cases (all six, plus `finished_at` set for done/failed, None for active) → `test_refresh_job_status`.
- Jobs list own-only; `scope=all` 403 for users, all users' jobs newest-first for admins → `test_list_jobs_scopes`.
- Job detail: 200 for owner and admin, 404 `job_not_found` for another user → `test_get_job_detail_permissions`.
- Events: `job` event (user_id = owner) + `track` event `{id, youtube_id, status: "pending"}` (user_id None) via an
  `EventRecorder` on `app.state.events` → `test_import_publishes_job_and_track_events`; a reused import publishes only
  the `job` event → `test_reused_import_publishes_only_job_event`.
- `scripts/check.sh` green → see above.
- Also covered: `mode: "playlist"` → 400 "Playlist import is not available yet" and `playlist_id` → 400 "Target
  playlists are not available yet" (Background), and 401 without login (`test_import_requires_login`).

**Deviations and open questions**

- `refresh_job` treats `reused`/`skipped` items as never "started": a job whose items are all queued plus
  reused/skipped stays `queued` (nothing has started). All six specified unit cases hold under this reading; the
  spec's "started or finished" wording is ambiguous for `reused`/`skipped`.
- `finished_at` is only re-stamped when the status actually changes to `done`/`failed` (repeated refresh of a failed
  job keeps the original timestamp) and cleared whenever the job becomes active again.
- Item `title` follows the track title (overrides applied for new tracks, existing title for reused/reset) — the task
  fixed the job title only; consistent with it.
- `get_or_create_album` receives `metadata.year` so a newly created album gets the release year (task did not fix
  the year argument); an existing album's year is only filled, never overwritten (catalog rule).
- `scope` defaults to `mine` (task did not fix a default); newest first = `id DESC`.
- The `job` event data is `job_out(job).model_dump(mode="json")` (the `Job` shape per appendix B "Events", ISO
  timestamps); the `track` event data is exactly `{id, youtube_id, status}`.
- `POST /api/import` is registered with path `""` under the router prefix, so it matches exactly without a
  trailing-slash redirect.
- The preview cache is reused via `get_video_info`, so an import right after the preview does not fetch metadata again
  ("Do not" rule).

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 203 passed (1 deselected), frontend 5 passed, build OK
No findings. All acceptance criteria are met and proven by tests. The reported `refresh_job` reading (reused/skipped
items do not count as started) is accepted; the six specified cases pass.
