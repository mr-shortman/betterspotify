"""Background loop that searches YouTube Music for the pending tracks of Spotify imports
(SPEC §3.6, §8, appendix A status rules, appendix B "Events")."""

import asyncio
import contextlib
import logging
from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from betterspotify.downloader import Downloader
from betterspotify.events import EventPublisher
from betterspotify.models import SpotifyImport, SpotifyImportTrack
from betterspotify.spotify_import import (
    publish_spotify_events,
    refresh_spotify_import,
    search_candidates,
)

logger = logging.getLogger(__name__)

# How often a search is tried again while YouTube Music is paused (SPEC §3.9).
RATE_LIMITED_RETRY_S = 60.0


class SpotifyMatcher:
    """Searches pending tracks one at a time, oldest import first (SPEC §3.6).

    `get_downloader` is called per track so tests can swap `app.state.downloader` after startup.
    Searches run sequentially; pacing lives in the downloader."""

    def __init__(
        self,
        sessionmaker: sessionmaker[Session],
        get_downloader: Callable[[], Downloader],
        events: EventPublisher,
        *,
        poll_interval: float = 1.0,
    ) -> None:
        self._sessionmaker = sessionmaker
        self._get_downloader = get_downloader
        self._events = events
        self._poll_interval = poll_interval
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wakeup = asyncio.Event()

    async def run(self) -> None:
        """Search pending tracks forever; when nothing is pending wait for `wake()` or
        `poll_interval` seconds."""
        self._loop = asyncio.get_running_loop()
        while True:
            self._wakeup.clear()
            track_id = await asyncio.to_thread(self.next_pending)
            if track_id is not None:
                if not await asyncio.to_thread(self.search_one, track_id):
                    await asyncio.sleep(RATE_LIMITED_RETRY_S)
                continue
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wakeup.wait(), self._poll_interval)

    async def run_until_idle(self) -> None:
        """Search until no track is pending or YouTube Music is paused (tests)."""
        self._loop = asyncio.get_running_loop()
        while True:
            track_id = await asyncio.to_thread(self.next_pending)
            if track_id is None:
                return
            if not await asyncio.to_thread(self.search_one, track_id):
                return

    def wake(self) -> None:
        """Thread-safe and never raises: hand the wakeup to the loop; a no-op before `run` bound one
        or once the bound loop is closed."""
        loop = self._loop
        if loop is not None:
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(self._wakeup.set)

    def next_pending(self) -> int | None:
        """Id of the first pending track of a searching import, ordered by import id then position."""
        with self._sessionmaker() as db:
            return db.scalar(
                select(SpotifyImportTrack.id)
                .join(SpotifyImport, SpotifyImport.id == SpotifyImportTrack.import_id)
                .where(
                    SpotifyImportTrack.search_status == "pending",
                    SpotifyImport.status == "searching",
                )
                .order_by(SpotifyImport.id, SpotifyImportTrack.position)
                .limit(1)
            )

    def search_one(self, track_id: int) -> bool:
        """Search one pending track, refresh the import and publish both server events. Unexpected
        errors mark the track `failed` with `unknown_error` so the loop never retries it forever.
        False: YouTube Music is paused and the track stays pending."""
        with self._sessionmaker() as db:
            row = db.get(SpotifyImportTrack, track_id)
            if row is None or row.search_status != "pending":
                return True
            imp = db.get(SpotifyImport, row.import_id)
            if imp is None:
                return True
            try:
                search_candidates(db, self._get_downloader(), row, query=None)
                if row.error_code == "ytmusic_rate_limited":
                    db.rollback()
                    return False
                refresh_spotify_import(imp)
                db.commit()
            except Exception:
                logger.exception("Spotify matcher failed while searching track %s", track_id)
                db.rollback()
                row = db.get(SpotifyImportTrack, track_id)
                if row is None:
                    return True
                imp = db.get(SpotifyImport, row.import_id)
                if imp is None:
                    return True
                row.search_status = "failed"
                row.error_code = "unknown_error"
                refresh_spotify_import(imp)
                db.commit()
            publish_spotify_events(self._events, db, imp, row)
            return True
