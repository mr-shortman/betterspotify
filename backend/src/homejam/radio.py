"""The radios of every user: a song, and then music that fits. Of several radios only the one that plays goes
on.

YouTube Music suggests the songs, for the first one and for others that go with it (`mood.py`).
`radio_rules` picks from them, and the worker loads a few in advance. What is ready goes to the end of the
context of the player session, as long as that context is the radio. The loaded songs are temporary tracks:
private, in no list, and deleted some time later unless the user keeps them (`visibility.keep_track`).

`RadioHub` shares the lock of `PlayerHub`. Requests to YouTube and the comparison with the library happen
outside of it."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable, Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import delete, func, or_, select
from sqlalchemy.orm import Session, selectinload, sessionmaker

from homejam import catalog, mood
from homejam.config import Settings
from homejam.downloader import BLOCK_CODES, Downloader, DownloadError
from homejam.errors import AppError
from homejam.events import EventBus, changed, publish_after_commit, track_event
from homejam.importer import job_event, refresh_job
from homejam.matching import GOOD_SCORE, default_query, score_candidate
from homejam.metadata import title_with_guests
from homejam.models import (
    KEPT_RADIO_URL,
    RADIO_JOB_URL,
    ImportJob,
    ImportJobItem,
    Like,
    Playlist,
    PlaylistTrack,
    Radio,
    RadioFeedback,
    Track,
    User,
    utcnow,
)
from homejam.mood import Companions, Mood
from homejam.player import PlayerHub, PlayerSession
from homejam.playlists import add_tracks
from homejam.radio_rules import (
    AHEAD,
    DISLIKED,
    SIZE,
    SKIPS,
    Opinions,
    RadioEntry,
    artist_key,
    fuse,
    plan,
    sort_waiting,
)
from homejam.radio_rules import select as select_songs
from homejam.schemas import ApiModel, TrackOut, track_outs
from homejam.sound import SoundHub
from homejam.uploads import LibrarySongs, Song
from homejam.visibility import in_library, keep_track, remember_radio_song, usable_tracks, visible_to
from homejam.ytmusic import YtmRadioSong, YtMusicClient, YtMusicError

logger = logging.getLogger(__name__)

TICK_INTERVAL_S = 2
# Loaded songs that nobody keeps are deleted after this time.
KEEP_FOR = timedelta(hours=48)
# So many of them per user, about 2 GB; then the oldest go first.
MAX_TEMPORARY = 500
# What was heard or skipped in a radio does not come again for this long.
RECENT = timedelta(days=14)
# With fewer songs left the next round is asked for.
REFILL_BELOW = 6
# Pages of suggestions for one round, when most songs of the first ones do not fit.
MAX_PAGES = 3
ENOUGH = 10
# When the user asks for more, a whole round is wanted, even if that takes more pages.
MAX_PAGES_MORE = 6
RETRY_S = 60.0
# After YouTube took the server for a robot, and when it had nothing new.
PAUSE_S = 600.0
# The songs of a radio that runs for days.
MAX_ENTRIES = 300
# Radios of one user; a new one more takes the place of a hidden one or of the oldest.
MAX_RADIOS = 10
# YouTube is also asked for what fits songs that go with the first one, and songs the user heard.
MAX_COMPANIONS = 3
MAX_HEARD = 2
SEED_WEIGHT = 1.0
# YouTube Music knows little about an upload without an album, and nothing about the mood the user wants.
WEAK_SEED_WEIGHT = 0.3
OTHER_WEIGHT = 0.5

Notice = Literal["youtube_blocked", "youtube_unavailable", "no_match", "no_songs"]


class RadioSeed(BaseModel):
    track_id: int
    # The video to ask for; None until it was searched for.
    youtube_id: str | None
    title: str
    artist: str
    duration_s: int | None
    # It is an official song, about which YouTube Music knows what people hear next to it.
    official: bool = True

    @property
    def entry(self) -> RadioEntry:
        return RadioEntry(
            youtube_id=self.youtube_id or "",
            title=self.title,
            artists=[self.artist],
            duration_s=self.duration_s,
        )


class RadioSource(BaseModel):
    """A video whose radio is asked for."""

    youtube_id: str
    weight: float
    # Where the suggestions go on.
    next: tuple[str, str | None] | None = None
    # So many songs it has suggested.
    count: int = 0


class RadioState(BaseModel):
    """What is stored of a radio."""

    seed: RadioSeed
    entries: list[RadioEntry] = []
    sources: list[RadioSource] = []
    mood: Mood = "same"
    # What was found before the user chose the mood has a smaller place.
    mood_place: int = 0
    # Songs skipped one after the other.
    skips: int = 0
    # Other songs are wanted instead of those that wait.
    renewing: bool = False
    # Videos that waited while the user skipped the songs before them.
    rejected: list[str] = []
    # The first suggestions are there, or there are none.
    started: bool = False
    # The user asked for another round.
    extending: bool = False
    notice: Notice | None = None
    started_at: datetime = datetime.min
    # The user does not want to see it among the playlists.
    hidden: bool = False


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
    # Another round the user asked for is being looked for.
    extending: bool
    # So are other songs, after the user chose a mood or skipped several.
    renewing: bool
    mood: Mood
    # Somebody listened to the first song and to enough others, so that a mood can be chosen.
    has_moods: bool
    # So many of its songs, the first one included, are not in the library of the user.
    unkept: int
    notice: Notice | None
    hidden: bool
    # Always the first song, not one of the entries; null when it was deleted.
    seed: TrackOut | None
    # In the order they play, then those that wait.
    entries: list[RadioEntryOut]


class RadioRefOut(ApiModel):
    """A radio in the list among the playlists."""

    seed_track_id: int
    seed: TrackOut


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
        sound: SoundHub,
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
        # Per user and track it began with, the last one started at the end.
        self.radios: dict[int, dict[int, RunningRadio]] = {}
        self.clock: Callable[[], float] = time.monotonic
        self.now: Callable[[], datetime] = utcnow
        player.radio = self

    # --- lifecycle ----------------------------------------------------------------------------------------

    def load(self) -> None:
        with self._lock, self._session_factory() as db:
            rows = db.execute(select(Radio.user_id, Radio.state)).all()
            radios = [RunningRadio(user_id, RadioState.model_validate(state)) for user_id, state in rows]
            for radio in sorted(radios, key=lambda radio: radio.state.started_at):
                self.radios.setdefault(radio.user_id, {})[radio.state.seed.track_id] = radio

    async def run(self) -> None:
        while True:
            await asyncio.sleep(TICK_INTERVAL_S)
            if self.radios:
                await asyncio.to_thread(self.tick)

    def tick(self) -> None:
        with self._lock:
            radios = [radio for mine in self.radios.values() for radio in mine.values()]
        for radio in radios:
            if self._is_idle(radio):
                continue
            try:
                self._tick(radio)
            except Exception:
                logger.exception("The radio of user %s failed", radio.user_id)

    def _is_idle(self, radio: RunningRadio) -> bool:
        """A radio of somebody who hears something else: nothing to do, also not in the database."""
        session = self._player.sessions.get(radio.user_id)
        loading = any(entry.state == "loading" for entry in radio.state.entries)
        wanted = radio.state.extending or radio.state.renewing or not radio.state.started
        return not wanted and not loading and (session is None or not _is_current(radio, session))

    def _tick(self, radio: RunningRadio) -> None:
        state = radio.state
        with self._lock, self._session_factory() as db:
            if not self._exists(radio):
                return
            if any(entry.state == "loading" for entry in state.entries) and self._take_loaded(db, radio):
                self._save(db, radio)
                db.commit()
            session = self._player.session(db, radio.user_id)
            waiting = [entry for entry in state.entries if entry.state == "waiting"]
            # After "Keep all" many are loading or in the queue already: those have to play first.
            coming = sum(
                entry.state in ("loading", "ready") and not entry.queued and not entry.stale
                for entry in state.entries
            )
            coming += len(session.queue) - session.index - 1
            left = len(waiting) + max(0, coming - AHEAD)
            few = left < REFILL_BELOW or _is_makeshift(state, waiting)
            wanted = not state.started or (_is_listening(radio, session) and few)
        # Who asks for more does not wait: during a block the client of YouTube Music asks for nothing anyway.
        if state.extending or state.renewing or (wanted and self.clock() >= radio.ask_after):
            self._find_songs(radio)
        with self._lock, self._session_factory() as db:
            if self._exists(radio):
                self._go_on(db, radio, self._player.session(db, radio.user_id))

    def _exists(self, radio: RunningRadio) -> bool:
        """It was neither started again nor dropped meanwhile."""
        return self.radios.get(radio.user_id, {}).get(radio.state.seed.track_id) is radio

    def _playing(self, user_id: int) -> RunningRadio | None:
        """The radio the queue of the user is from."""
        session = self._player.sessions.get(user_id)
        if session is None:
            return None
        return next((r for r in self.radios.get(user_id, {}).values() if _is_current(r, session)), None)

    # --- what users do ------------------------------------------------------------------------------------

    def start(self, db: Session, user: User, track: Track) -> None:
        """A new radio for the user, instead of an earlier one of the track. The app plays the song itself,
        with the context `radio` and the id of the track."""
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
            # What was searched for is a good match.
            official=video_id is None or track.album_id is not None,
        )
        with self._lock, self._session_factory() as own:
            if self._player.party.of_user(user.id) is not None:
                raise AppError(409, "radio_in_party", "There is no radio in a party")
            mine = self.radios.setdefault(user.id, {})
            others = list(mine.values())
            mine.pop(track.id, None)
            for other in others:
                self._forget_queued(own, other)
            radio = RunningRadio(user.id, RadioState(seed=seed, started_at=self.now()))
            mine[track.id] = radio
            self._drop_oldest(own, radio)
            self._save(own, radio)
            own.commit()

    def _drop_oldest(self, db: Session, new: RunningRadio) -> None:
        mine = self.radios[new.user_id]
        playing = self._playing(new.user_id)
        old = [radio for radio in mine.values() if radio is not new and radio is not playing]
        old.sort(key=lambda radio: not radio.state.hidden)
        for radio in old[: max(0, len(mine) - MAX_RADIOS)]:
            del mine[radio.state.seed.track_id]
            db.execute(
                delete(Radio).where(
                    Radio.user_id == radio.user_id, Radio.seed_track_id == radio.state.seed.track_id
                )
            )

    def list_radios(self, db: Session, user: User) -> list[RadioRefOut]:
        """What stands among the playlists, the last one started first."""
        with self._lock:
            mine = self.radios.get(user.id, {})
            ids = [track_id for track_id, radio in reversed(mine.items()) if not radio.state.hidden]
        tracks = self._tracks(db, user, ids)
        return [
            RadioRefOut(seed_track_id=track_id, seed=tracks[track_id])
            for track_id in ids
            if track_id in tracks
        ]

    def set_hidden(self, db: Session, user: User, seed_track_id: int, hidden: bool) -> None:
        """Only the list changes: a radio that plays goes on."""
        with self._lock:
            radio = self._get(user.id, seed_track_id)
            radio.state.hidden = hidden
            self._save(db, radio)
            db.commit()

    def set_mood(self, db: Session, user: User, seed_track_id: int, wanted: Mood) -> None:
        """Other songs take the place of all that have not played yet, with the next tick."""
        with self._lock:
            radio = self._get(user.id, seed_track_id)
            track = db.get(Track, seed_track_id)
            if wanted != "same" and (track is None or not mood.is_known(db, track)):
                raise AppError(409, "radio_no_moods", "Nobody has listened to the song yet")
            state = radio.state
            if state.mood == wanted:
                return
            state.mood = wanted
            state.mood_place = _next_place(state.entries)
            state.renewing, state.skips, state.rejected = True, 0, []
            self._save(db, radio)
            db.commit()

    def extend(self, db: Session, user: User, seed_track_id: int) -> None:
        """Another round of songs at the end of the list, also for a radio that does not play. They are looked
        for with the next tick, and loaded when it is their turn."""
        with self._lock:
            radio = self._get(user.id, seed_track_id)
            waiting = sum(entry.state == "waiting" for entry in radio.state.entries)
            if waiting + SIZE > MAX_ENTRIES:
                raise AppError(409, "radio_full", "So many songs of the radio are still waiting")
            radio.state.extending = True
            self._save(db, radio)
            db.commit()

    def keep_all(self, db: Session, user: User, seed_track_id: int) -> None:
        """All songs of the radio become songs of the library, also the skipped ones; those that are not there
        yet are loaded by a normal import."""
        with self._lock:
            self._keep_all(db, user, self._get(user.id, seed_track_id), None)
            db.commit()
        self._wake_worker()

    def make_playlist(self, db: Session, user: User, seed_track_id: int, name: str) -> Playlist:
        """A new private playlist with all songs of the radio in the order of its page, which keeps them. The
        radio stays as it is."""
        with self._lock:
            radio = self._get(user.id, seed_track_id)
            now = self.now()
            playlist = Playlist(
                owner_id=user.id, name=name, visibility="private", created_at=now, updated_at=now
            )
            db.add(playlist)
            db.flush()
            track_ids = self._keep_all(db, user, radio, playlist)
            if not track_ids:
                raise AppError(422, "empty_playlist", "The radio has no songs yet")
            add_tracks(db, playlist, track_ids, user)
        self._wake_worker()
        return playlist

    def _keep_all(self, db: Session, user: User, radio: RunningRadio, playlist: Playlist | None) -> list[int]:
        """The tracks of the first song and of all entries on the page. The caller commits."""
        seed_id = radio.state.seed.track_id
        ids = {seed_id, *(entry.track_id for entry in radio.state.entries if entry.track_id is not None)}
        rows = db.scalars(select(Track).where(Track.id.in_(ids), visible_to(user.id)))
        there = {track.id: track for track in rows}
        for track in there.values():
            keep_track(db, track, user.import_private)
        entries = [entry for entry in radio.state.entries if _is_shown(entry, there)]
        self._import(db, user, radio, [entry for entry in entries if entry.track_id not in there], playlist)
        self._save(db, radio)
        track_ids = [entry.track_id for entry in entries if entry.track_id is not None]
        return [seed_id, *track_ids] if seed_id in there else track_ids

    def _import(
        self,
        db: Session,
        user: User,
        radio: RunningRadio,
        entries: Sequence[RadioEntry],
        playlist: Playlist | None,
    ) -> None:
        """A normal import of the songs that were only suggested. The radio plays them like those it loads."""
        private = user.import_private
        usable = usable_tracks(db, user.id, [entry.youtube_id for entry in entries], private)
        wanted: list[tuple[RadioEntry, Track]] = []
        for entry in entries:
            track = usable.get(entry.youtube_id)
            if track is None:
                track = self._new_track(db, user.id, entry, private_to=user.id if private else None)
                wanted.append((entry, track))
            elif track.status == "failed":
                track.status, track.error_code, track.error = "pending", None, None
                wanted.append((entry, track))
            entry.track_id = track.id
            entry.state = "waiting" if track.status == "ready" else "loading"
        if not wanted:
            return
        video_id = radio.state.seed.youtube_id or wanted[0][0].youtube_id
        job = ImportJob(
            user_id=user.id,
            url=f"{KEPT_RADIO_URL}{video_id}&v={video_id}",
            type="playlist",
            title=f"Radio: {radio.state.seed.title}",
            status="queued",
            playlist_id=playlist.id if playlist is not None else None,
            private=private,
            created_at=self.now(),
        )
        _add_items(db, job, wanted)
        catalog.reindex_tracks(db, [track.id for _, track in wanted])
        publish_after_commit(db, job_event(job), *(track_event(track) for _, track in wanted))

    def _get(self, user_id: int, seed_track_id: int) -> RunningRadio:
        radio = self.radios.get(user_id, {}).get(seed_track_id)
        if radio is None:
            raise AppError(404, "radio_not_found", "Radio not found")
        return radio

    def _tracks(self, db: Session, user: User, ids: Iterable[int]) -> dict[int, TrackOut]:
        rows = db.scalars(
            select(Track)
            .where(Track.id.in_(ids), Track.status == "ready", visible_to(user.id))
            .options(selectinload(Track.artist), selectinload(Track.album), selectinload(Track.added_by_user))
        )
        return {track.id: track for track in track_outs(db, list(rows), user)}

    def view_last(self, db: Session, user: User) -> RadioOut | None:
        """The radio that plays, or else the last one started."""
        with self._lock:
            radio = self._playing(user.id) or next(reversed(self.radios.get(user.id, {}).values()), None)
        return self.view(db, user, radio.state.seed.track_id) if radio is not None else None

    def view(self, db: Session, user: User, seed_track_id: int) -> RadioOut:
        with self._lock:
            state = self._get(user.id, seed_track_id).state.model_copy(deep=True)
        ids = {entry.track_id for entry in state.entries if entry.track_id is not None}
        tracks = self._tracks(db, user, ids | {seed_track_id})
        entries = [entry for entry in state.entries if _is_shown(entry, tracks)]
        seed = db.get(Track, seed_track_id)
        # Those that are loading are not in `tracks` yet, but may have been kept already.
        kept = set(
            db.scalars(select(Track.id).where(Track.id.in_(ids | {seed_track_id}), in_library(user.id)))
        )
        unkept = sum(entry.track_id not in kept for entry in entries)
        return RadioOut(
            seed_track_id=seed_track_id,
            title=state.seed.title,
            artist=state.seed.artist,
            starting=not state.started,
            extending=state.extending,
            renewing=state.renewing,
            mood=state.mood,
            has_moods=seed is not None and mood.is_known(db, seed),
            unkept=unkept + (seed_track_id in tracks and seed_track_id not in kept),
            notice=state.notice,
            hidden=state.hidden,
            seed=tracks.get(seed_track_id),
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
                for entry in entries
            ],
        )

    def forget_feedback(self, db: Session, user_id: int) -> None:
        with self._lock:
            db.execute(delete(RadioFeedback).where(RadioFeedback.user_id == user_id))
            for radio in self.radios.get(user_id, {}).values():
                for entry in radio.state.entries:
                    entry.result = None
                radio.state.skips, radio.state.rejected = 0, []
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
        radio = self._playing(user_id)
        if radio is None:
            return
        entry = next(
            (entry for entry in radio.state.entries if entry.queued and entry.track_id == track_id), None
        )
        if entry is None:
            return
        is_news = entry.result is None and result is not None
        entry.result = entry.result or result
        if entry.result is None:
            return
        if is_news:
            state = radio.state
            state.skips = state.skips + 1 if result == "skipped" else 0
            if state.skips >= SKIPS:
                state.renewing, state.skips = True, 0
                waiting = [e.youtube_id for e in state.entries if e.state == "waiting" and not e.queued]
                state.rejected = [*state.rejected, *waiting][-MAX_ENTRIES:]
            state.entries = sort_waiting(state.entries)
        remember_radio_song(
            db, user_id, entry.youtube_id, entry.result, played_ms, radio.state.seed.youtube_id
        )
        self._save(db, radio)

    # --- suggestions --------------------------------------------------------------------------------------

    def _find_songs(self, radio: RunningRadio) -> None:
        """Ask YouTube Music for the next round, or take songs of the library when it does not answer. With
        `renewing` the round takes the place of what waits."""
        with self._lock:
            state = radio.state.model_copy(deep=True)
        user_id, seed, used = radio.user_id, state.seed, state.entries
        renewing, extending = state.renewing, state.extending and not state.renewing
        if renewing:
            used = [e for e in used if e.queued or e.result is not None or e.state == "loading"]
        found: list[RadioEntry] = []
        notice: Notice | None = None
        wait_s = 0.0
        enough, pages = (SIZE, MAX_PAGES_MORE) if extending else (ENOUGH, MAX_PAGES)
        with self._session_factory() as db:
            since = self.now() - RECENT
            recent = set(
                db.scalars(
                    select(RadioFeedback.youtube_id).where(
                        RadioFeedback.user_id == user_id, RadioFeedback.updated_at >= since
                    )
                )
            ) | set(state.rejected)
            track = db.get(Track, seed.track_id)
            fitting = mood.companions(self._sound, db, user_id, track, state.mood) if track else None
            try:
                if seed.youtube_id is None:
                    seed.youtube_id = self._search_seed(seed)
                state.sources = _sources(state, fitting)
                if not state.sources:
                    notice = "no_match"
                else:
                    for _ in range(pages):
                        candidates = self._suggestions(db, user_id, state, fitting)
                        size = SIZE - len(found) if extending else SIZE
                        found += select_songs(seed.entry, candidates, [*used, *found], recent, size=size)
                        # At the end of the suggestions a new request brings others.
                        is_end = all(source.next is None for source in state.sources)
                        if len(found) >= enough or (is_end and not extending):
                            break
            except YtMusicError as exc:
                logger.warning("No suggestions for the radio of user %s: %s", user_id, exc.detail)
                notice = "youtube_blocked" if exc.code == "ytmusic_rate_limited" else "youtube_unavailable"
                # The place in the list may be what YouTube does not like any more.
                state.sources, wait_s = [], RETRY_S
            except DownloadError as exc:
                logger.warning("The radio of user %s cannot search for its song: %s", user_id, exc.detail)
                notice = "youtube_blocked" if exc.code == "ytmusic_rate_limited" else "youtube_unavailable"
                wait_s = RETRY_S
            if not found and not any(entry.state in ("waiting", "loading") for entry in state.entries):
                library = self._library_songs(db, user_id, seed, fitting, sound_only=notice == "no_match")
                found = select_songs(seed.entry, library, used, recent, mostly_new=False)
            if not found and notice is None:
                notice = "no_songs"
        if notice in ("no_match", "no_songs"):
            wait_s = PAUSE_S
        elif len(found) < ENOUGH:
            wait_s = RETRY_S

        with self._lock, self._session_factory() as db:
            if not self._exists(radio):
                return
            current = radio.state
            if current.mood != state.mood:
                # The next tick looks for the other one.
                return
            current.seed.youtube_id = seed.youtube_id
            if renewing:
                current.renewing = False
                if found:
                    self._drop_waiting(db, radio)
            kept = current.entries
            if found and notice is None and _is_makeshift(current, kept):
                kept = [entry for entry in kept if entry.state != "waiting"]
            there = {entry.youtube_id for entry in kept}
            found = [entry for entry in found if entry.youtube_id not in there]
            for place, entry in enumerate(found, start=_next_place(kept)):
                entry.place = place
            current.entries = [*kept, *found][-MAX_ENTRIES:]
            current.sources = state.sources
            current.started = True
            if extending:
                current.extending = False
            current.notice = notice
            radio.ask_after = self.clock() + wait_s
            self._save(db, radio)
            db.commit()

    def _suggestions(
        self, db: Session, user_id: int, state: RadioState, fitting: Companions | None
    ) -> list[RadioEntry]:
        """One more page of every source as one list, without songs of the library that sound like something
        else. A source that YouTube has nothing for is left out, unless it is the last one."""
        music = self._music()
        songs: dict[str, YtmRadioSong] = {}
        ranks: dict[str, dict[str, int]] = {}
        for source in list(state.sources):
            try:
                page = (
                    music.radio(source.youtube_id) if source.next is None else music.radio_page(source.next)
                )
            except YtMusicError as exc:
                if exc.code == "ytmusic_rate_limited" or len(state.sources) == 1:
                    raise
                logger.info("No suggestions for %s: %s", source.youtube_id, exc.detail)
                state.sources.remove(source)
                continue
            ranks[source.youtube_id] = {}
            for rank, song in enumerate(page.songs, start=source.count):
                video_id = song.track.youtube_id or ""
                songs.setdefault(video_id, song)
                ranks[source.youtube_id].setdefault(video_id, rank)
            source.next = page.next
            source.count += len(page.songs)
        opinions = Opinions(state.entries)
        weights = {
            source.youtube_id: source.weight * opinions.of_source(source.youtube_id)
            for source in state.sources
        }
        entries = self._entries(db, user_id, [songs[video_id] for video_id in fuse(ranks, weights)])
        for entry in entries:
            entry.sources = [source for source, videos in ranks.items() if entry.youtube_id in videos]
        unfit = fitting.unfit if fitting is not None else frozenset()
        return [entry for entry in entries if entry.track_id not in unfit]

    def _drop_waiting(self, db: Session, radio: RunningRadio) -> None:
        """Before other songs come: only what has played stays. What is in the queue already goes when the
        first of the others is loaded, so that there is no silence."""
        self._forget_queued(db, radio)
        session = self._player.session(db, radio.user_id)
        is_current = _is_current(radio, session)
        coming = _coming(session) if is_current else set()
        kept = []
        for entry in radio.state.entries:
            in_queue = entry.queued and is_current
            if entry.result is None and entry.state != "failed":
                if entry.state == "loading" or (in_queue and entry.track_id in coming):
                    entry.stale = True
                elif not in_queue:
                    continue
            kept.append(entry)
        radio.state.entries = kept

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
        self, db: Session, user_id: int, seed: RadioSeed, fitting: Companions | None, *, sound_only: bool
    ) -> list[RadioEntry]:
        """What the library has instead: songs that sound alike, or else songs of the artist and liked
        ones."""
        track = db.get(Track, seed.track_id)
        ids = self._sound.similar(db, user_id, track, 100) if track is not None else None
        if fitting is not None:
            ids = list(dict.fromkeys([*fitting.tracks, *(ids or [])]))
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
        if self._take_from_queue(radio, session):
            self._save(db, radio)
            db.commit()
        old = self._look_at_stale(radio, session)
        entries = [entry for entry in radio.state.entries if not entry.stale]
        upcoming = len(session.queue) - session.index - 1 - len(old)
        can_load = _is_listening(radio, session) and self.clock() >= radio.load_after
        step = plan(entries, upcoming, self._last_artist(db, radio, session, old), can_load)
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
        _sort_as_played(radio.state, step.append)
        if new_ids:
            radio.state.entries = [e for e in radio.state.entries if not (e.stale and e.track_id in old)]
        self._save(db, radio)
        db.commit()
        if loading:
            self._wake_worker()
        if new_ids:
            self._player.extend_context(db, session, new_ids, old)

    def _look_at_stale(self, radio: RunningRadio, session: PlayerSession) -> set[int]:
        """The tracks in the queue that new songs shall replace. Those that play in the meantime count as
        songs of the radio again, and those that left the queue in another way are gone."""
        coming, queue = _coming(session), set(session.queue)
        state = radio.state
        state.entries = [e for e in state.entries if not (e.stale and e.queued and e.track_id not in queue)]
        for entry in state.entries:
            if entry.stale and entry.queued and entry.track_id not in coming:
                entry.stale = False
        return {e.track_id for e in radio.state.entries if e.stale and e.queued and e.track_id is not None}

    def _take_from_queue(self, radio: RunningRadio, session: PlayerSession) -> bool:
        """An app that goes on with a radio puts what is there into the queue itself."""
        by_track = {
            entry.track_id: entry
            for entry in radio.state.entries
            if entry.track_id is not None and entry.state in ("waiting", "ready") and not entry.queued
        }
        found = [by_track[track_id] for track_id in dict.fromkeys(session.queue) if track_id in by_track]
        for entry in found:
            entry.state, entry.queued = "ready", True
        _sort_as_played(radio.state, found)
        return bool(found)

    def _last_artist(
        self, db: Session, radio: RunningRadio, session: PlayerSession, old: Collection[int]
    ) -> str | None:
        """Of the end of the queue, without the songs that will be replaced."""
        played = max(0, session.index + 1)
        queue = [*session.queue[:played], *(id_ for id_ in session.queue[played:] if id_ not in old)]
        if not queue:
            return None
        last = queue[-1]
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
        until = self.now() + KEEP_FOR
        track = self._new_track(db, user_id, entry, private_to=user_id, temporary_until=until)
        job = ImportJob(
            user_id=user_id,
            url=RADIO_JOB_URL,
            type="video",
            title=entry.title,
            status="queued",
            private=True,
            created_at=self.now(),
        )
        _add_items(db, job, [(entry, track)])
        catalog.reindex_tracks(db, [track.id])
        entry.state, entry.track_id = "loading", track.id
        return True

    def _new_track(
        self,
        db: Session,
        user_id: int,
        entry: RadioEntry,
        *,
        private_to: int | None,
        temporary_until: datetime | None = None,
    ) -> Track:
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
            private_to=private_to,
            temporary_until=temporary_until,
        )
        db.add(track)
        db.flush()
        return track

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
            if entry.stale:
                # Something else is wanted meanwhile.
                entry.state, entry.track_id = "failed", None
                continue
            if track.status == "ready":
                entry.state = "ready"
                if track.temporary_until is None:
                    # Kept while it was loading, which the worker did not notice.
                    publish_after_commit(db, track_event(track))
                if radio.state.notice in ("youtube_blocked", "youtube_unavailable"):
                    radio.state.notice = None
                continue
            entry.state, entry.track_id = "failed", None
            if track.error_code in BLOCK_CODES:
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
        next, what a radio began with, what is loading, liked or in a playlist."""
        session = self._player.session(db, user_id)
        needed = {*session.queue, *(session.original_queue or []), *self.radios.get(user_id, {})}
        radio = self._playing(user_id)
        if radio is not None:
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
        ids = [track.id for track in tracks]
        self._delete_jobs(db, ids)
        # SQLite gives the id to another song some day, and that must not show up in an old radio.
        for user_id in {track.private_to for track in tracks if track.private_to is not None}:
            for radio in self.radios.get(user_id, {}).values():
                gone = [entry for entry in radio.state.entries if entry.track_id in ids]
                for entry in gone:
                    entry.track_id = None
                    if not entry.queued:
                        entry.state, entry.known = "waiting", False
                if gone:
                    self._save(db, radio)
        catalog.delete_tracks(db, self._settings, tracks)
        db.flush()

    def _delete_jobs(self, db: Session, track_ids: Sequence[int]) -> None:
        jobs = select(ImportJobItem.job_id).where(ImportJobItem.track_id.in_(track_ids))
        db.execute(delete(ImportJob).where(ImportJob.url == RADIO_JOB_URL, ImportJob.id.in_(jobs)))

    def _forget_queued(self, db: Session, radio: RunningRadio) -> None:
        """Another radio begins: what the worker has not begun yet is not loaded any more."""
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
        key = (radio.user_id, radio.state.seed.track_id)
        row = db.get(Radio, key)
        if row is None:
            db.add(Radio(user_id=key[0], seed_track_id=key[1], state=state, updated_at=utcnow()))
        else:
            row.state = state
            row.updated_at = utcnow()
        publish_after_commit(db, changed("radio", radio.user_id))


