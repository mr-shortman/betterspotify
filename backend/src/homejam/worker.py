"""Download worker and processing pipeline.

A background loop claims queued job items, downloads the audio, converts it to fast-start m4a, measures
loudness, makes covers and marks the track `ready`. Blocking work (yt-dlp, ffmpeg, pipeline DB writes) runs
in threads via `asyncio.to_thread`; each thread uses its own session from the sessionmaker. Transient
download errors re-queue the item with a backoff (`next_attempt_at`), and `recover()` resets items
interrupted by a restart."""

import asyncio
import contextlib
import logging
import shutil
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, cast

from sqlalchemy import or_, select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session, sessionmaker

from homejam import media, originals, paths
from homejam.catalog import (
    delete_fingerprints,
    delete_orphans,
    get_or_create_album,
    get_or_create_artist,
    own_files,
    reindex_tracks,
)
from homejam.config import Settings
from homejam.cover_color import set_cover_color
from homejam.cuts import Cut, set_cut
from homejam.downloader import (
    BLOCK_CODES,
    TRANSIENT_CODES,
    Downloader,
    DownloadError,
    DownloadResult,
    ProgressCallback,
)
from homejam.events import Event, EventPublisher, track_event
from homejam.importer import JobItemOut, job_event, move_spotify_matches, refresh_job
from homejam.metadata import extract_metadata
from homejam.models import (
    KEPT_RADIO_URL,
    RADIO_JOB_URL,
    ImportJob,
    ImportJobItem,
    Track,
    set_server_state,
    utcnow,
)
from homejam.uploads import UPLOAD_JOB_URL, delete_unneeded, recording_tags, restores_original
from homejam.ytdlp_admin import RestartController

logger = logging.getLogger(__name__)

# Appendix B "Events": progress updates of an item are sent at most once per second per item.
PROGRESS_PUBLISH_INTERVAL_S = 1.0
# Own music files that are not AAC.
UPLOAD_BITRATE_KBPS = 256
# Transient errors are retried up to 3 attempts in total.
MAX_ATTEMPTS = 3
# An item that YouTube blocks again and again fails in the end, about three hours after the first time.
MAX_BLOCKED_ATTEMPTS = 5


class _CancelledError(Exception):
    """The user cancelled the item, or even deleted it, while it was loading."""


def _is_replacement(item: ImportJobItem, track: Track) -> bool:
    """An own file that takes over a track. The track keeps its old audio until that worked."""
    return track.file_path is not None and (
        item.youtube_id != track.youtube_id or restores_original(track, item.youtube_id)
    )


class Brake:
    """Stops the downloads from YouTube while it blocks the server: requests would only make the block longer.
    Every block in a row lasts longer, until a download works again. Thread-safe."""

    def __init__(self, delays: tuple[float, ...]) -> None:
        self.delays = delays
        self._lock = threading.Lock()
        self._blocks = 0
        self._until: datetime | None = None
        self._code = ""

    def code(self) -> str | None:
        """The error code of the block that lasts now."""
        with self._lock:
            return self._code if self._active() else None

    @property
    def testing(self) -> bool:
        """The last block is over, but nothing was loaded since."""
        with self._lock:
            return self._blocks > 0

    def pull(self, code: str) -> datetime:
        """YouTube blocks. Returns until when to wait; downloads that ran side by side count once."""
        with self._lock:
            if self._until is None or not self._active():
                delay = self.delays[min(self._blocks, len(self.delays) - 1)]
                self._blocks += 1
                self._code = code
                self._until = utcnow() + timedelta(seconds=delay)
                logger.warning("YouTube blocks the server (%s), downloads wait %.0f s", code, delay)
            return self._until

    def loaded(self) -> None:
        """A download worked. One that began before the block says nothing."""
        with self._lock:
            if not self._active():
                self._blocks = 0

    def release(self) -> None:
        with self._lock:
            self._blocks = 0
            self._until = None

    def _active(self) -> bool:
        return self._until is not None and utcnow() < self._until


