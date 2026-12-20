# 012 Download worker and processing pipeline

Status: open
Depends on: 007, 011
Milestone: M1

## Goal

A background worker picks queued job items, downloads the audio, converts it to fast-start m4a, measures loudness, makes
covers and marks the track `ready`, with at most `MAX_PARALLEL_DOWNLOADS` items at the same time and live events.

## Background

- SPEC §3.3, §3.4; appendix A (item/track statuses, job rules); appendix B "Events".
- Blocking work (yt-dlp, ffmpeg, DB writes of the pipeline) runs in threads via `asyncio.to_thread`; each thread uses its
  own DB session from the sessionmaker.
- Claiming: in one transaction pick the first item with `status == "queued"` and (`next_attempt_at` is NULL or ≤ now),
  ordered by id; set item `downloading`, `attempts += 1`, `progress = 0`; set its track `downloading`; commit. SQLite
  serializes writers, so two claims cannot get the same item when the update checks `status == "queued"` (use
  `UPDATE … WHERE id = :id AND status = 'queued'` and check the row count).
- Pipeline per item (`process_item`): work dir `paths.tmp_dir(settings) / str(item_id)`; `downloader.download(...)`;
  progress callback writes `item.progress` and publishes `job_item` **at most once per second per item** (plus always at
  1.0); then item and track `processing` (publish); `media.to_m4a` to `paths.audio_rel_path`; `probe_audio`;
  `measure_loudness` + `gain_for`; covers from the thumbnail with `make_covers` (a cover failure only logs and leaves
  `has_cover = false`); track `ready` with `file_path`, `file_size`, `codec`, `bitrate`, `duration_s`, `loudness_lufs`,
  `gain_db`, `has_cover`, error fields cleared; item `done`, progress 1; `set_server_state(db,
  "last_download_success_at", iso now)`; `refresh_job`; commit; publish `track`, `job_item`, `job`. Always delete the work
  dir at the end.
- Errors in this task (retries come in task 013): `DownloadError` → its code; `MediaError` → `processing_failed`; any other
  exception → `unknown_error` (log with traceback). Item and track `failed` with `error_code` and `error`, `refresh_job`,
  publish.
- Events: `job` and `job_item` with `user_id = job.user_id`, `track` with `user_id = None`; data = the Pydantic models
  dumped with `model_dump(mode="json")`.
- `run()` loop: keep up to `settings.max_parallel_downloads` items running; when nothing is claimable, wait for
  `wake()` or `poll_interval` seconds. `wake()` is thread-safe (`loop.call_soon_threadsafe(event.set)`).

## Files

- `backend/src/betterspotify/worker.py` (new):
  ```python
  class Worker:
      def __init__(self, sessionmaker: sessionmaker[Session], settings: Settings,
                   get_downloader: Callable[[], Downloader], events: EventPublisher, *,
                   retry_delays: tuple[float, ...] = (10, 60), poll_interval: float = 1.0) -> None: ...
      # public attributes: retry_delays (tests change it); the downloader is fetched with get_downloader() per item
      async def run(self) -> None: ...
      async def run_until_idle(self) -> None: ...      # tests: process until nothing is claimable and nothing runs,
                                                       # respecting max_parallel_downloads
      def wake(self) -> None: ...
      def claim_next(self) -> int | None: ...
      def process_item(self, item_id: int) -> None: ...
  ```
  (`retry_delays` is used by task 013.)
- `backend/src/betterspotify/main.py`: in `create_app`
  `app.state.worker = Worker(app.state.sessionmaker, settings, lambda: app.state.downloader, app.state.events)`, so tests
  only replace `app.state.downloader`; in `lifespan`, if `settings.run_background_tasks`, start
  `asyncio.create_task(worker.run())` and cancel it on shutdown
- `backend/src/betterspotify/api/imports.py`: call `request.app.state.worker.wake()` after creating a job
- `backend/tests/test_worker.py` (new): build the app with the fixtures, set `app.state.downloader = FakeDownloader()`, create jobs through `POST /api/import`, then
  `asyncio.run(app.state.worker.run_until_idle())`

## Acceptance criteria

- [ ] After processing: track `ready`, file at `data/audio/<2 chars>/<id>.m4a` exists, `codec == "aac"`,
      `duration_s == 3`, `file_size > 0`, `loudness_lufs` and `gain_db` set, `has_cover` true and both cover files exist
      with 600×600 and 120×120; item `done` with `progress == 1`; job `done`, `finished_at` set;
      `server_state.last_download_success_at` set
- [ ] FLAC source (`fake.audio_codec[id] = "flac"`) → stored file has codec `aac`
- [ ] Fake raising `DownloadError("video_private", ...)` → item and track `failed`, `error_code == "video_private"`, job
      `failed`
- [ ] Thumbnail missing (fake variant without image) → track `ready`, `has_cover` false
- [ ] `max_parallel_downloads=2`, `FakeDownloader(delay_s=0.3)`, 4 jobs → `fake.max_concurrent == 2`, all 4 ready
- [ ] `data/tmp/` is empty after processing
- [ ] Events (test with a `Worker` built in the test whose `events` is a small recorder class with `publish(event)` that
      appends to a list — no event loop needed): in order for one item: `job_item` with status `downloading`, … `processing`, a `track` event
      with status `ready`, and a final `job` event with status `done`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No retries/backoff yet (task 013), no restart recovery (task 013).
- No `multiprocessing`, no subprocess for yt-dlp.
- Do not hold one DB session across threads.

## Report

(written by the implementer)

## Review

(written by the reviewer)