def _add_items(db: Session, job: ImportJob, songs: Sequence[tuple[RadioEntry, Track]]) -> None:
    """Saves a new job that loads the songs."""
    db.add(job)
    db.flush()
    for position, (entry, track) in enumerate(songs):
        db.add(
            ImportJobItem(
                job_id=job.id,
                position=position,
                youtube_id=entry.youtube_id,
                title=entry.title,
                track_id=track.id,
                status="queued",
            )
        )
    db.flush()
    refresh_job(job)


def _is_shown(entry: RadioEntry, there: Collection[int]) -> bool:
    """Not what failed, what was deleted after it was played, and what will be replaced."""
    return (
        entry.state != "failed"
        and not entry.stale
        and not (entry.queued and (entry.track_id is None or entry.track_id not in there))
    )


def _next_place(entries: Sequence[RadioEntry]) -> int:
    return max((entry.place for entry in entries), default=0) + 1


def _coming(session: PlayerSession) -> set[int]:
    """What follows the current song and was not queued by the user."""
    queued = set(session.queued)
    start = session.index + 1
    return {id_ for at, id_ in enumerate(session.queue[start:], start=start) if at not in queued}


def _sources(state: RadioState, fitting: Companions | None) -> list[RadioSource]:
    """Whose radios are asked for: the first song, songs of the library that go with it, and what the user
    heard last. Those that suggested mostly what was skipped are left out."""
    opinions = Opinions(state.entries)
    seed = state.seed
    is_strong = seed.official and state.mood == "same"
    companions = [
        video
        for video in (fitting.videos if fitting is not None else [])
        if opinions.of_source(video) >= DISLIKED
    ]
    heard = [
        entry.youtube_id
        for entry in state.entries
        # Without a source it is a song of the library, whose id can be made up.
        if entry.result == "heard" and entry.sources and entry.place >= state.mood_place
    ]
    weights: dict[str, float] = {}
    if seed.youtube_id is not None:
        weights[seed.youtube_id] = SEED_WEIGHT if is_strong else WEAK_SEED_WEIGHT
    for video in [*companions[:MAX_COMPANIONS], *heard[-MAX_HEARD:]]:
        weights.setdefault(video, OTHER_WEIGHT)
    # After the user went another way everything begins anew, because every request brings other songs.
    known = {} if state.renewing else {source.youtube_id: source for source in state.sources}
    return [
        source.model_copy(update={"weight": weight})
        if (source := known.get(video)) is not None
        else RadioSource(youtube_id=video, weight=weight)
        for video, weight in weights.items()
    ]


def _is_makeshift(state: RadioState, entries: Sequence[RadioEntry]) -> bool:
    """YouTube did not answer, and all that waits are songs of the library instead."""
    return state.notice in ("youtube_blocked", "youtube_unavailable") and not any(
        entry.state == "waiting" and entry.track_id is None for entry in entries
    )


def _sort_as_played(state: RadioState, added: Sequence[RadioEntry]) -> None:
    """The songs just handed over stand after those before them and before all that wait: a song that is there
    already may overtake the others."""
    new = [entry for entry in added if entry.queued]
    news = {id(entry) for entry in new}
    old = [entry for entry in state.entries if id(entry) not in news]
    played = [entry for entry in old if entry.queued]
    state.entries = [*played, *new, *(entry for entry in old if not entry.queued)]


def _is_current(radio: RunningRadio, session: PlayerSession) -> bool:
    """The queue of the user is the one of this radio."""
    return session.context.get("type") == "radio" and session.context.get("id") == radio.state.seed.track_id


def _is_listening(radio: RunningRadio, session: PlayerSession) -> bool:
    """Nothing more is loaded for somebody who paused or plays something else."""
    waiting = session.ran_dry and session.active is not None
    return _is_current(radio, session) and (session.is_playing or waiting)
