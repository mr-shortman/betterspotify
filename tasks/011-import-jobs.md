# 011 Create import jobs for single videos

Status: open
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

- [ ] New video → 201, job `status: "queued"`, `total: 1`, one item `queued`; a track with status `pending`, title
      `Fake Song`, artist `Fake Artist`, `added_by` = the user; the track is found by `catalog.search_track_ids("fake song")`
- [ ] With overrides `title: "Real Title", artist: "Real Artist"` the new track has these values
- [ ] Same video again (track `pending` or `ready`) → second job with item `reused`, job `status: "done"`, `done: 1`,
      `finished_at` set; still one track row
- [ ] Track `failed` → importing again resets it to `pending` (error fields cleared), item `queued`
- [ ] `mode: "video"` on a playlist-only URL → 400 `unsupported_url`
- [ ] `refresh_job` unit cases: items (queued) → queued; (downloading, queued) → running; (done, failed) → done;
      (failed, skipped) → failed; (skipped) → failed; (reused) → done
- [ ] `GET /api/import/jobs` returns only own jobs; `scope=all` as user → 403, as admin → all users' jobs
- [ ] `GET /api/import/jobs/{id}` of another user's job → 404 `job_not_found` for users, 200 for admins
- [ ] With `app.state.events` replaced by a recorder (class with `publish(event)` appending to a list; endpoints read
      `request.app.state.events` per request) the import publishes a `job` event and a `track` event with status `pending`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not start downloads or threads here.
- Do not fetch metadata again when the preview cache has it.

## Report

(written by the implementer)

## Review

(written by the reviewer)
