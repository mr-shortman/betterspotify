"""Parties: several users, and guests without an account, share one queue.

The music of a party plays on the clock of the server: `start_at` is the moment at which position 0 of the
current track is heard. The server changes the tracks. Every speaker follows this timeline and none of them is
in charge, so a phone may go to sleep or leave at any time.

`PartyHub` is a part of `player.PlayerHub` and shares its lock. The sessions of the users stay as they are:
joining pauses the own one, and it is there again after leaving. A user is in one party at most.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import random
import secrets
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from homejam import media, paths
from homejam.config import Settings
from homejam.errors import AppError
from homejam.events import Event, changed
from homejam.models import Party as PartyRow
from homejam.models import PlayHistory, Track, User, UserOutput, utcnow
from homejam.outputs import crossfade_ms
from homejam.party_speakers import PartySpeakers
from homejam.shuffle import spread

if TYPE_CHECKING:
    from homejam.player import PlayerHub, PlayerSession

logger = logging.getLogger(__name__)

# Between a command and its sound, so that every speaker has loaded the track and starts at the same time.
START_LEAD_S = 0.6
# A speaker that is not reachable for this long leaves the party.
SPEAKER_GONE_S = 45
# A party in which nothing plays and nobody does anything ends.
IDLE_END_S = 12 * 3600
SAVE_EVERY_S = 10
# Length of `frontend/src/party/tick.m4a`: ticking that nobody ends stops by itself.
CALIBRATION_S = 180
# After a longer interruption of the server the music does not go on by itself.
RESUME_WITHIN_S = 120
MAX_UPCOMING = 1000
# Played entries that can be reached with "previous" and play again with repeat.
KEPT_PLAYED = 1000
# A crossfade shorter than this, for example after a seek, is none; the same as in `player/engine.ts`.
MIN_FADE_MS = 300
MAX_GUESTS = 100
MAX_GUEST_ENTRIES = 5
MAX_GUEST_NAME = 30
# "Previous" goes back to the beginning of the track first.
RESTART_AFTER_MS = 3000
MIN_PLAY_MS = 30_000
# For a track nobody could measure.
UNKNOWN_DURATION_MS = 600_000

SpeakerKind = Literal["client", "output"]
ClearPart = Literal["all", "queued", "context"]
RepeatMode = Literal["off", "all", "one"]


def measured_ms(settings: Settings, track: Track) -> int | None:
    """The exact length of the file: `duration_s` is rounded, and the next track has to begin in time."""
    if track.file_path is None:
        return None
    try:
        return media.duration_ms(paths.absolute(settings, track.file_path))
    except media.MediaError:
        logger.warning("Length of track %s could not be measured", track.id)
        return None


@dataclass
class Entry:
    id: int
    track_id: int
    # {"kind": "user" | "guest", "id", "name"}; None: it came with the queue of the host.
    added_by: dict[str, Any] | None = None
    # Where it stood before the queue was shuffled; None: it came later.
    place: int | None = None


@dataclass
class Guest:
    id: int
    name: str | None


@dataclass
class Speaker:
    kind: SpeakerKind
    id: str
    # Who switched it on.
    user_id: int
    name: str
    type: str
    missing_since: float | None = None


@dataclass
class Party:
    id: str
    host_id: int
    # User id and name, in the order in which they joined.
    members: dict[int, str]
    invited: dict[int, str] = field(default_factory=dict)
    # By the hash of their cookie.
    guests: dict[str, Guest] = field(default_factory=dict)
    # Part of the address for guests; None: the party is internal.
    link: str | None = None
    queue: list[Entry] = field(default_factory=list)
    index: int = -1
    is_playing: bool = False
    # Everything has played; the next song that is added starts at once.
    waiting: bool = False
    position_ms: float = 0
    start_at: float = 0.0
    # The moment of the last common start.
    sounds_at: float = 0.0
    duration_ms: int = UNKNOWN_DURATION_MS
    shuffle: bool = False
    repeat: RepeatMode = "off"
    crossfade_s: int = 0
    # What follows by itself, and how long before the end of the current track it begins. `PartyHub._plan`
    # sets both; the speakers know them in advance, because nobody can fade or go on without a gap afterwards.
    next_entry_id: int | None = None
    overlap_ms: float = 0
    planned_for: tuple[Any, ...] | None = None
    speakers: list[Speaker] = field(default_factory=list)
    # The devices tick together from this moment on, so that people can match them by ear; the music waits.
    calibration_at: float | None = None
    # The music played before the calibration and goes on after it.
    resume: bool = False
    queue_revision: int = 0
    # Changes when the timeline is moved on purpose, not when one track follows the other.
    line: int = 0
    next_id: int = 1
    last_action_at: float = 0.0
    saved_at: float = 0.0
    ticked_at: float = 0.0
    heard_ms: float = 0
    counted: bool = False

    @property
    def current(self) -> Entry | None:
        return self.queue[self.index] if 0 <= self.index < len(self.queue) else None

    def raw_position(self, now: float) -> float:
        """Negative until the common start."""
        return (now - self.start_at) * 1000 if self.is_playing else self.position_ms

    def position(self, now: float) -> int:
        return round(min(max(0.0, self.raw_position(now)), self.duration_ms))

    @property
    def ends_at(self) -> float:
        """When the next track begins, while the party plays."""
        return self.start_at + (self.duration_ms - self.overlap_ms) / 1000

    def new_id(self) -> int:
        self.next_id += 1
        return self.next_id - 1

    def find(self, entry_id: int) -> int | None:
        return next((i for i, entry in enumerate(self.queue) if entry.id == entry_id), None)

    @property
    def added_end(self) -> int:
        """The position after the songs of the participants that come next."""
        end = self.index + 1
        while end < len(self.queue) and self.queue[end].added_by is not None:
            end += 1
        return end


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class PartyHub:
    def __init__(self, hub: PlayerHub) -> None:
        self.hub = hub
        self.parties: dict[str, Party] = {}
        self.speakers = PartySpeakers(self)
        # Exact length of the audio; replaced by the app, tests do without files.
        self.measure: Callable[[Track], int | None] = lambda _track: None
        self._durations: dict[str, int] = {}
        # Counts what a user can see, like `PlayerSession.seq`.
        self._seq: defaultdict[int, int] = defaultdict(int)

    # --- lifecycle ---------------------------------------------------------------------------------

    def load(self, db: Session) -> None:
        """Parties go on after a restart: their speakers have played on meanwhile."""
        now = self.hub.clock()
        for row in db.scalars(select(PartyRow)).all():
            try:
                party = _restored(row.id, row.state)
            except (KeyError, TypeError, ValueError):
                logger.warning("Party %s could not be restored", row.id)
                db.delete(row)
                continue
            names = _usernames(db, [*party.members, *party.invited])
            party.members = {user_id: names[user_id] for user_id in party.members if user_id in names}
            party.invited = {user_id: names[user_id] for user_id in party.invited if user_id in names}
            if not party.members:
                db.delete(row)
                continue
            if party.host_id not in party.members:
                party.host_id = next(iter(party.members))
            self.parties[party.id] = party
            party.last_action_at = party.ticked_at = party.saved_at = now
            away_s = (utcnow() - row.updated_at).total_seconds()
            saved_ms = party.position_ms
            if party.is_playing:
                party.is_playing = 0 <= away_s <= RESUME_WITHIN_S
                party.start_at = now - party.position_ms / 1000 - max(0.0, away_s)
            self._remove_tracks(db, party, self._gone(db, party))
            for speaker in list(party.speakers):
                speaker.missing_since = now
                if speaker.kind == "output":
                    if int(speaker.id) in self.hub.outputs.items:
                        self.speakers.take(db, party, int(speaker.id))
                    else:
                        party.speakers.remove(speaker)
            self._plan(db, party, saved_ms)

    def _gone(self, db: Session, party: Party) -> set[int]:
        wanted = {entry.track_id for entry in party.queue}
        shared = select(Track.id).where(Track.id.in_(wanted), Track.private_to.is_(None))
        return wanted - set(db.scalars(shared))

    async def run(self) -> None:
        while True:
            await asyncio.sleep(self._pause_s())
            if not self.parties:
                continue
            try:
                await asyncio.to_thread(self.tick)
            except Exception:
                logger.exception("Party tick failed")

    def _pause_s(self) -> float:
        """Until the next track change, at most a second."""
        now = self.hub.clock()
        ends = [party.ends_at - now for party in list(self.parties.values()) if party.is_playing]
        return min(1.0, max(0.02, min(ends, default=1.0)))

    def tick(self) -> None:
        with self.hub.lock, self.hub.session_factory() as db:
            now = self.hub.clock()
            for party in list(self.parties.values()):
                changed_now = self._check_speakers(party, now)
                self._count(db, party, now)
                while party.is_playing and now >= party.ends_at:
                    # Exactly one after the other, no matter when this runs.
                    self._advance(db, party, party.ends_at)
                    self._plan(db, party, 0)
                    changed_now = True
                if party.calibration_at is not None and now >= party.calibration_at + CALIBRATION_S:
                    self._end_calibration(party)
                    changed_now = True
                if party.is_playing:
                    party.last_action_at = now
                elif now - party.last_action_at >= IDLE_END_S:
                    self._end(db, party)
                    continue
                if changed_now:
                    self._commit(db, party)
                elif party.is_playing and now - party.saved_at >= SAVE_EVERY_S:
                    self._save(db, party)
                    db.commit()

    def _check_speakers(self, party: Party, now: float) -> bool:
        gone = []
        for speaker in party.speakers:
            if self._is_online(speaker, now):
                speaker.missing_since = None
            elif speaker.missing_since is None:
                speaker.missing_since = now
            elif now - speaker.missing_since >= SPEAKER_GONE_S:
                gone.append(speaker)
        for speaker in gone:
            self._remove_speaker(party, speaker)
        return bool(gone)

    def _is_online(self, speaker: Speaker, now: float) -> bool:
        if speaker.kind == "output":
            return self.hub.outputs.is_online(int(speaker.id))
        client = self.hub.clients.get((speaker.user_id, speaker.id))
        return client is not None and client.awake(now)

    def _count(self, db: Session, party: Party, now: float) -> None:
        """A play counts for everybody in the party, also for those whose own device is silent."""
        step_ms = min(now - party.ticked_at, 5.0) * 1000
        party.ticked_at = now
        current = party.current
        if not party.is_playing or current is None or party.counted:
            return
        party.heard_ms += min(step_ms, max(0.0, party.raw_position(now)))
        if party.heard_ms < min(MIN_PLAY_MS, party.duration_ms / 2):
            return
        party.counted = True
        for user_id in party.members:
            db.add(
                PlayHistory(
                    user_id=user_id,
                    track_id=current.track_id,
                    played_at=utcnow(),
                    played_ms=round(party.heard_ms),
                )
            )
        db.commit()
        for user_id in party.members:
            self.hub.bus.publish(changed("history", user_id))

    # --- timeline ------------------------------------------------------------------------------------

    def duration_ms(self, db: Session, track_id: int) -> int:
        track = db.get(Track, track_id)
        if track is None:
            return UNKNOWN_DURATION_MS
        known = self._durations.get(track.youtube_id)
        if known is None:
            known = self.measure(track) or (track.duration_s or 0) * 1000 or UNKNOWN_DURATION_MS
            self._durations[track.youtube_id] = known
        return known

    def _next_index(self, db: Session, party: Party, automatic: bool = False) -> int | None:
        """`automatic`: the track ended. Only then "repeat one" counts, a button goes on to the next track."""
        order = [*range(party.index + 1, len(party.queue))]
        if party.repeat == "all":
            order += range(party.index + 1)
        elif party.repeat == "one" and automatic and party.current is not None:
            order.insert(0, party.index)
        for index in order:
            track = db.get(Track, party.queue[index].track_id)
            if track is not None and track.status == "ready" and track.private_to is None:
                return index
        return None

    def _plan(self, db: Session, party: Party, position_ms: float | None = None) -> None:
        """Fixes what comes after the current track and how long the two overlap. It stays that way until
        something changes, because the speakers count on it. `position_ms`: where that is, else now."""
        current = party.current
        index = self._next_index(db, party, automatic=True)
        following = party.queue[index] if index is not None else None
        # Not every speaker of a bridge can fade: alone they play every track to its end.
        crossfade_s = party.crossfade_s if self._fades(party) else 0
        key = (current and current.id, following and following.id, party.line, crossfade_s, party.duration_ms)
        if key == party.planned_for:
            return
        party.planned_for = key
        party.next_entry_id = following.id if following is not None else None
        party.overlap_ms = 0
        if current is None or following is None or following.track_id == current.track_id or crossfade_s == 0:
            return
        # The same length as `crossfadeMs` in `player/crossfade.ts`, at most what is left of the track.
        shorter = min(party.duration_ms, self.duration_ms(db, following.track_id))
        if position_ms is None:
            # Not before the common start, or the fade would begin while everybody still loads.
            position_ms = max(0.0, party.raw_position(max(self.hub.clock(), party.sounds_at)))
        left = party.duration_ms - position_ms
        length = min(crossfade_ms(crossfade_s, shorter, None), left)
        party.overlap_ms = length if length >= MIN_FADE_MS else 0

    def _fades(self, party: Party) -> bool:
        items = self.hub.outputs.items
        outputs = [items.get(int(speaker.id)) for speaker in party.speakers if speaker.kind == "output"]
        return _has_page(party) or any(item is not None and item.fades for item in outputs)

    def _go_round(self, party: Party, index: int) -> int:
        """The queue begins again at `index`; returns the new index. What was added has played and is dropped,
        unless there is nothing else. The same as `beginAgain` in `player/queue.ts`."""
        if index >= party.index or all(entry.added_by is not None for entry in party.queue):
            return index
        target = party.queue[index]
        kept = [entry for entry in party.queue if entry.added_by is None or entry is target]
        if len(kept) == len(party.queue):
            return index
        party.queue = kept
        party.queue_revision += 1
        return next(i for i, entry in enumerate(kept) if entry is target)

    def _enter(self, db: Session, party: Party, index: int, start_at: float, position_ms: float = 0) -> None:
        """`start_at` counts while the party plays, otherwise `position_ms`."""
        party.index = index
        party.position_ms = position_ms
        party.start_at = start_at
        party.waiting = False
        party.heard_ms = 0
        party.counted = False
        party.duration_ms = self.duration_ms(db, party.queue[index].track_id)
        played = index - KEPT_PLAYED
        if played > 0:
            del party.queue[:played]
            party.index -= played
            party.queue_revision += 1

    def _advance(self, db: Session, party: Party, start_at: float) -> None:
        index = self._next_index(db, party, automatic=True)
        if index is not None:
            if index == party.index:
                party.line += 1  # The same entry again is no other one for a speaker of a bridge.
            self._enter(db, party, self._go_round(party, index), start_at)
            return
        party.is_playing = False
        party.waiting = True
        party.position_ms = party.duration_ms

    def _start(self, party: Party, position_ms: float) -> None:
        """All speakers begin at the same moment, a little later."""
        party.is_playing = True
        party.calibration_at = None
        party.resume = False
        party.waiting = False
        party.sounds_at = self.hub.clock() + START_LEAD_S
        party.start_at = party.sounds_at - position_ms / 1000
        party.line += 1

    def _stop(self, party: Party) -> None:
        party.position_ms = party.position(self.hub.clock())
        party.is_playing = False

    def _calibrate(self, party: Party) -> None:
        if party.calibration_at is not None:
            return
        if not _has_page(party):
            raise AppError(409, "no_party_speaker", "Switch on a speaker first")
        party.resume = party.is_playing
        if party.is_playing:
            self._stop(party)
        party.calibration_at = self.hub.clock() + START_LEAD_S

    def _end_calibration(self, party: Party) -> None:
        resume = party.resume and bool(party.speakers) and party.current is not None
        party.calibration_at = None
        party.resume = False
        if resume:
            self._start(party, party.position_ms)

    def _jump(self, db: Session, party: Party, index: int) -> None:
        self._enter(db, party, index, 0)
        party.line += 1
        if party.speakers:
            self._start(party, 0)
        else:
            party.is_playing = False

    # --- what users see --------------------------------------------------------------------------------

    def of_user(self, user_id: int) -> Party | None:
        return next((party for party in self.parties.values() if user_id in party.members), None)

    def seq(self, user_id: int) -> int:
        return self._seq[user_id]

    def view(self, user_id: int) -> dict[str, Any]:
        party = self.of_user(user_id)
        return {
            "epoch": self.hub.epoch,
            "seq": self._seq[user_id],
            "party": self._party_out(party) if party is not None else None,
            "invitations": [
                {
                    "party_id": other.id,
                    "host": {"id": other.host_id, "username": other.members[other.host_id]},
                    "member_count": len(other.members),
                }
                for other in self.parties.values()
                if user_id in other.invited
            ],
        }

    def _party_out(self, party: Party) -> dict[str, Any]:
        now = self.hub.clock()
        current = party.current
        return {
            "id": party.id,
            "host": {"id": party.host_id, "username": party.members[party.host_id]},
            "link": party.link,
            "members": [{"id": user_id, "username": name} for user_id, name in party.members.items()],
            "invited": [{"id": user_id, "username": name} for user_id, name in party.invited.items()],
            "guests": [{"id": guest.id, "name": guest.name} for guest in party.guests.values()],
            "queue_revision": party.queue_revision,
            "entry_id": current.id if current is not None else None,
            "track_id": current.track_id if current is not None else None,
            "next_entry_id": party.next_entry_id,
            "is_playing": party.is_playing,
            "position_ms": party.position(now),
            "start_at_ms": party.start_at * 1000 if party.is_playing else None,
            "now_ms": now * 1000,
            "calibration_at_ms": party.calibration_at * 1000 if party.calibration_at is not None else None,
            "duration_ms": party.duration_ms if current is not None else None,
            "overlap_ms": party.overlap_ms,
            "shuffle": party.shuffle,
            "repeat": party.repeat,
            "crossfade_s": party.crossfade_s,
            "speakers": [self._speaker_out(speaker) for speaker in party.speakers],
        }

    def _speaker_out(self, speaker: Speaker) -> dict[str, Any]:
        volume: float | None = None
        if speaker.kind == "output":
            item = self.hub.outputs.items.get(int(speaker.id))
            if item is not None:
                volume = item.volume
                speaker.name = item.name
        else:
            client = self.hub.clients.get((speaker.user_id, speaker.id))
            if client is not None:
                volume = client.volume
                speaker.name = client.name
        return {
            "kind": speaker.kind,
            "id": speaker.id,
            "user_id": speaker.user_id,
            "name": speaker.name,
            "type": speaker.type,
            "volume": volume,
        }

    def _publish(self, user_ids: list[int]) -> None:
        for user_id in user_ids:
            self._seq[user_id] += 1
            self.hub.bus.publish(Event("party", self.view(user_id), user_id=user_id, private=True))

    def _save(self, db: Session, party: Party) -> None:
        now = self.hub.clock()
        party.saved_at = now
        state = _stored(party, now)
        row = db.get(PartyRow, party.id)
        if row is None:
            db.add(PartyRow(id=party.id, state=state, updated_at=utcnow()))
        else:
            row.state = state
            row.updated_at = utcnow()

    def _commit(self, db: Session, party: Party, others: tuple[int, ...] = ()) -> None:
        """Something changed: the speakers, the database and everybody who sees the party follow."""
        if party.calibration_at is not None and not _has_page(party):
            self._end_calibration(party)
        if party.is_playing and not party.speakers:
            self._stop(party)
        self._plan(db, party)
        self.speakers.drive(db, party)
        self._save(db, party)
        db.commit()
        self._publish([*party.members, *party.invited, *others])

    def _end(self, db: Session, party: Party) -> None:
        for speaker in list(party.speakers):
            self._remove_speaker(party, speaker)
        del self.parties[party.id]
        row = db.get(PartyRow, party.id)
        if row is not None:
            db.delete(row)
        db.commit()
        self._publish([*party.members, *party.invited])

    # --- starting, joining, leaving -------------------------------------------------------------------

    def _mine(self, user_id: int) -> Party:
        party = self.of_user(user_id)
        if party is None:
            raise AppError(409, "not_in_party", "You are not in a party")
        return party

    def _hosted(self, user_id: int) -> Party:
        party = self._mine(user_id)
        if party.host_id != user_id:
            raise AppError(403, "forbidden", "Only the host can do this")
        return party

    def _require_free(self, user_id: int) -> None:
        if self.of_user(user_id) is not None:
            raise AppError(409, "already_in_party", "You are already in a party")

    def start(self, user: User, public: bool) -> dict[str, Any]:
        """A party with the queue of the user; what plays now goes on where it plays."""
        with self.hub.lock, self.hub.session_factory() as db:
            self._require_free(user.id)
            now = self.hub.clock()
            session = self.hub.session(db, user.id)
            party = Party(id=secrets.token_hex(8), host_id=user.id, members={user.id: user.username})
            party.link = secrets.token_urlsafe(16) if public else None
            party.last_action_at = party.ticked_at = now
            at = self._take_queue(db, party, session, _user_ref(user))
            party.shuffle = session.shuffle
            party.repeat = cast(RepeatMode, session.repeat)
            party.crossfade_s = user.crossfade_s
            position_ms = session.position(now)
            same_track = bool(party.queue) and party.queue[at].track_id == session.track_id
            playing = session.is_playing and same_track
            target = session.active
            self.hub.drop_active(db, session, None)
            self.parties[party.id] = party
            if party.queue:
                self._enter(db, party, at, now - position_ms / 1000, position_ms if same_track else 0)
            if target is not None and playing:
                self._add_speaker(db, party, user.id, target.kind, target.id, quiet=True)
                party.is_playing = bool(party.speakers)
            self._commit(db, party)
            return self.view(user.id)

    def _take_queue(self, db: Session, party: Party, session: PlayerSession, host: dict[str, Any]) -> int:
        """The queue of the host without private songs. What has played is there for "previous" and repeat.
        Returns the position of the current track."""
        shared = set(
            db.scalars(select(Track.id).where(Track.id.in_(set(session.queue)), Track.private_to.is_(None)))
        )
        queued = set(session.queued)
        places: defaultdict[int, list[int]] = defaultdict(list)
        for place, track_id in enumerate(session.original_queue or []):
            places[track_id].append(place)
        at: int | None = None
        for position, track_id in enumerate(session.queue):
            played = position < session.index
            if track_id not in shared or (played and position in queued):
                continue
            entry = Entry(party.new_id(), track_id, host if position in queued else None)
            if entry.added_by is None and places[track_id]:
                entry.place = places[track_id].pop(0)
            if not played and at is None:
                at = len(party.queue)
            party.queue.append(entry)
        if at is None:
            party.queue = []
        return at or 0

    def _join(self, db: Session, party: Party, user: User) -> dict[str, Any]:
        if self.of_user(user.id) is party:
            return self.view(user.id)
        self._require_free(user.id)
        self.hub.drop_active(db, self.hub.session(db, user.id), None)
        party.invited.pop(user.id, None)
        party.members[user.id] = user.username
        party.last_action_at = self.hub.clock()
        self._commit(db, party)
        return self.view(user.id)

    def join(self, user: User, party_id: str) -> dict[str, Any]:
        with self.hub.lock, self.hub.session_factory() as db:
            party = self.parties.get(party_id)
            if party is None or (user.id not in party.invited and user.id not in party.members):
                raise AppError(404, "party_not_found", "Party not found")
            return self._join(db, party, user)

    def join_by_link(self, user: User, link: str) -> dict[str, Any]:
        with self.hub.lock, self.hub.session_factory() as db:
            return self._join(db, self._by_link(link), user)

    def decline(self, user_id: int, party_id: str) -> dict[str, Any]:
        with self.hub.lock, self.hub.session_factory() as db:
            party = self.parties.get(party_id)
            if party is not None and party.invited.pop(user_id, None) is not None:
                self._commit(db, party, (user_id,))
            return self.view(user_id)

    def leave(self, user_id: int) -> dict[str, Any]:
        with self.hub.lock, self.hub.session_factory() as db:
            party = self.of_user(user_id)
            if party is not None:
                self._remove_member(db, party, user_id)
            return self.view(user_id)

    def _remove_member(self, db: Session, party: Party, user_id: int) -> None:
        if len(party.members) == 1:
            self._end(db, party)
            return
        del party.members[user_id]
        for speaker in [s for s in party.speakers if s.user_id == user_id]:
            self._remove_speaker(party, speaker)
        if party.host_id == user_id:
            party.host_id = next(iter(party.members))
        self._commit(db, party, (user_id,))

    def end(self, user_id: int) -> dict[str, Any]:
        with self.hub.lock, self.hub.session_factory() as db:
            self._end(db, self._hosted(user_id))
            return self.view(user_id)

    def invite(self, user_id: int, invited_ids: list[int]) -> dict[str, Any]:
        with self.hub.lock, self.hub.session_factory() as db:
            party = self._mine(user_id)
            for invited_id, name in _usernames(db, invited_ids).items():
                if invited_id not in party.members:
                    party.invited[invited_id] = name
            party.last_action_at = self.hub.clock()
            self._commit(db, party)
            return self.view(user_id)

    def remove_user(self, user_id: int, removed_id: int) -> dict[str, Any]:
        """The host sends somebody away or takes back an invitation."""
        with self.hub.lock, self.hub.session_factory() as db:
            party = self._hosted(user_id)
            if party.invited.pop(removed_id, None) is not None:
                self._commit(db, party, (removed_id,))
            elif removed_id in party.members and removed_id != user_id:
                self._remove_member(db, party, removed_id)
            return self.view(user_id)

    def remove_guest(self, user_id: int, guest_id: int) -> dict[str, Any]:
        with self.hub.lock, self.hub.session_factory() as db:
            party = self._hosted(user_id)
            party.guests = {key: guest for key, guest in party.guests.items() if guest.id != guest_id}
            self._commit(db, party)
            return self.view(user_id)

    def set_public(self, user_id: int, public: bool, renew: bool) -> dict[str, Any]:
        """`renew` replaces the link; the guests who are there stay. An internal party has no guests."""
        with self.hub.lock, self.hub.session_factory() as db:
            party = self._hosted(user_id)
            if not public:
                party.link = None
                party.guests = {}
            elif party.link is None or renew:
                party.link = secrets.token_urlsafe(16)
            self._commit(db, party)
            return self.view(user_id)

    # --- speakers -------------------------------------------------------------------------------------

    def _speaker(self, party: Party, kind: str, speaker_id: str) -> Speaker | None:
        return next((s for s in party.speakers if (s.kind, s.id) == (kind, speaker_id)), None)

    def _add_speaker(
        self, db: Session, party: Party, user_id: int, kind: SpeakerKind, speaker_id: str, quiet: bool = False
    ) -> None:
        """`quiet`: a device that cannot take part is left out instead of refused."""
        if self._speaker(party, kind, speaker_id) is not None:
            return
        error: AppError | None = None
        name, device_type = "", ""
        if kind == "client":
            client = self.hub.clients.get((user_id, speaker_id))
            if client is None:
                error = AppError(404, "device_not_found", "Device not found")
            elif not client.party:
                error = AppError(409, "device_not_supported", "This device cannot play a party")
            elif not client.awake(self.hub.clock()):
                error = AppError(409, "device_offline", "Device is not reachable")
            else:
                name, device_type = client.name, client.type
        else:
            known = speaker_id.isdecimal() and db.get(UserOutput, (user_id, int(speaker_id))) is not None
            item = self.hub.outputs.items.get(int(speaker_id)) if known else None
            if item is None:
                error = AppError(404, "device_not_found", "Device not found")
            elif not item.online:
                error = AppError(409, "device_offline", "Device is not reachable")
            else:
                self.speakers.take(db, party, item.id)
                name, device_type = item.name, "player" if item.kind == "local" else item.kind
        if error is not None:
            if quiet:
                return
            raise error
        party.speakers.append(Speaker(kind, speaker_id, user_id, name, device_type))

    def _remove_speaker(self, party: Party, speaker: Speaker) -> None:
        party.speakers.remove(speaker)
        if speaker.kind == "output":
            self.speakers.release(int(speaker.id))

    def set_speaker(self, user_id: int, kind: SpeakerKind, speaker_id: str, on: bool) -> dict[str, Any]:
        """Own devices, and outputs that the user has in the account."""
        with self.hub.lock, self.hub.session_factory() as db:
            party = self._mine(user_id)
            if on:
                self._add_speaker(db, party, user_id, kind, speaker_id)
            else:
                speaker = self._speaker(party, kind, speaker_id)
                if speaker is None:
                    return self.view(user_id)
                if speaker.user_id != user_id and party.host_id != user_id:
                    raise AppError(403, "forbidden", "This is the speaker of somebody else")
                self._remove_speaker(party, speaker)
            party.last_action_at = self.hub.clock()
            self._commit(db, party)
            return self.view(user_id)

    def set_volume(self, user_id: int, kind: SpeakerKind, speaker_id: str, volume: float) -> None:
        with self.hub.lock:
            party = self._mine(user_id)
            speaker = self._speaker(party, kind, speaker_id)
            if speaker is None or (speaker.user_id != user_id and party.host_id != user_id):
                raise AppError(404, "device_not_found", "Device not found")
            if kind == "output":
                supported = self.hub.outputs.set_volume(int(speaker_id), volume)
            else:
                client = self.hub.clients.get((speaker.user_id, speaker_id))
                supported = client is not None and client.volume is not None
                if client is not None and supported:
                    client.volume = volume
            if not supported:
                raise AppError(409, "volume_not_supported", "The volume of this device cannot be set")
            self._publish(list(party.members))

    def speaker_changed(self, kind: SpeakerKind, speaker_id: str) -> None:
        """Somebody turned the volume at the speaker itself."""
        for party in self.parties.values():
            if self._speaker(party, kind, speaker_id) is not None:
                self._publish(list(party.members))

    def client_left(self, db: Session, user_id: int, client_id: str) -> None:
        """The page was closed."""
        party = self.of_user(user_id)
        speaker = self._speaker(party, "client", client_id) if party is not None else None
        if party is not None and speaker is not None and speaker.user_id == user_id:
            self._remove_speaker(party, speaker)
            self._commit(db, party)

    def output_gone(self, db: Session, output_id: int, user_id: int | None = None) -> None:
        """Somebody else uses the output, it was removed, or `user_id` lost it."""
        for party in list(self.parties.values()):
            speaker = self._speaker(party, "output", str(output_id))
            if speaker is not None and user_id in (None, speaker.user_id):
                self._remove_speaker(party, speaker)
                self._commit(db, party)

    # --- queue ----------------------------------------------------------------------------------------

    def queue(self, user_id: int) -> tuple[int, list[Entry]]:
        with self.hub.lock:
            party = self._mine(user_id)
            return party.queue_revision, list(party.queue)

    def _insert(
        self, db: Session, party: Party, track_ids: list[int], added_by: dict[str, Any], at_front: bool
    ) -> int:
        """Behind the songs others added, before the queue the host started with. Returns how many."""
        usable = set(
            db.scalars(
                select(Track.id).where(
                    Track.id.in_(set(track_ids)), Track.status == "ready", Track.private_to.is_(None)
                )
            )
        )
        room = MAX_UPCOMING - (len(party.queue) - party.index - 1)
        entries = [Entry(party.new_id(), track_id, added_by) for track_id in track_ids if track_id in usable]
        entries = entries[: max(0, room)]
        if not entries:
            return 0
        at = party.index + 1 if at_front else party.added_end
        party.queue[at:at] = entries
        party.queue_revision += 1
        if party.current is None or party.waiting:
            self._jump(db, party, at)
        return len(entries)

    def command(self, user: User, name: str, values: dict[str, Any]) -> tuple[dict[str, Any], int]:
        """One action of a participant; the second value is how many songs were added. Actions name the entry
        they mean, so two people who skip at the same time skip only one track."""
        with self.hub.lock, self.hub.session_factory() as db:
            party = self._mine(user.id)
            added = 0
            before = party.queue_revision
            party.last_action_at = self.hub.clock()
            if name == "add":
                added = self._insert(db, party, values["track_ids"], _user_ref(user), values["at_front"])
            else:
                self._command(db, party, name, values)
            if party.queue_revision != before or name != "add":
                self._commit(db, party)
            return self.view(user.id), added

    def _command(self, db: Session, party: Party, name: str, values: dict[str, Any]) -> None:
        now = self.hub.clock()
        current = party.current
        entry_id = values.get("entry_id")
        index = party.find(entry_id) if entry_id is not None else None
        is_current = current is not None and entry_id == current.id
        match name:
            case "play" if not party.is_playing:
                if not party.speakers:
                    raise AppError(409, "no_party_speaker", "Switch on a speaker first")
                following = self._next_index(db, party) if party.waiting or current is None else None
                if following is not None:
                    self._jump(db, party, self._go_round(party, following))
                elif current is not None:
                    self._start(party, 0 if party.waiting else party.position_ms)
            case "calibrate":
                if values["on"]:
                    self._calibrate(party)
                elif party.calibration_at is not None:
                    self._end_calibration(party)
            case "pause" if party.is_playing:
                self._stop(party)
            case "seek" if is_current:
                position = min(values["position_ms"], party.duration_ms)
                if party.is_playing:
                    self._start(party, position)
                else:
                    party.position_ms = position
                    party.waiting = False
                    party.line += 1
            case "next" if is_current:
                following = self._next_index(db, party)
                if following is not None:
                    self._jump(db, party, self._go_round(party, following))
                else:
                    party.is_playing = False
                    party.waiting = True
                    party.position_ms = party.duration_ms
            case "previous" if is_current:
                back = party.index > 0 and party.position(now) <= RESTART_AFTER_MS
                self._jump(db, party, party.index - 1 if back else party.index)
            case "jump" if index is not None:
                self._jump_to(db, party, index)
            case "remove" if index is not None and index > party.index:
                del party.queue[index]
                party.queue_revision += 1
            case "move":
                self._move(party, index, party.find(values["to_entry_id"]))
            case "clear":
                self._clear(party, values["part"])
            case "shuffle" if values["on"] != party.shuffle:
                self._shuffle(db, party, values["on"])
            case "repeat":
                party.repeat = values["mode"]
            case "crossfade":
                party.crossfade_s = values["seconds"]

    def _shuffle(self, db: Session, party: Party, on: bool) -> None:
        """Mixes what is left of the queue of the host; what was added still comes first and in its order, as
        in the own queue. When only added songs are left, they are mixed. Off brings the order back."""
        party.shuffle = on
        party.queue_revision += 1
        if not on:
            self._unshuffle(party)
            return
        for place, entry in enumerate(party.queue):
            entry.place = place
        start = party.added_end if party.added_end < len(party.queue) else party.index + 1
        rest = party.queue[start:]
        random.shuffle(rest)
        # What the host heard lately says nothing about the others, so only the artists count.
        artists = self.hub.artists_of(db, [entry.track_id for entry in party.queue])
        last = artists.get(party.queue[start - 1].track_id) if start > 0 else None
        party.queue[start:] = spread(rest, lambda entry: artists.get(entry.track_id), last)

    def _unshuffle(self, party: Party) -> None:
        def ordered(entries: list[Entry]) -> list[Entry]:
            last = len(party.queue)
            return sorted(entries, key=lambda entry: last if entry.place is None else entry.place)

        played = party.queue[: party.index + 1]
        added = party.queue[party.index + 1 : party.added_end]
        after: list[Entry] = []
        if any(entry.added_by is None for entry in party.queue):
            of_host = ordered([entry for entry in party.queue if entry.added_by is None])
            last = next((entry for entry in reversed(played) if entry.added_by is None), None)
            at = next((i + 1 for i, entry in enumerate(of_host) if entry is last), 0)
            current = party.current
            is_added = current is not None and current.added_by is not None
            played, after = [*of_host[:at], *([current] if current and is_added else [])], of_host[at:]
        party.queue = [*played, *(added if after else ordered(added)), *after]
        party.index = len(played) - 1

    def _jump_to(self, db: Session, party: Party, index: int) -> None:
        """A song further down plays now; what participants added before it still comes next."""
        end = party.added_end
        if index >= end:
            added = party.queue[party.index + 1 : end]
            before = [*party.queue[: party.index + 1], *party.queue[end:index]]
            party.queue = [*before, party.queue[index], *added, *party.queue[index + 1 :]]
            index = len(before)
            party.queue_revision += 1
        self._jump(db, party, index)

    def _move(self, party: Party, source: int | None, target: int | None) -> None:
        """The entry takes the place of the other one, and belongs to the same part of the queue."""
        if source is None or target is None or min(source, target) <= party.index or source == target:
            return
        place = party.queue[target]
        entry = party.queue.pop(source)
        if place.added_by is None:
            if entry.added_by is not None:
                # In the order without shuffle it comes after the song of the host that played last.
                played = [e for e in party.queue[: party.index + 1] if e.added_by is None]
                entry.place = played[-1].place if played else -1
            entry.added_by = None
        elif entry.added_by is None:
            entry.added_by = {"kind": "user", "id": party.host_id, "name": party.members[party.host_id]}
        party.queue.insert(target, entry)
        party.queue_revision += 1

    def _clear(self, party: Party, part: ClearPart) -> None:
        end = party.added_end
        party.queue = [
            *party.queue[: end if part == "context" else party.index + 1],
            *(party.queue[end:] if part == "queued" else []),
        ]
        party.queue_revision += 1

    # --- tracks and users that disappear --------------------------------------------------------------

    def _remove_tracks(self, db: Session, party: Party, gone: set[int]) -> bool:
        if not any(entry.track_id in gone for entry in party.queue):
            return False
        current = party.current
        lost = current is not None and current.track_id in gone
        before = [entry for entry in party.queue[: max(party.index, 0)] if entry.track_id not in gone]
        after = [entry for entry in party.queue[party.index + 1 :] if entry.track_id not in gone]
        party.queue = [*before, *([current] if current is not None and not lost else []), *after]
        party.index = len(before) if current is not None else -1
        party.queue_revision += 1
        if lost:
            party.index = len(before) - 1
            following = self._next_index(db, party)
            playing = party.is_playing
            if following is not None:
                self._jump(db, party, self._go_round(party, following))
                party.is_playing = playing and party.is_playing
            else:
                party.is_playing = False
                party.waiting = True
                party.position_ms = 0
        return True

    def track_deleted(self, db: Session, track_id: int) -> None:
        """Also for a track that became private."""
        for party in list(self.parties.values()):
            if self._remove_tracks(db, party, {track_id}):
                self._commit(db, party)

    def user_deleted(self, db: Session, user_id: int) -> None:
        for party in list(self.parties.values()):
            if party.invited.pop(user_id, None) is not None:
                self._commit(db, party)
            if user_id in party.members:
                self._remove_member(db, party, user_id)

    # --- guests ---------------------------------------------------------------------------------------

    def _by_link(self, link: str) -> Party:
        party = next(
            (
                p
                for p in self.parties.values()
                if p.link is not None and secrets.compare_digest(p.link.encode(), link.encode())
            ),
            None,
        )
        if party is None:
            raise AppError(404, "party_not_found", "Party not found")
        return party

    def _of_guest(self, token: str) -> tuple[Party, Guest]:
        key = _token_hash(token)
        for party in self.parties.values():
            guest = party.guests.get(key)
            if guest is not None:
                return party, guest
        raise AppError(401, "not_a_guest", "Join the party first")

    def link_info(self, link: str) -> dict[str, Any]:
        with self.hub.lock:
            party = self._by_link(link)
            return {"party_id": party.id, "host_name": party.members[party.host_id]}

    def guest_join(self, link: str, name: str | None) -> str:
        """Returns the token for the cookie of the guest."""
        with self.hub.lock, self.hub.session_factory() as db:
            party = self._by_link(link)
            if len(party.guests) >= MAX_GUESTS:
                raise AppError(409, "party_full", "The party has too many guests")
            token = secrets.token_urlsafe(32)
            party.guests[_token_hash(token)] = Guest(party.new_id(), name)
            self._commit(db, party)
            return token

    def guest_leave(self, token: str) -> None:
        with self.hub.lock, self.hub.session_factory() as db:
            party, _guest = self._of_guest(token)
            del party.guests[_token_hash(token)]
            self._commit(db, party)

    def guest_view(self, token: str) -> dict[str, Any]:
        """What a guest sees; the API adds title and artist to the entries."""
        with self.hub.lock:
            party, guest = self._of_guest(token)
            entries = party.queue[max(party.index, 0) :]
            waiting = _waiting_of(party, guest)
            return {
                "party_id": party.id,
                "host_name": party.members[party.host_id],
                "name": guest.name,
                "is_playing": party.is_playing,
                "position_ms": party.position(self.hub.clock()),
                "duration_ms": party.duration_ms,
                "songs_left": max(0, MAX_GUEST_ENTRIES - waiting),
                "entries": entries,
                "guest_id": guest.id,
            }

    def guest_add(self, token: str, track_id: int) -> None:
        with self.hub.lock, self.hub.session_factory() as db:
            party, guest = self._of_guest(token)
            if _waiting_of(party, guest) >= MAX_GUEST_ENTRIES:
                raise AppError(409, "guest_limit", "Wait until one of your songs has played")
            added_by = {"kind": "guest", "id": guest.id, "name": guest.name}
            if self._insert(db, party, [track_id], added_by, at_front=False) == 0:
                raise AppError(404, "track_not_found", "Track not found")
            party.last_action_at = self.hub.clock()
            self._commit(db, party)

    def guest_remove(self, token: str, entry_id: int) -> None:
        with self.hub.lock, self.hub.session_factory() as db:
            party, guest = self._of_guest(token)
            index = party.find(entry_id)
            if index is None or index <= party.index:
                return
            if not _is_by(party.queue[index], guest):
                raise AppError(403, "forbidden", "Guests can only remove their own songs")
            del party.queue[index]
            party.queue_revision += 1
            self._commit(db, party)


def _has_page(party: Party) -> bool:
    """Whether an app is a speaker. Those of a bridge only play tracks of the library, one after the other."""
    return any(speaker.kind == "client" for speaker in party.speakers)


def _is_by(entry: Entry, guest: Guest) -> bool:
    by = entry.added_by
    return by is not None and by["kind"] == "guest" and by["id"] == guest.id


def _waiting_of(party: Party, guest: Guest) -> int:
    return sum(_is_by(entry, guest) for entry in party.queue[party.index + 1 :])


def _user_ref(user: User) -> dict[str, Any]:
    return {"kind": "user", "id": user.id, "name": user.username}


def _usernames(db: Session, user_ids: list[int]) -> dict[int, str]:
    rows = db.execute(select(User.id, User.username).where(User.id.in_(user_ids)))
    names = {user_id: username for user_id, username in rows}
    return {user_id: names[user_id] for user_id in user_ids if user_id in names}


def _stored(party: Party, now: float) -> dict[str, Any]:
    return {
        "host_id": party.host_id,
        "members": list(party.members),
        "invited": list(party.invited),
        "guests": [[key, guest.id, guest.name] for key, guest in party.guests.items()],
        "link": party.link,
        "queue": [[entry.id, entry.track_id, entry.added_by, entry.place] for entry in party.queue],
        "index": party.index,
        "is_playing": party.is_playing or party.resume,
        "waiting": party.waiting,
        "position_ms": party.position(now),
        "duration_ms": party.duration_ms,
        "shuffle": party.shuffle,
        "repeat": party.repeat,
        "crossfade_s": party.crossfade_s,
        "speakers": [[s.kind, s.id, s.user_id, s.name, s.type] for s in party.speakers],
        "queue_revision": party.queue_revision,
        "next_id": party.next_id,
        "heard_ms": party.heard_ms,
        "counted": party.counted,
    }


def _restored(party_id: str, state: dict[str, Any]) -> Party:
    return Party(
        id=party_id,
        host_id=state["host_id"],
        members=dict.fromkeys(state["members"], ""),
        invited=dict.fromkeys(state["invited"], ""),
        guests={key: Guest(guest_id, name) for key, guest_id, name in state["guests"]},
        link=state["link"],
        # Parties from before the shuffle know neither places nor the modes.
        queue=[Entry(*values) for values in state["queue"]],
        shuffle=state.get("shuffle", False),
        repeat=state.get("repeat", "off"),
        crossfade_s=state.get("crossfade_s", 0),
        index=state["index"],
        is_playing=state["is_playing"],
        waiting=state["waiting"],
        position_ms=state["position_ms"],
        duration_ms=state["duration_ms"],
        speakers=[Speaker(*values) for values in state["speakers"]],
        queue_revision=state["queue_revision"],
        next_id=state["next_id"],
        heard_ms=state["heard_ms"],
        counted=state["counted"],
    )
