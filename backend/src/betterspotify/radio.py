"""The radio of every user: a song, and then music that fits.

YouTube Music suggests the songs, `radio_rules` picks from them, and the worker loads a few in advance. What
is ready goes to the end of the context of the player session, as long as that context is the radio. The
loaded songs are temporary tracks: private, in no list, and deleted some time later unless the user keeps
them (`visibility.keep_track`).

`RadioHub` shares the lock of `PlayerHub`. Requests to YouTube and the comparison with the library happen
outside of it."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal, Protocol

from pydantic import BaseModel
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session, selectinload, sessionmaker

from betterspotify import catalog
from betterspotify.config import Settings
from betterspotify.downloader import Downloader, DownloadError
from betterspotify.errors import AppError
from betterspotify.events import EventBus, changed, publish_after_commit
from betterspotify.importer import refresh_job
from betterspotify.matching import GOOD_SCORE, default_query, score_candidate
from betterspotify.metadata import title_with_guests
from betterspotify.models import (
    RADIO_JOB_URL,
    ImportJob,
    ImportJobItem,
    Like,
    PlaylistTrack,
    Radio,
    RadioFeedback,
    Track,
    User,
    utcnow,
)
from betterspotify.player import PlayerHub, PlayerSession
from betterspotify.radio_rules import RadioEntry, artist_key, plan
from betterspotify.radio_rules import select as select_songs
from betterspotify.schemas import ApiModel, TrackOut, track_outs
from betterspotify.uploads import LibrarySongs, Song
from betterspotify.visibility import in_library, remember_radio_song, usable_tracks, visible_to
from betterspotify.ytmusic import YtmRadioSong, YtMusicClient, YtMusicError

logger = logging.getLogger(__name__)

TICK_INTERVAL_S = 2
# Loaded songs that nobody keeps are deleted after this time.
KEEP_FOR = timedelta(hours=48)
# So many of them per user, about 400 MB; then the oldest go first.
MAX_TEMPORARY = 100
# What was heard or skipped in a radio does not come again for this long.
RECENT = timedelta(days=14)
# With fewer songs left the next round is asked for.
REFILL_BELOW = 6
# Pages of suggestions for one round, when most songs of the first ones do not fit.
MAX_PAGES = 3
ENOUGH = 10
RETRY_S = 60.0
# After YouTube took the server for a robot, and when it had nothing new.
PAUSE_S = 600.0
# The songs of a radio that runs for days.
MAX_ENTRIES = 300
_BLOCK_CODES = frozenset({"bot_detected"})

Notice = Literal["youtube_blocked", "youtube_unavailable", "no_match", "no_songs"]


class RadioSeed(BaseModel):
    track_id: int
    # The video to ask for; None until it was searched for.
    youtube_id: str | None
    title: str
    artist: str
    duration_s: int | None

    @property
    def entry(self) -> RadioEntry:
        return RadioEntry(
            youtube_id=self.youtube_id or "",
            title=self.title,
            artists=[self.artist],
            duration_s=self.duration_s,
        )


class RadioState(BaseModel):
    """What is stored of a radio."""

    seed: RadioSeed
    entries: list[RadioEntry] = []
    # Where the suggestions go on.
    next: tuple[str, str | None] | None = None
    # The first suggestions are there, or there are none.
    started: bool = False
    notice: Notice | None = None


@dataclass
class RunningRadio:
    user_id: int
    state: RadioState
    # Monotonic times before which nothing is asked for or loaded.
    ask_after: float = 0.0
    load_after: float = 0.0


class RadioEntryOut(ApiModel):
    youtube_id: str
    title: str
    artists: list[str]
    duration_s: int | None
    thumbnail_url: str | None
    state: Literal["waiting", "loading", "ready"]
    # Not in the library when it was suggested.
    new: bool
    result: Literal["heard", "skipped"] | None
    # As soon as the song can be played.
    track: TrackOut | None


class RadioOut(ApiModel):
    # The track the radio began with; its id is the id of the player context.
    seed_track_id: int
    title: str
    artist: str
    # The suggestions are still being looked for.
    starting: bool
    notice: Notice | None
    entries: list[RadioEntryOut]


class SimilarSongs(Protocol):
    def similar(self, db: Session, user_id: int, track: Track, limit: int) -> list[int] | None: ...


class RadioHub:
    """`clock` and `now` are attributes tests replace. The functions that return a client are called every
    time, so that tests can replace the clients as well."""

    def __init__(
        self,
        settings: Settings,
        session_factory: sessionmaker[Session],
        player: PlayerHub,
        bus: EventBus,
        *,
        music: Callable[[], YtMusicClient],
        downloader: Callable[[], Downloader],
        sound: SimilarSongs,
        wake_worker: Callable[[], None],
    ) -> None:
        self._settings = settings
        self._session_factory = session_factory
        self._player = player
        self._lock = player.lock
        self._bus = bus
        self._music = music
        self._downloader = downloader
        self._sound = sound
        self._wake_worker = wake_worker
        self.radios: dict[int, RunningRadio] = {}
        self.clock: Callable[[], float] = time.monotonic
        self.now: Callable[[], datetime] = utcnow
        player.radio = self

    # --- lifecycle ----------------------------------------------------------------------------------------

    def load(self) -> None:
        with self._lock, self._session_factory() as db:
            for row in db.scalars(select(Radio)):
                self.radios[row.user_id] = RunningRadio(row.user_id, RadioState.model_validate(row.state))

    async def run(self) -> None:
        while True:
            await asyncio.sleep(TICK_INTERVAL_S)
            if self.radios:
                await asyncio.to_thread(self.tick)

    def tick(self) -> None:
        for radio in list(self.radios.values()):
            if self._is_idle(radio):
                continue
            try:
                self._tick(radio)
            except Exception:
                logger.exception("The radio of user %s failed", radio.user_id)

    def _is_idle(self, radio: RunningRadio) -> bool:
        """The last radio of somebody who hears something else: nothing to do, also not in the database."""
        session = self._player.sessions.get(radio.user_id)
        loading = any(entry.state == "loading" for entry in radio.state.entries)
        return radio.state.started and not loading and (session is None or not _is_current(radio, session))

    def _tick(self, radio: RunningRadio) -> None:
        state = radio.state
        with self._lock, self._session_factory() as db:
            if self.radios.get(radio.user_id) is not radio:
                return
            if any(entry.state == "loading" for entry in state.entries) and self._take_loaded(db, radio):
                self._save(db, radio)
                db.commit()
            session = self._player.session(db, radio.user_id)
            waiting = [entry for entry in state.entries if entry.state == "waiting"]
            few = len(waiting) < REFILL_BELOW or _is_makeshift(state, waiting)
            wanted = not state.started or (_is_listening(radio, session) and few)
        if wanted and self.clock() >= radio.ask_after:
            self._find_songs(radio)
        with self._lock, self._session_factory() as db:
            if self.radios.get(radio.user_id) is radio:
                self._go_on(db, radio, self._player.session(db, radio.user_id))

    # --- what users do ------------------------------------------------------------------------------------

    def start(self, db: Session, user: User, track: Track) -> None:
        """A new radio for the user; the old one ends. The app plays the song itself, with the context
        `radio` and the id of the track."""
        if track.status != "ready":
            raise AppError(409, "track_not_ready", "Track is not ready")
        if track.uploaded and track.private_to is not None:
            raise AppError(400, "radio_private_file", "The title of a private file is not sent to YouTube")
        # A made-up id says nothing to YouTube: the song has to be found there first.
        video_id = (
            None
            if track.uploaded or track.soundcloud_url is not None
            else track.source_id or track.youtube_id
        )
        seed = RadioSeed(
            track_id=track.id,
            youtube_id=video_id,
            title=track.title,
            artist=track.artist.name,
            duration_s=track.duration_s,
        )
        with self._lock, self._session_factory() as own:
            if self._player.party.of_user(user.id) is not None:
                raise AppError(409, "radio_in_party", "There is no radio in a party")
            old = self.radios.get(user.id)
            if old is not None:
                self._forget_queued(own, old)
            radio = RunningRadio(user.id, RadioState(seed=seed))
            self.radios[user.id] = radio
            self._save(own, radio)
            own.commit()

    def view(self, db: Session, user: User) -> RadioOut | None:
        with self._lock:
            radio = self.radios.get(user.id)
            if radio is None:
                return None
            state = radio.state.model_copy(deep=True)
        ids = {entry.track_id for entry in state.entries if entry.track_id is not None}
        rows = db.scalars(
            select(Track)
            .where(Track.id.in_(ids), Track.status == "ready", visible_to(user.id))
            .options(selectinload(Track.artist), selectinload(Track.album), selectinload(Track.added_by_user))
        )
        tracks = {track.id: track for track in track_outs(db, list(rows), user)}
        return RadioOut(
            seed_track_id=state.seed.track_id,
            title=state.seed.title,
            artist=state.seed.artist,
            starting=not state.started,
            notice=state.notice,
            entries=[
                RadioEntryOut(
                    youtube_id=entry.youtube_id,
                    title=entry.title,
                    artists=entry.artists,
                    duration_s=entry.duration_s,
                    thumbnail_url=entry.thumbnail_url,
                    state=entry.state,
                    new=not entry.known,
                    result=entry.result,
                    track=tracks.get(entry.track_id or -1),
                )
                for entry in state.entries
                # Deleted after it was played.
                if entry.state != "failed" and not (entry.queued and entry.track_id not in tracks)
            ],
        )

    def forget_feedback(self, db: Session, user_id: int) -> None:
        with self._lock:
            db.execute(delete(RadioFeedback).where(RadioFeedback.user_id == user_id))
            radio = self.radios.get(user_id)
            if radio is not None:
                for entry in radio.state.entries:
                    entry.result = None
                self._save(db, radio)
            db.commit()

    def user_deleted(self, user_id: int) -> None:
        with self._lock:
            self.radios.pop(user_id, None)

    # --- what the player tells ----------------------------------------------------------------------------

    def left(self, db: Session, user_id: int, track_id: int, position_ms: int, skipped: bool) -> None:
        self._note(db, user_id, track_id, "skipped" if skipped else None, position_ms)

    def heard(self, db: Session, user_id: int, track_id: int, played_ms: int) -> None:
        self._note(db, user_id, track_id, "heard", played_ms)

    def _note(
        self,
        db: Session,
        user_id: int,
        track_id: int,
        result: Literal["heard", "skipped"] | None,
        played_ms: int,
    ) -> None:
        """Skipped is only what was not heard before. How long a song that counted was heard is known at its
        end."""
        radio = self.radios.get(user_id)
        if radio is None or not _is_current(radio, self._player.session(db, user_id)):
            return
        entry = next(
            (entry for entry in radio.state.entries if entry.queued and entry.track_id == track_id), None
        )
        if entry is None:
            return
        entry.result = entry.result or result
        if entry.result is None:
            return
        remember_radio_song(
            db, user_id, entry.youtube_id, entry.result, played_ms, radio.state.seed.youtube_id
        )
        self._save(db, radio)

    # --- suggestions --------------------------------------------------------------------------------------

    def _find_songs(self, radio: RunningRadio) -> None:
        """Ask YouTube Music for the next round, or take songs of the library when it does not answer."""
        state = radio.state.model_copy(deep=True)
        user_id, seed, used = radio.user_id, state.seed, state.entries
        found: list[RadioEntry] = []
        notice: Notice | None = None
        wait_s = 0.0
        with self._session_factory() as db:
            since = self.now() - RECENT
            recent = set(
                db.scalars(
                    select(RadioFeedback.youtube_id).where(
                        RadioFeedback.user_id == user_id, RadioFeedback.updated_at >= since
                    )
                )
            )
            try:
                if seed.youtube_id is None:
                    seed.youtube_id = self._search_seed(seed)
                if seed.youtube_id is None:
                    notice = "no_match"
                else:
                    music = self._music()
                    for _ in range(MAX_PAGES):
                        page = (
                            music.radio(seed.youtube_id)
                            if state.next is None
                            else music.radio_page(state.next)
                        )
                        state.next = page.next
                        candidates = self._entries(db, user_id, page.songs)
                        found += select_songs(seed.entry, candidates, [*used, *found], recent)
                        if len(found) >= ENOUGH or page.next is None:
                            break
            except YtMusicError as exc:
                logger.warning("No suggestions for the radio of user %s: %s", user_id, exc.detail)
                notice = "youtube_blocked" if exc.code == "ytmusic_rate_limited" else "youtube_unavailable"
                # The place in the list may be what YouTube does not like any more.
                state.next, wait_s = None, RETRY_S
            except DownloadError as exc:
                logger.warning("The radio of user %s cannot search for its song: %s", user_id, exc.detail)
                notice = "youtube_blocked" if exc.code == "ytmusic_rate_limited" else "youtube_unavailable"
                wait_s = RETRY_S
            if not found and not any(entry.state in ("waiting", "loading") for entry in used):
                library = self._library_songs(db, user_id, seed, sound_only=notice == "no_match")
                found = select_songs(seed.entry, library, used, recent, mostly_new=False)
            if not found and notice is None:
                notice = "no_songs"
        if notice in ("no_match", "no_songs"):
            wait_s = PAUSE_S
        elif len(found) < ENOUGH:
            wait_s = RETRY_S

        with self._lock, self._session_factory() as db:
            if self.radios.get(user_id) is not radio:
                return
            current = radio.state
            current.seed.youtube_id = seed.youtube_id
            kept = current.entries
            if found and notice is None and _is_makeshift(current, kept):
                kept = [entry for entry in kept if entry.state != "waiting"]
            current.entries = [*kept, *found][-MAX_ENTRIES:]
            current.next = state.next
            current.started = True
            current.notice = notice
            radio.ask_after = self.clock() + wait_s
            self._save(db, radio)
            db.commit()

    def _search_seed(self, seed: RadioSeed) -> str | None:
        """The video of a song that did not come from YouTube; None when no result is good enough, because a
        radio for another song would be worse than none."""
        results = self._downloader().search(default_query(seed.title, [seed.artist]))
        length_ms = seed.duration_s * 1000 if seed.duration_s is not None else None
        rated = [
            (score_candidate(seed.title, [seed.artist], None, length_ms, video).total, video)
            for video in results
        ]
        score, video = max(rated, key=lambda pair: pair[0], default=(0, None))
        return video.youtube_id if video is not None and score >= GOOD_SCORE else None

    def _entries(self, db: Session, user_id: int, songs: Iterable[YtmRadioSong]) -> list[RadioEntry]:
        """The suggestions, with the tracks for those that are there already."""
        entries = [
            RadioEntry(
                youtube_id=song.track.youtube_id or "",
                title=song.track.title,
                artists=list(song.track.artists),
                album=song.track.album,
                duration_s=song.track.duration_s,
                thumbnail_url=song.track.thumbnail_url,
                is_video=song.is_video,
            )
            for song in songs
        ]
        there = usable_tracks(db, user_id, [entry.youtube_id for entry in entries], private=True, keep=False)
        wanted = {
            entry.youtube_id: Song(entry.title, entry.artists[0], entry.duration_s, entry.youtube_id)
            for entry in entries
            if entry.duration_s is not None
        }
        library = LibrarySongs(db, user_id, list(wanted.values()))
        for entry in entries:
            track = there.get(entry.youtube_id)
            if (track is None or track.status != "ready") and entry.youtube_id in wanted:
                track = library.find(wanted[entry.youtube_id])
            if track is not None and track.status == "ready":
                entry.track_id = track.id
                entry.known = track.temporary_until is None
        return entries

    def _library_songs(
        self, db: Session, user_id: int, seed: RadioSeed, *, sound_only: bool
    ) -> list[RadioEntry]:
        """What the library has instead: songs that sound alike, or else songs of the artist and liked
        ones."""
        track = db.get(Track, seed.track_id)
        ids = self._sound.similar(db, user_id, track, 100) if track is not None else None
        if ids is None and not sound_only:
            same_artist = Track.artist_id == track.artist_id if track is not None else Track.id.is_(None)
            liked = select(Like.track_id).where(Like.user_id == user_id)
            ids = list(
                db.scalars(
                    select(Track.id)
                    .where(
                        Track.status == "ready", in_library(user_id), or_(same_artist, Track.id.in_(liked))
                    )
                    .order_by(func.random())
                    .limit(200)
                )
            )
        if not ids:
            return []
        rows = db.scalars(select(Track).where(Track.id.in_(ids)).options(selectinload(Track.artist)))
        tracks = {track.id: track for track in rows}
        return [
            RadioEntry(
                youtube_id=track.youtube_id,
                title=track.title,
                artists=[track.artist.name],
                duration_s=track.duration_s,
                known=True,
                track_id=track.id,
            )
            for track_id in ids
            if (track := tracks.get(track_id)) is not None
        ]

    # --- loading and playing ------------------------------------------------------------------------------

    def _go_on(self, db: Session, radio: RunningRadio, session: PlayerSession) -> None:
        """Hand over what is ready and load what comes next, as long as the user listens."""
        if not _is_current(radio, session):
            return
        entries = radio.state.entries
        upcoming = len(session.queue) - session.index - 1
        can_load = _is_listening(radio, session) and self.clock() >= radio.load_after
        step = plan(entries, upcoming, self._last_artist(db, radio, session), can_load)
        if not step.append and not step.load:
            return

        ready = set(
            db.scalars(
                select(Track.id).where(
                    Track.id.in_([entry.track_id for entry in step.append]),
                    Track.status == "ready",
                    visible_to(radio.user_id),
                )
            )
        )
        new_ids: list[int] = []
        for entry in step.append:
            if entry.track_id is None or entry.track_id not in ready:
                # Deleted meanwhile.
                entry.state, entry.track_id, entry.known = "waiting", None, False
                continue
            entry.state, entry.queued = "ready", True
            if entry.track_id not in session.queue:
                new_ids.append(entry.track_id)
        loading = [entry for entry in step.load if self._load(db, radio, entry)]
        if len(loading) < len(step.load):
            # No room: everything that was loaded is still in use.
            radio.load_after = self.clock() + RETRY_S
        if not step.append and not loading:
            return
        self._save(db, radio)
        db.commit()
        if loading:
            self._wake_worker()
        if new_ids:
            self._player.extend_context(db, session, new_ids)

    def _last_artist(self, db: Session, radio: RunningRadio, session: PlayerSession) -> str | None:
        if not session.queue:
            return None
        last = session.queue[-1]
        entry = next((entry for entry in radio.state.entries if entry.track_id == last), None)
        if entry is not None:
            return artist_key(entry)
        track = db.get(Track, last)
        return artist_key(RadioEntry(youtube_id="", title="", artists=[track.artist.name])) if track else None

    def _load(self, db: Session, radio: RunningRadio, entry: RadioEntry) -> bool:
        """False when there is no room for the song."""
        user_id = radio.user_id
        track = usable_tracks(db, user_id, [entry.youtube_id], private=True, keep=False).get(entry.youtube_id)
        if track is not None and track.status == "ready":
            entry.track_id = track.id
            return True
        if track is not None and track.temporary_until is None:
            # An import of the user loads the song, or failed to.
            entry.state = "failed" if track.status == "failed" else "loading"
            entry.track_id = track.id
            return True
        if track is not None:
            self._delete(db, [track])
        if not self._make_room(db, user_id):
            return False
        name = entry.artists[0]
        artist = catalog.get_or_create_artist(db, name)
        track = Track(
            youtube_id=entry.youtube_id,
            title=title_with_guests(entry.title, name),
            artist=artist,
            album=catalog.get_or_create_album(db, artist, entry.album) if entry.album else None,
            duration_s=entry.duration_s,
            status="pending",
            # The title of a music video is cleaned up after the download.
            needs_metadata=entry.is_video,
            source_title=entry.title,
            source_channel=f"{name} - Topic",
            added_by=user_id,
            added_at=self.now(),
            private_to=user_id,
            temporary_until=self.now() + KEEP_FOR,
        )
        job = ImportJob(
            user_id=user_id,
            url=RADIO_JOB_URL,
            type="video",
            title=entry.title,
            status="queued",
            private=True,
            created_at=self.now(),
        )
        db.add_all([track, job])
        db.flush()
        db.add(
            ImportJobItem(
                job_id=job.id,
                position=0,
                youtube_id=entry.youtube_id,
                title=entry.title,
                track_id=track.id,
                status="queued",
            )
        )
        db.flush()
        refresh_job(job)
        catalog.reindex_tracks(db, [track.id])
        entry.state, entry.track_id = "loading", track.id
        return True

    def _take_loaded(self, db: Session, radio: RunningRadio) -> bool:
        """What became of the songs that were loading."""
        news = False
        for entry in radio.state.entries:
            if entry.state != "loading":
                continue
            track = db.get(Track, entry.track_id)
            if track is not None and track.status not in ("ready", "failed"):
                continue
            news = True
            if track is None:
                entry.state, entry.track_id = "failed", None
                continue
            self._delete_jobs(db, [track.id])
            if track.status == "ready":
                entry.state = "ready"
                if radio.state.notice in ("youtube_blocked", "youtube_unavailable"):
                    radio.state.notice = None
                continue
            entry.state, entry.track_id = "failed", None
            if track.error_code in _BLOCK_CODES:
                # Not the fault of the song: later it may work.
                entry.state = "waiting"
                radio.state.notice = "youtube_blocked"
                radio.load_after = self.clock() + PAUSE_S
            if track.temporary_until is not None:
                self._delete(db, [track])
        return news

    # --- cleaning up --------------------------------------------------------------------------------------

    def clean_up(self) -> int:
        """Delete the songs nobody kept. Returns how many."""
        with self._lock, self._session_factory() as db:
            old = [
                track
                for user_id in db.scalars(
                    select(Track.private_to).where(Track.temporary_until < self.now()).distinct()
                ).all()
                if user_id is not None
                for track in self._unused(db, user_id, before=self.now())
            ]
            if not old:
                return 0
            users = {track.private_to for track in old}
            self._delete(db, old)
            db.commit()
        for user_id in users:
            # The plays of the songs are gone with them.
            self._bus.publish(changed("history", user_id))
            self._bus.publish(changed("radio", user_id))
        return len(old)

    def _unused(self, db: Session, user_id: int, before: datetime | None = None) -> list[Track]:
        """The temporary tracks that may go, the oldest first: not what is in the queue, what the radio plays
        next, what is loading, liked or in a playlist."""
        session = self._player.session(db, user_id)
        needed = {*session.queue, *(session.original_queue or [])}
        radio = self.radios.get(user_id)
        if radio is not None and _is_current(radio, session):
            needed |= {entry.track_id for entry in radio.state.entries if not entry.queued and entry.track_id}
        statement = (
            select(Track)
            .where(
                Track.private_to == user_id,
                Track.temporary_until.is_not(None),
                Track.status.in_(("ready", "failed")),
                Track.id.not_in(select(Like.track_id)),
                Track.id.not_in(select(PlaylistTrack.track_id)),
            )
            .order_by(Track.temporary_until, Track.id)
        )
        if before is not None:
            statement = statement.where(Track.temporary_until < before)
        return [track for track in db.scalars(statement) if track.id not in needed]

    def _make_room(self, db: Session, user_id: int) -> bool:
        """Whether one more song fits, after deleting the oldest ones."""
        count = db.scalar(
            select(func.count(Track.id)).where(
                Track.private_to == user_id, Track.temporary_until.is_not(None)
            )
        )
        too_many = (count or 0) - MAX_TEMPORARY + 1
        if too_many <= 0:
            return True
        old = self._unused(db, user_id)[:too_many]
        if old:
            self._delete(db, old)
        return len(old) == too_many

    def _delete(self, db: Session, tracks: Sequence[Track]) -> None:
        self._delete_jobs(db, [track.id for track in tracks])
        catalog.delete_tracks(db, self._settings, tracks)
        db.flush()

    def _delete_jobs(self, db: Session, track_ids: Sequence[int]) -> None:
        jobs = select(ImportJobItem.job_id).where(ImportJobItem.track_id.in_(track_ids))
        db.execute(delete(ImportJob).where(ImportJob.url == RADIO_JOB_URL, ImportJob.id.in_(jobs)))

    def _forget_queued(self, db: Session, radio: RunningRadio) -> None:
        """The radio ends: what the worker has not begun yet is not loaded any more."""
        ids = [entry.track_id for entry in radio.state.entries if entry.state == "loading"]
        tracks = db.scalars(
            select(Track).where(
                Track.id.in_(ids), Track.status == "pending", Track.temporary_until.is_not(None)
            )
        ).all()
        if tracks:
            self._delete(db, tracks)

    def _save(self, db: Session, radio: RunningRadio) -> None:
        state = radio.state.model_dump(mode="json")
        row = db.get(Radio, radio.user_id)
        if row is None:
            db.add(Radio(user_id=radio.user_id, state=state, updated_at=utcnow()))
        else:
            row.state = state
            row.updated_at = utcnow()
        publish_after_commit(db, changed("radio", radio.user_id))


def _is_makeshift(state: RadioState, entries: Sequence[RadioEntry]) -> bool:
    """YouTube did not answer, and all that waits are songs of the library instead."""
    return state.notice in ("youtube_blocked", "youtube_unavailable") and not any(
        entry.state == "waiting" and entry.track_id is None for entry in entries
    )


def _is_current(radio: RunningRadio, session: PlayerSession) -> bool:
    """The queue of the user is the one of this radio."""
    return session.context.get("type") == "radio" and session.context.get("id") == radio.state.seed.track_id


def _is_listening(radio: RunningRadio, session: PlayerSession) -> bool:
    """Nothing more is loaded for somebody who paused or plays something else."""
    waiting = session.ran_dry and session.active is not None
    return _is_current(radio, session) and (session.is_playing or waiting)