class Worker:
    """Claims queued items and processes them with at most `max_parallel_downloads` downloads and
    `max_parallel_uploads` own files in flight.

    `get_downloader` is called per item so tests can swap `app.state.downloader` after startup.
    `retry_delays` is public so tests can shorten the backoff between transient-error retries."""

    def __init__(
        self,
        sessionmaker: sessionmaker[Session],
        settings: Settings,
        get_downloader: Callable[[], Downloader],
        events: EventPublisher,
        *,
        restart: RestartController | None = None,
        retry_delays: tuple[float, ...] = (10, 60),
        block_delays: tuple[float, ...] = (15 * 60, 30 * 60, 60 * 60),
        poll_interval: float = 1.0,
    ) -> None:
        self._sessionmaker = sessionmaker
        self._settings = settings
        self._get_downloader = get_downloader
        self._events = events
        self._restart = restart
        self._poll_interval = poll_interval
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wakeup = asyncio.Event()
        self.retry_delays = retry_delays
        self.brake = Brake(block_delays)
        self.error_pause = 5.0
        # Claimed items that a thread works on.
        self._running: set[int] = set()

    async def run(self) -> None:
        """Process items until cancelled: fill the free slots, then wait for a finished item, `wake()` or
        `poll_interval` seconds. An error, such as a database that is busy for too long, only costs a pause:
        without this loop no import would go on until the next restart."""
        self._loop = asyncio.get_running_loop()
        tasks: dict[asyncio.Task[None], bool] = {}
        stranded = False
        try:
            while True:
                self._wakeup.clear()
                try:
                    if stranded:
                        await asyncio.to_thread(self.release_stranded)
                        stranded = False
                    await self._start_items(tasks)
                except Exception:
                    logger.exception("The worker could not start items")
                    stranded = True
                    await asyncio.sleep(self.error_pause)
                self._maybe_exit(len(tasks))
                wakeup = asyncio.create_task(self._wakeup.wait())
                try:
                    await asyncio.wait(
                        [*tasks, wakeup], timeout=self._poll_interval, return_when=asyncio.FIRST_COMPLETED
                    )
                finally:
                    wakeup.cancel()
                for task in [task for task in tasks if task.done()]:
                    del tasks[task]
                    exception = task.exception()
                    if exception is not None:
                        logger.error("Worker item task failed", exc_info=exception)
                        stranded = True
                self._maybe_exit(len(tasks))
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def run_until_idle(self) -> None:
        """Process until nothing is claimable and nothing runs, with the same limits as `run` (tests)."""
        self._loop = asyncio.get_running_loop()
        tasks: dict[asyncio.Task[None], bool] = {}
        while True:
            await self._start_items(tasks)
            self._maybe_exit(len(tasks))
            if not tasks:
                return
            finished, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in finished:
                del tasks[task]
                task.result()

    def wake(self) -> None:
        """Thread-safe and never raises: hand the wakeup to the loop; a no-op before `run` bound one or
        once the bound loop is closed."""
        loop = self._loop
        if loop is not None:
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(self._wakeup.set)

    def release_brake(self) -> None:
        """Try YouTube again at once, because something changed, such as the cookies."""
        self.brake.release()
        with self._sessionmaker() as db:
            db.execute(
                update(ImportJobItem)
                .where(ImportJobItem.status == "queued", ImportJobItem.error_code.in_(BLOCK_CODES))
                .values(next_attempt_at=None)
            )
            db.commit()
        self.wake()

    def recover(self) -> int:
        """Restart recovery: items left `downloading`/`processing` go back to
        `queued` with attempts unchanged, no scheduled attempt and progress 0, their tracks to `pending`,
        and the affected jobs refreshed. Returns the number of items reset; called at startup before the
        worker runs."""
        with self._sessionmaker() as db:
            items = db.scalars(
                select(ImportJobItem).where(ImportJobItem.status.in_(("downloading", "processing")))
            ).all()
            for item in items:
                item.status = "queued"
                item.next_attempt_at = None
                item.progress = 0.0
                if item.track_id is not None:
                    track = db.get(Track, item.track_id)
                    if track is not None:
                        track.status = "ready" if _is_replacement(item, track) else "pending"
                job = db.get(ImportJob, item.job_id)
                if job is not None:
                    refresh_job(job)
            db.commit()
        if items:
            logger.info("Recovered %s interrupted job items after restart", len(items))
        return len(items)

    def release_stranded(self) -> None:
        """Items that were claimed, but that nobody works on after an error: they are tried again later like
        after a transient error, or fail for good after the last attempt."""
        with self._sessionmaker() as db:
            items = db.scalars(
                select(ImportJobItem).where(
                    ImportJobItem.status.in_(("downloading", "processing")),
                    ImportJobItem.id.not_in(self._running),
                )
            ).all()
            for item in items:
                job = db.get(ImportJob, item.job_id)
                track = db.get(Track, item.track_id) if item.track_id is not None else None
                if job is not None:
                    self._fail(db, item, track, job, "unknown_error", "Unexpected worker error")

    def claim_next(self, own_files: bool | None = None) -> int | None:
        """Claim the next queued item in one transaction: item `downloading`, attempts + 1,
        progress 0, its track `downloading`, job `running`. Items of single-track jobs come before those of
        kept radios, and these before albums, artists and playlists, so a large import never blocks a single
        song or a radio that plays. `own_files` limits the claim to own files or to downloads. The guarded
        UPDATE keeps two claims from getting the same item; returns the item id, or None when nothing is
        claimable. While YouTube blocks the server only what does not need it is claimed, and songs of radios:
        they fail at once, so that the radio says what is wrong and tries again by itself."""
        with self._sessionmaker() as db:
            now = utcnow()
            statement = (
                select(ImportJobItem.id)
                .join(ImportJob, ImportJob.id == ImportJobItem.job_id)
                .where(
                    ImportJobItem.status == "queued",
                    or_(ImportJobItem.next_attempt_at.is_(None), ImportJobItem.next_attempt_at <= now),
                )
                .order_by(
                    ImportJob.type != "video",
                    ~ImportJob.url.startswith(KEPT_RADIO_URL, autoescape=True),
                    ImportJobItem.id,
                )
                .limit(1)
            )
            if own_files is not None:
                is_own_file = ImportJob.url == UPLOAD_JOB_URL
                statement = statement.where(is_own_file if own_files else ~is_own_file)
            if self.brake.code() is not None:
                statement = statement.where(
                    or_(
                        ImportJob.url.in_((UPLOAD_JOB_URL, RADIO_JOB_URL)),
                        ImportJobItem.track_id.in_(select(Track.id).where(Track.soundcloud_url.is_not(None))),
                    )
                )
            item_id = db.scalar(statement)
            if item_id is None:
                return None
            claimed = db.execute(
                update(ImportJobItem)
                .where(ImportJobItem.id == item_id, ImportJobItem.status == "queued")
                .values(status="downloading", attempts=ImportJobItem.attempts + 1, progress=0.0)
            )
            if not cast(CursorResult[Any], claimed).rowcount:
                return None
            item = db.get(ImportJobItem, item_id)
            job = db.get(ImportJob, item.job_id) if item is not None else None
            if item is None or job is None:
                return None
            if item.track_id is not None:
                track = db.get(Track, item.track_id)
                if track is not None:
                    track.status = "downloading"
            refresh_job(job)
            db.commit()
            self._publish_item(job, item)
            self._publish_job(job)
            return item_id

    def _process(self, item_id: int) -> None:
        try:
            self.process_item(item_id)
        finally:
            self._running.discard(item_id)

    def process_item(self, item_id: int) -> None:
        """Download and process one claimed item: m4a, loudness, covers, track `ready`. Items
        of own files take the uploaded file instead of a download. Always deletes
        the work directory; transient errors re-queue the item with a backoff."""
        work_dir = paths.tmp_dir(self._settings) / str(item_id)
        with self._sessionmaker() as db:
            item = db.get(ImportJobItem, item_id)
            job = db.get(ImportJob, item.job_id) if item is not None else None
            if item is None or job is None:
                return
            track = db.get(Track, item.track_id) if item.track_id is not None else None
            try:
                if not paths.has_space(self._settings):
                    raise DownloadError("storage_full", "Not enough free space for another file")
                work_dir.mkdir(parents=True, exist_ok=True)
                result: DownloadResult | None = None
                if job.url == UPLOAD_JOB_URL:
                    source, thumbnail, uploaded = self._open_upload(item, work_dir)
                    quality = uploaded.audio.source(source)
                    recording_id, isrc = recording_tags(uploaded.tags)
                else:
                    result = self._download(item, track, work_dir)
                    source, thumbnail = result.audio_path, result.thumbnail_path
                    quality = media.probe_audio(source).source(source)
                    recording_id, isrc = None, None
                if not self._advance(db, item, "processing"):
                    raise _CancelledError
                if track is not None:
                    track.status = "processing"
                db.commit()
                self._publish_item(job, item)
                if track is not None:
                    self._publish_track(track)

                audio_rel = paths.audio_rel_path(item.youtube_id)
                final_audio = paths.absolute(self._settings, audio_rel)
                audio_path = final_audio
                restoring = track is not None and restores_original(track, item.youtube_id)
                if (restoring or self._is_in_use(db, item, track, cuts=True)) and audio_path.is_file():
                    pass  # Keep a playable AAC file and its stable URL during a restoration or shared import.
                elif result is None:
                    audio_path = work_dir / "compatibility.m4a"
                    media.to_m4a(source, audio_path, UPLOAD_BITRATE_KBPS)
                elif track is not None and track.source_id is not None:
                    whole = paths.absolute(self._settings, paths.audio_rel_path(track.source_id))
                    if not whole.is_file():
                        media.to_m4a(source, whole)
                    media.cut_audio(whole, audio_path, track.cut_start_ms or 0, track.cut_end_ms)
                else:
                    media.to_m4a(source, audio_path)
                info = media.probe_audio(audio_path)
                loudness = media.measure_loudness(audio_path)
                old_files: list[Path] = []
                source_id = item.youtube_id
                cut = None
                if result is not None and track is not None and track.source_id:
                    source_id = track.source_id
                    cut = Cut(start_ms=track.cut_start_ms or 0, end_ms=track.cut_end_ms)
                prepared = originals.prepare(
                    self._settings, source, source_id, quality, work_dir, item.youtube_id, cut
                )
                if audio_path != final_audio:
                    prepared.files.append((audio_path, final_audio))
                has_cover = self._make_covers(item.youtube_id, thumbnail)
                # Recheck after the conversions. Only install complete files while we own the job.
                if not self._advance(db, item, "processing"):
                    raise _CancelledError
                prepared.install()
                if track is not None and track.youtube_id != item.youtube_id:
                    old_files = own_files(db, self._settings, [track])
                    self._take_over(db, item, track)
                if track is not None:
                    track.status = "ready"
                    track.file_path = audio_rel
                    track.file_size = info.size_bytes
                    track.source_audio = prepared.audio.model_dump()
                    track.recording_id = recording_id or track.recording_id
                    track.isrc = isrc or track.isrc
                    track.codec = info.codec
                    track.bitrate = info.bitrate_kbps
                    track.duration_s = info.duration_s
                    track.loudness_lufs = loudness
                    track.gain_db = media.gain_for(loudness)
                    # One that somebody chose meanwhile, or that the track had before, stays.
                    db.refresh(track, ["cover_id"])
                    if track.cover_id is None and has_cover:
                        track.cover_id = item.youtube_id
                    set_cover_color(self._settings, track)
                    track.error_code = None
                    track.error = None
                    if track.needs_metadata and result is not None:
                        self._apply_full_metadata(db, track, result)
                item.status = "done"
                item.progress = 1.0
                item.error_code = None
                item.error = None
                if result is not None:
                    set_server_state(db, "last_download_success_at", utcnow().isoformat())
                refresh_job(job)
                db.commit()
                kept = own_files(db, self._settings, [track]) if track is not None and old_files else []
                for path in set(old_files) - set(kept):
                    path.unlink(missing_ok=True)
                if result is None:
                    delete_unneeded(db, self._settings, [item.youtube_id])
                if track is not None:
                    self._publish_track(track)
                self._publish_item(job, item)
                self._publish_job(job)
            except _CancelledError:
                logger.info("Item %s was cancelled", item_id)
            except DownloadError as exc:
                self._fail(db, item, track, job, exc.code, exc.detail)
            except media.MediaError:
                # ffmpeg diagnostics can contain local paths and embedded tags.
                logger.warning("Media processing failed for item %s", item_id)
                self._fail(db, item, track, job, "processing_failed", "Could not process the media file")
            except Exception:
                logger.exception("Worker failed to process item %s", item_id)
                self._fail(db, item, track, job, "unknown_error", "Unexpected worker error")
            finally:
                shutil.rmtree(work_dir, ignore_errors=True)

    def _advance(self, db: Session, item: ImportJobItem, status: str) -> bool:
        """The next status of a claimed item, or False when it was cancelled meanwhile. The guarded UPDATE
        keeps a cancellation from being overwritten; the caller commits."""
        advanced = db.execute(
            update(ImportJobItem)
            .where(ImportJobItem.id == item.id, ImportJobItem.status.in_(("downloading", "processing")))
            .values(status=status)
        )
        return bool(cast(CursorResult[Any], advanced).rowcount)

    def _download(self, item: ImportJobItem, track: Track | None, work_dir: Path) -> DownloadResult:
        downloader = self._get_downloader()
        report = self._progress_callback(item.id)
        if track is not None and track.soundcloud_url is not None:
            return downloader.download_url(track.soundcloud_url, work_dir, report)

        def progress(value: float) -> None:
            if value == 0.0:  # The block may have begun during the pause before the download.
                self._check_brake()
            report(value)

        self._check_brake()
        video_id = track.source_id if track is not None and track.source_id is not None else item.youtube_id
        result = downloader.download(video_id, work_dir, progress)
        self.brake.loaded()
        return result

    def _check_brake(self) -> None:
        code = self.brake.code()
        if code is not None:
            raise DownloadError(code, "YouTube blocks the server at the moment")

    def _open_upload(self, item: ImportJobItem, work_dir: Path) -> tuple[Path, Path | None, media.UploadInfo]:
        """The uploaded file and its embedded cover."""
        source = paths.absolute(self._settings, paths.upload_rel_path(item.youtube_id))
        if not source.is_file():
            raise media.MediaError("The uploaded file no longer exists")
        uploaded = media.probe_upload(source)
        stream = uploaded.cover_stream
        if stream is None:
            return source, None, uploaded
        cover = work_dir / "cover.png"
        try:
            media.extract_cover(source, stream, cover)
        except media.MediaError:
            logger.warning("Unreadable cover in the file of item %s", item.id, exc_info=True)
            return source, None, uploaded
        return source, cover, uploaded

    def _is_in_use(
        self, db: Session, item: ImportJobItem, track: Track | None, *, cuts: bool = False
    ) -> bool:
        """Another track plays from the file of this source, with `cuts` also a part of it. The source is
        loaded all the same: an import that is done at once would tell that somebody else has the song."""
        same = Track.youtube_id == item.youtube_id
        if cuts:
            same = same | (Track.source_id == item.youtube_id)
        other = select(Track.id).where(same, Track.status == "ready")
        if track is not None:
            other = other.where(Track.id != track.id)
        return db.scalar(other.limit(1)) is not None

    def _take_over(self, db: Session, item: ImportJobItem, track: Track) -> None:
        """The own file of `item` becomes the source of an existing track. Metadata and cover stay, but
        what identified the old recording does not belong to the new one."""
        if track.private_to is None:
            move_spotify_matches(db, track.youtube_id, item.youtube_id)
        set_cut(track, item.youtube_id, None)
        delete_fingerprints(db)
        track.soundcloud_url = None
        track.recording_id = None
        track.isrc = None
        track.uploaded = True
        track.needs_metadata = False
        track.source_title = item.title

    def _maybe_exit(self, active_items: int) -> None:
        """Exit gracefully once a requested restart is pending and nothing is running."""
        if self._restart is not None:
            self._restart.maybe_exit(active_items)

    async def _start_items(self, tasks: dict[asyncio.Task[None], bool]) -> None:
        """Fill the free slots. `tasks` maps each running item to whether it is an own file: those have
        their own slots, so they and the downloads never wait for each other."""
        if self._restart is not None and self._restart.pending:
            return
        # After a block one download shows whether it is over.
        downloads = 1 if self.brake.testing else self._settings.max_parallel_downloads
        limits = {False: downloads, True: self._settings.max_parallel_uploads}
        for is_own, limit in limits.items():
            while list(tasks.values()).count(is_own) < limit:
                item_id = await asyncio.to_thread(self.claim_next, is_own)
                if item_id is None:
                    break
                self._running.add(item_id)
                task = asyncio.create_task(asyncio.to_thread(self._process, item_id))
                tasks[task] = is_own

    def _progress_callback(self, item_id: int) -> ProgressCallback:
        """Writes `item.progress` and publishes a `job_item` event at most once per second per item,
        always at 1.0. Each call uses its own short-lived session. Raises
        `_CancelledError` through the downloader when the item was cancelled."""
        last_publish = 0.0

        def on_progress(progress: float) -> None:
            nonlocal last_publish
            now = time.monotonic()
            if progress < 1.0 and now - last_publish < PROGRESS_PUBLISH_INTERVAL_S:
                return
            last_publish = now
            if not paths.has_space(self._settings):
                raise DownloadError("storage_full", "Not enough free space for another file")
            with self._sessionmaker() as db:
                updated = db.execute(
                    update(ImportJobItem)
                    .where(ImportJobItem.id == item_id, ImportJobItem.status == "downloading")
                    .values(progress=progress)
                )
                db.commit()
                if not cast(CursorResult[Any], updated).rowcount:
                    raise _CancelledError
                item = db.get(ImportJobItem, item_id)
                job = db.get(ImportJob, item.job_id) if item is not None else None
                if item is None or job is None:
                    return
                self._publish_item(job, item)

        return on_progress

    def _make_covers(self, youtube_id: str, thumbnail_path: Path | None) -> bool:
        """600 px and 120 px square JPEG covers; False without a picture. A failure is only logged."""
        if thumbnail_path is None or not thumbnail_path.exists():
            return False
        try:
            media.make_covers(
                thumbnail_path,
                paths.absolute(self._settings, paths.cover_rel_path(youtube_id, 600)),
                paths.absolute(self._settings, paths.cover_rel_path(youtube_id, 120)),
            )
        except Exception:
            logger.warning("Cover creation failed for %s", youtube_id, exc_info=True)
            return False
        return True

    def _apply_full_metadata(self, db: Session, track: Track, result: DownloadResult) -> None:
        """Re-derive title, artist, album and year from the full info after the download and clear the
        flag; tracks without the flag keep their metadata, so user edits are
        never overwritten."""
        metadata = extract_metadata(result.info.raw)
        track.title = metadata.title
        artist = get_or_create_artist(db, metadata.artist)
        track.artist = artist
        track.album = (
            get_or_create_album(db, artist, metadata.album, metadata.year) if metadata.album else None
        )
        track.year = metadata.year
        track.needs_metadata = False
        delete_orphans(db)
        reindex_tracks(db, [track.id])

    def _fail(
        self,
        db: Session,
        item: ImportJobItem,
        track: Track | None,
        job: ImportJob,
        code: str,
        message: str,
    ) -> None:
        is_soundcloud = track is not None and track.soundcloud_url is not None
        if code in BLOCK_CODES and not is_soundcloud:
            until = self.brake.pull(code)
            # A radio says what is wrong and tries again by itself.
            if job.url != RADIO_JOB_URL and item.attempts < MAX_BLOCKED_ATTEMPTS:
                # A bit later than the others, in case YouTube blocks only this video.
                self._requeue_for_retry(db, item, track, job, code, message, until + timedelta(minutes=1))
                return
        elif code in TRANSIENT_CODES | BLOCK_CODES and item.attempts < MAX_ATTEMPTS:
            next_attempt = utcnow() + timedelta(seconds=self.retry_delays[item.attempts - 1])
            self._requeue_for_retry(db, item, track, job, code, message, next_attempt)
            return
        if not self._advance(db, item, "failed"):
            return
        item.error_code = code
        item.error = message
        if track is not None and _is_replacement(item, track):
            track.status = "ready"
        elif track is not None:
            track.status = "failed"
            track.error_code = code
            track.error = message
        refresh_job(job)
        db.commit()
        if track is not None:
            self._publish_track(track)
        self._publish_item(job, item)
        self._publish_job(job)

    def _requeue_for_retry(
        self,
        db: Session,
        item: ImportJobItem,
        track: Track | None,
        job: ImportJob,
        code: str,
        message: str,
        next_attempt: datetime,
    ) -> None:
        """A transient error with attempts left: item back to `queued` until `next_attempt`,
        its error kept for display, track back to `pending`. The job stays active, so no `job` event."""
        if not self._advance(db, item, "queued"):
            return
        item.next_attempt_at = next_attempt
        item.error_code = code
        item.error = message
        if track is not None:
            track.status = "ready" if _is_replacement(item, track) else "pending"
        db.commit()
        self._publish_item(job, item)
        if track is not None:
            self._publish_track(track)

    def _publish_item(self, job: ImportJob, item: ImportJobItem) -> None:
        if job.url == RADIO_JOB_URL:
            return  # `radio.py` tells the user about its songs.
        self._events.publish(
            Event(
                type="job_item",
                data={"job_id": job.id, "item": JobItemOut.model_validate(item).model_dump(mode="json")},
                user_id=job.user_id,
                private=job.private,
            )
        )

    def _publish_job(self, job: ImportJob) -> None:
        if job.url != RADIO_JOB_URL:
            self._events.publish(job_event(job))

    def _publish_track(self, track: Track) -> None:
        if track.temporary_until is None:
            self._events.publish(track_event(track))
