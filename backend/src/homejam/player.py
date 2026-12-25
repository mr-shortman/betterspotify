"""The player session of every user: one queue, one position, at most one active target.

`PlayerHub` holds presence, active target and positions in memory and queue and modes in `player_state`.
Endpoints call it from worker threads, the event stream and the tick from the loop, so every public method
takes `lock`. Speakers behind a bridge are driven by `outputs.OutputHub`, which shares the lock.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import random
import secrets
import threading
import time
from collections import defaultdict, deque
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Literal, Protocol

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from homejam import queue_rules, shuffle
from homejam.errors import AppError
from homejam.events import Event, EventBus, Subscriber, changed
from homejam.models import Device, PlayerState, Track, User, UserOutput, utcnow
from homejam.outputs import TARGET_TYPES, OutputHub
from homejam.party import PartyHub
from homejam.queue_rules import QueueState
from homejam.schemas import utc_zulu
from homejam.visibility import visible_to

logger = logging.getLogger(__name__)

TICK_INTERVAL_S = 5
# An active target without a sign of life for this long is lost.
LOST_AFTER_S = 45
# A client whose stream closed stays online this long, so that a reconnect is not visible.
RECONNECT_S = 10
# A phone sleeps as soon as nobody looks at it. Without a goodbye it stays in the list of devices this long.
SLEEPER_GONE_S = 600
SLEEPERS = ("phone", "tablet")
# A device that is asked to take over the music has to answer within this time.
TRANSFER_TIMEOUT_S = 5
# So many command ids per user are remembered, a repeated request must not skip two tracks.
KNOWN_COMMANDS = 50
# A target that stays paused this long is released.
RELEASE_AFTER_S = 600
# A report this far from the expected position is passed on to the other clients at once.
POSITION_TOLERANCE_MS = 2000
MAX_ERRORS = 3

# Where the smart shuffle adds songs. An album or an artist is complete as it is.
SMART_CONTEXTS = ("playlist", "liked")

TargetKind = Literal["client", "output"]
Notice = Literal["target_lost", "taken_over", "play_blocked", "tracks_failed", "transfer_failed"]


class RadioListener(Protocol):
    """What `radio.py` wants to know of the sessions. Called with the lock held and before the commit."""

    def left(self, db: Session, user_id: int, track_id: int, position_ms: int, skipped: bool) -> None: ...

    def heard(self, db: Session, user_id: int, track_id: int, played_ms: int) -> None: ...


@dataclass(frozen=True)
class Registration:
    """What an app says about itself when it opens the event stream."""

    client_id: str
    device_id: str | None
    name: str
    type: str
    volume: float | None
    # Whether it can be a speaker of a party.
    party: bool = False


@dataclass
class Client:
    """One open page of the web app, or one running native app."""

    user_id: int
    client_id: str
    device_id: str | None
    name: str
    type: str
    volume: float | None
    connected_at: float
    connections: int = 0
    offline_since: float | None = None
    last_report_at: float | None = None
    # The last answer to a ping.
    last_alive_at: float | None = None
    # The app said that the system is about to stop it; it cannot be asked for anything until it is back.
    asleep: bool = False
    was_online: bool = False
    party: bool = False

    def last_heard(self) -> float:
        """An open connection proves nothing: a phone that went to sleep does not close it."""
        return max(self.connected_at, self.last_report_at or 0.0, self.last_alive_at or 0.0)

    def online(self, now: float) -> bool:
        """What the user sees: a phone in the pocket is not gone."""
        if self.type in SLEEPERS and now - self.last_heard() <= SLEEPER_GONE_S:
            return True
        return self.awake(now)

    def awake(self, now: float) -> bool:
        """Whether it can make sound or take over the music."""
        if self.asleep or now - self.last_heard() > LOST_AFTER_S:
            return False
        if self.connections > 0 or (
            self.last_report_at is not None and now - self.last_report_at <= LOST_AFTER_S
        ):
            return True
        return self.offline_since is not None and now - self.offline_since <= RECONNECT_S


@dataclass
class Connection:
    """An open event stream; `client` is missing when the page did not register as a device."""

    subscriber: Subscriber
    client: Client | None


@dataclass(frozen=True)
class Target:
    kind: TargetKind
    id: str

    @property
    def output_id(self) -> int:
        return int(self.id)


@dataclass(frozen=True)
class PendingTransfer:
    """The music moves only when the other device says that it is there."""

    id: str
    target: Target
    until: float


@dataclass(frozen=True)
class _Playing:
    """What played before a change."""

    track_id: int | None
    index: int
    position_ms: int
    context: dict[str, Any]


@dataclass
class PlayerSession:
    user_id: int
    revision: int = 0
    # Counts everything clients can see, also what leaves the revision alone: which of two states is newer.
    seq: int = 0
    queue_revision: int = 0
    position_revision: int = 0
    queue: list[int] = field(default_factory=list)
    original_queue: list[int] | None = None
    # Positions of the tracks the user queued, see `queue_rules`.
    queued: list[int] = field(default_factory=list)
    index: int = -1
    context: dict[str, Any] = field(default_factory=lambda: {"type": None, "id": None})
    shuffle: bool = False
    # Shuffle with songs of the library that go with the context (`smart_shuffle.py`).
    smart_shuffle: bool = False
    # The context or the mode is new, and the songs are not there yet.
    wants_suggestions: bool = False
    repeat: str = "off"
    is_playing: bool = False
    # Position at `anchor_at`; it runs on from there while `is_playing` and `advancing`.
    position_ms: int = 0
    anchor_at: float = 0.0
    advancing: bool = True
    duration_ms: int | None = None
    active: Target | None = None
    pending: PendingTransfer | None = None
    notice: Notice | None = None
    notice_name: str | None = None
    last_action_at: float = float("-inf")
    paused_since: float = 0.0
    # Changes whenever another queue entry becomes current; outputs load a track when it differs.
    entry: int = 0
    errors: int = 0
    # The current play began on another device, which may already have counted it for the history.
    continued: bool = False
    # The music stopped because the queue ended, not because somebody wanted it. A radio goes on from there.
    ran_dry: bool = False

    @property
    def track_id(self) -> int | None:
        return self.queue[self.index] if 0 <= self.index < len(self.queue) else None

    @property
    def source(self) -> tuple[str | None, int | None]:
        """Type and id of the context the current track is from; nothing when the user queued it."""
        if self.index in self.queued:
            return None, None
        return self.context.get("type"), self.context.get("id")

    @property
    def takes_suggestions(self) -> bool:
        return (
            self.smart_shuffle
            and self.original_queue is not None
            and self.track_id is not None
            and self.context.get("type") in SMART_CONTEXTS
        )

    def position(self, now: float) -> int:
        position = self.position_ms
        if self.is_playing and self.advancing:
            position += max(0, round((now - self.anchor_at) * 1000))
        return min(position, self.duration_ms) if self.duration_ms else position

    def set_position(self, position_ms: int, now: float) -> None:
        self.position_ms = position_ms
        self.anchor_at = now

    def set_playing(self, playing: bool, now: float) -> None:
        self.set_position(self.position(now), now)
        if self.is_playing and not playing:
            self.paused_since = now
        self.is_playing = playing
        self.advancing = True


def without_tracks(
    queue: list[int], index: int, repeat: str, gone: set[int]
) -> tuple[list[int], int, Literal["kept", "next", "end"]]:
    """The queue without `gone`. When the current track is one of them the following one takes over
    (`next`), or the session ends on the last remaining track (`end`)."""
    remaining = [track_id for track_id in queue if track_id not in gone]
    if not 0 <= index < len(queue):
        return remaining, -1, "kept"
    order = list(range(index, len(queue)))
    if repeat == "all":
        order += range(index)
    for position in order:
        if queue[position] in gone:
            continue
        removed_before = sum(1 for track_id in queue[:position] if track_id in gone)
        return remaining, position - removed_before, "kept" if position == index else "next"
    return remaining, len(remaining) - 1, "end"


class PlayerHub:
    """`clock` is an attribute tests replace; it returns monotonic seconds."""

    def __init__(self, session_factory: sessionmaker[Session], bus: EventBus, bridge_bus: EventBus) -> None:
        self.session_factory = session_factory
        self.bus = bus
        self.lock = threading.RLock()
        self.clock: Callable[[], float] = time.monotonic
        # Tells clients that the server restarted and all counters began again.
        self.epoch = secrets.token_hex(8)
        self.clients: dict[tuple[int, str], Client] = {}
        self.sessions: dict[int, PlayerSession] = {}
        self.random: Callable[[], float] = random.random
        self._commands: defaultdict[int, deque[str]] = defaultdict(lambda: deque(maxlen=KNOWN_COMMANDS))
        self.outputs = OutputHub(self, bridge_bus)
        self.party = PartyHub(self)
        self.radio: RadioListener | None = None

    # --- lifecycle ---------------------------------------------------------------------------------

    def start(self) -> None:
        """Restore the sessions that played on an output when the server stopped; the speaker played on."""
        with self.lock, self.session_factory() as db:
            self.outputs.load(db)
            for row in db.scalars(select(PlayerState)).all():
                stored = row.state.get("output")
                if not isinstance(stored, dict):
                    continue
                session = self.session(db, row.user_id)
                if not self.outputs.resume(session, stored):
                    self.save(db, session)
            self.party.load(db)
            db.commit()

    async def run(self) -> None:
        seconds = 0
        while True:
            await asyncio.sleep(1)
            seconds += 1
            try:
                if any(session.pending is not None for session in list(self.sessions.values())):
                    await asyncio.to_thread(self.expire_transfers)
                if seconds % TICK_INTERVAL_S == 0:
                    await asyncio.to_thread(self.tick)
            except Exception:
                logger.exception("Player tick failed")

    def tick(self) -> None:
        """Apply the rules "lost" and "released" and forget clients that went offline."""
        self.expire_transfers()
        with self.lock, self.session_factory() as db:
            now = self.clock()
            for session in list(self.sessions.values()):
                if session.active is None:
                    continue
                if self._is_lost(session, now):
                    # Paused music that loses its device needs no message: a phone was put away.
                    self.drop_active(db, session, "target_lost" if session.is_playing else None)
                elif not session.is_playing and now - session.paused_since >= RELEASE_AFTER_S:
                    self.drop_active(db, session, None)
            for key, client in list(self.clients.items()):
                self._update_presence(client, now)
                active = self._active_client(client.user_id)
                if not client.was_online and active is not client:
                    self._close_client(client)
                    del self.clients[key]

    def _close_client(self, client: Client) -> None:
        """The client is forgotten, so a stream that is still open would not register it any more."""
        self.bus.close_where(lambda s: s.user_id == client.user_id and s.client_id == client.client_id)

    def _is_lost(self, session: PlayerSession, now: float) -> bool:
        assert session.active is not None
        if session.active.kind == "output":
            return self.outputs.is_lost(session, now, LOST_AFTER_S)
        client = self.clients.get((session.user_id, session.active.id))
        if client is None:
            return True
        if session.is_playing:
            return now - (client.last_report_at or client.connected_at) > LOST_AFTER_S
        return now - max(client.last_heard(), client.offline_since or 0.0) > LOST_AFTER_S

    # --- sessions ----------------------------------------------------------------------------------

    def session(self, db: Session, user_id: int) -> PlayerSession:
        session = self.sessions.get(user_id)
        if session is None:
            session = self._load(db, user_id)
            self.sessions[user_id] = session
        return session

    def _load(self, db: Session, user_id: int) -> PlayerSession:
        """The stored session, paused and without a target. Tracks deleted meanwhile are dropped."""
        now = self.clock()
        session = PlayerSession(user_id=user_id, anchor_at=now, paused_since=now)
        row = db.get(PlayerState, user_id)
        if row is None:
            return session
        state = row.state
        session.revision = row.revision
        session.queue_revision = state.get("queue_revision", row.revision)
        session.position_revision = state.get("position_revision", row.revision)
        session.queue = list(state.get("queue") or [])
        original = state.get("original_queue")
        session.original_queue = list(original) if original is not None else None
        session.queued = list(state.get("queued") or [])
        session.index = min(state.get("index", -1), len(session.queue) - 1)
        session.context = state.get("context") or session.context
        session.shuffle = bool(state.get("shuffle", False))
        session.smart_shuffle = bool(state.get("smart_shuffle", False))
        session.repeat = state.get("repeat", "off")
        session.position_ms = state.get("position_ms", 0)
        gone = self._missing(db, user_id, session.queue + (session.original_queue or []))
        if gone:
            self._remove_tracks(session, gone, now)
        self._load_duration(db, session)
        return session

    def _missing(self, db: Session, user_id: int, track_ids: Iterable[int]) -> set[int]:
        """The tracks that are deleted, or private and of somebody else."""
        wanted = set(track_ids)
        if not wanted:
            return set()
        return wanted - set(db.scalars(select(Track.id).where(Track.id.in_(wanted), visible_to(user_id))))

    def _remove_tracks(self, session: PlayerSession, gone: set[int], now: float) -> None:
        queue, index, outcome = without_tracks(session.queue, session.index, session.repeat, gone)
        queued = set(session.queued)
        remaining = [position for position, track_id in enumerate(session.queue) if track_id not in gone]
        session.queued = [new for new, old in enumerate(remaining) if old in queued]
        session.queue = queue
        session.index = index
        if session.original_queue is not None:
            session.original_queue = [i for i in session.original_queue if i not in gone]
        session.revision += 1
        session.queue_revision = session.revision
        if outcome != "kept":
            session.entry += 1
            session.continued = False
            session.position_revision = session.revision
            session.set_position(0, now)
            if outcome == "end":
                session.set_playing(False, now)

    def _load_duration(self, db: Session, session: PlayerSession) -> None:
        track = db.get(Track, session.track_id) if session.track_id is not None else None
        session.duration_ms = track.duration_s * 1000 if track is not None and track.duration_s else None

    def enter(self, db: Session, session: PlayerSession, now: float) -> None:
        """The current queue entry changed: start it from the beginning."""
        session.entry += 1
        session.continued = False
        self._load_duration(db, session)
        session.set_position(0, now)

    def save(self, db: Session, session: PlayerSession) -> None:
        state: dict[str, Any] = {
            "queue": session.queue,
            "original_queue": session.original_queue,
            "queued": session.queued,
            "index": session.index,
            "position_ms": session.position(self.clock()),
            "context": session.context,
            "shuffle": session.shuffle,
            "smart_shuffle": session.smart_shuffle,
            "repeat": session.repeat,
            "queue_revision": session.queue_revision,
            "position_revision": session.position_revision,
        }
        if session.active is not None and session.active.kind == "output":
            state["output"] = self.outputs.stored(session)
        row = db.get(PlayerState, session.user_id)
        if row is None:
            db.add(
                PlayerState(
                    user_id=session.user_id, state=state, revision=session.revision, updated_at=utcnow()
                )
            )
        else:
            row.state = state
            row.revision = session.revision
            row.updated_at = utcnow()

    def commit(self, db: Session, session: PlayerSession, skip_client: str | None = None) -> dict[str, Any]:
        """Store the session, tell the user's other clients and return the answer for the caller."""
        self.save(db, session)
        db.commit()
        return self.publish_session(session, skip_client)

    def publish_session(self, session: PlayerSession, skip_client: str | None = None) -> dict[str, Any]:
        """Something visible changed: a new `seq`, and an event for every client but the caller."""
        session.seq += 1
        data = self.session_out(session)
        self.bus.publish(
            Event("player", data, user_id=session.user_id, private=True, skip_client=skip_client)
        )
        return data

    def session_out(self, session: PlayerSession) -> dict[str, Any]:
        pending = session.pending
        return {
            "epoch": self.epoch,
            "seq": session.seq,
            "revision": session.revision,
            "queue_revision": session.queue_revision,
            "index": session.index,
            "track_id": session.track_id,
            "context": session.context,
            "shuffle": session.shuffle,
            "smart_shuffle": session.smart_shuffle,
            "repeat": session.repeat,
            "is_playing": session.is_playing,
            "position_ms": session.position(self.clock()),
            "position_revision": session.position_revision,
            "duration_ms": session.duration_ms,
            "active": self._target_out(session),
            "pending": self._client_target_out(session.user_id, pending.target) if pending else None,
            "notice": session.notice,
            "notice_name": session.notice_name,
        }

    def _target_out(self, session: PlayerSession) -> dict[str, Any] | None:
        target = session.active
        if target is None:
            return None
        if target.kind == "output":
            output = self.outputs.items[target.output_id]
            return {
                "kind": "output",
                "id": target.id,
                "device_id": None,
                "name": output.name,
                "type": TARGET_TYPES[output.kind],
                "volume": output.volume,
            }
        return self._client_target_out(session.user_id, target)

    def _client_target_out(self, user_id: int, target: Target) -> dict[str, Any] | None:
        client = self.clients.get((user_id, target.id))
        return _client_out(client) if client is not None else None

    def _active_client(self, user_id: int) -> Client | None:
        session = self.sessions.get(user_id)
        if session is None or session.active is None or session.active.kind != "client":
            return None
        return self.clients.get((user_id, session.active.id))

    def drop_active(self, db: Session, session: PlayerSession, notice: Notice | None) -> None:
        """End the active target: pause where it stopped and tell the other clients. The revision stays
        when nothing but the target changes, so changes made offline can still be sent."""
        now = self.clock()
        target = self._target_out(session)
        if target is None:
            return
        # A lost target stopped at an unknown time: go back to what it reported last.
        position = session.position_ms if notice == "target_lost" else session.position(now)
        if session.is_playing:
            session.set_playing(False, now)
            session.set_position(position, now)
            session.revision += 1
        self.outputs.release(session)
        session.active = None
        session.notice = notice
        session.notice_name = target["name"] if notice is not None else None
        self.commit(db, session)

    def _activate(self, session: PlayerSession, target: Target, now: float) -> None:
        if session.active != target:
            self.outputs.release(session)
        session.active = target
        session.paused_since = now
        session.advancing = True
        if target.kind == "client":
            client = self.clients[(session.user_id, target.id)]
            client.last_report_at = now
            client.asleep = False

    # --- clients -----------------------------------------------------------------------------------

    def _client(self, user_id: int, client_id: str) -> Client:
        """The registered client, or a placeholder until its event stream (re)connects."""
        key = (user_id, client_id)
        client = self.clients.get(key)
        if client is None:
            now = self.clock()
            client = Client(user_id, client_id, None, "Web", "desktop", None, now, offline_since=now)
            self.clients[key] = client
        return client

    def connect(
        self,
        user_id: int,
        is_admin: bool = False,
        session_id: str | None = None,
        registration: Registration | None = None,
    ) -> Connection:
        """Open an event stream. Its first event is `sync`, the complete current state."""
        with self.lock, self.session_factory() as db:
            client = self._register(db, user_id, registration) if registration is not None else None
            session = self.session(db, user_id)
            data = {
                "epoch": self.epoch,
                "player": self.session_out(session),
                "devices": self._devices(db, session),
                "party": self.party.view(user_id),
            }

            def sync(subscriber: Subscriber) -> Event:
                versions = self.bus.versions(user_id, is_admin)
                return Event("sync", {"stream_id": subscriber.id, "versions": versions, **data})

            client_id = client.client_id if client is not None else None
            return Connection(
                self.bus.subscribe(user_id, is_admin, client_id, session_id, first=sync), client
            )

    def _register(self, db: Session, user_id: int, registration: Registration) -> Client:
        now = self.clock()
        client = self.clients.get((user_id, registration.client_id))
        if client is None:
            client = self._client(user_id, registration.client_id)
            client.volume = registration.volume
        renamed = client.name != registration.name
        client.device_id = registration.device_id
        client.name = registration.name
        client.type = registration.type
        client.party = registration.party
        client.connections += 1
        client.connected_at = now
        client.asleep = False
        self._remember_device(db, client)
        if renamed and self._active_client(user_id) is client:
            self.publish_session(self.session(db, user_id), skip_client=client.client_id)
        if not self._update_presence(client, now) and renamed:
            self._devices_changed(user_id)
        return client

    def disconnect(self, connection: Connection) -> None:
        client = connection.client
        if client is None:
            return
        with self.lock:
            client.connections = max(0, client.connections - 1)
            if client.connections == 0:
                client.offline_since = self.clock()

    def alive(self, user_id: int, is_admin: bool, stream_id: str) -> dict[str, Any]:
        """The answer to a ping: the app runs. It learns whether it missed something."""
        subscriber = self.bus.stream(stream_id, user_id)
        if subscriber is None:
            raise AppError(410, "stream_gone", "This event stream is closed")
        with self.lock, self.session_factory() as db:
            client = self.clients.get((user_id, subscriber.client_id or ""))
            if client is not None:
                now = self.clock()
                client.last_alive_at = now
                client.asleep = False
                self._update_presence(client, now)
            return {
                "epoch": self.epoch,
                "seq": self.session(db, user_id).seq,
                "party_seq": self.party.seq(user_id),
                "versions": self.bus.versions(user_id, is_admin),
            }

    def leave(self, user_id: int, client_id: str, sleeping: bool = False) -> None:
        """The page closes, or the system is about to stop an app that is still open (`sleeping`): that one
        gives the music up as well, but stays in the list of devices."""
        with self.lock, self.session_factory() as db:
            client = self.clients.get((user_id, client_id))
            if client is None:
                return
            session = self.session(db, user_id)
            if self._active_client(user_id) is client:
                # Paused music needs no message, as in `tick`.
                self.drop_active(db, session, "target_lost" if session.is_playing else None)
            if session.pending is not None and session.pending.target.id == client_id:
                self._fail_transfer(db, session)
            self.party.client_left(db, user_id, client_id)
            if sleeping:
                now = self.clock()
                client.last_alive_at = now
                client.asleep = True
                self._update_presence(client, now)
                return
            self._close_client(client)
            del self.clients[(user_id, client_id)]
            if client.was_online:
                self._went_offline(client)
                self._devices_changed(user_id)

    def _update_presence(self, client: Client, now: float) -> bool:
        online = client.online(now)
        if online == client.was_online:
            return False
        client.was_online = online
        if not online:
            self._went_offline(client)
        self._devices_changed(client.user_id)
        return True

    def _devices_changed(self, user_id: int) -> None:
        self.bus.publish(changed("devices", user_id))

    # --- known devices -------------------------------------------------------------------------------

    def _remember_device(self, db: Session, client: Client) -> None:
        if client.device_id is None:
            return
        now = utcnow()
        row = db.get(Device, (client.user_id, client.device_id))
        if row is None:
            row = Device(user_id=client.user_id, device_id=client.device_id, created_at=now)
            db.add(row)
        row.name = client.name
        row.type = client.type
        row.last_seen_at = now
        db.commit()

    def _went_offline(self, client: Client) -> None:
        with self.session_factory() as db:
            row = db.get(Device, (client.user_id, client.device_id or ""))
            if row is not None:
                row.last_seen_at = utcnow() - timedelta(seconds=max(0.0, self.clock() - client.last_heard()))
                db.commit()

    def forget_device(self, user_id: int, device_id: str) -> None:
        """Remove a device from the list; it comes back when it connects again."""
        with self.lock, self.session_factory() as db:
            row = db.get(Device, (user_id, device_id))
            if row is None:
                raise AppError(404, "device_not_found", "Device not found")
            now = self.clock()
            if any(
                c.online(now)
                for c in self.clients.values()
                if (c.user_id, c.device_id) == (user_id, device_id)
            ):
                raise AppError(409, "device_online", "The device is online")
            db.delete(row)
            db.commit()
            self._devices_changed(user_id)

    def logged_out(self, user_id: int, client_id: str) -> None:
        with self.lock:
            client = self.clients.get((user_id, client_id))
            self.leave(user_id, client_id)
            if client is None or client.device_id is None:
                return
            others = [
                c for c in self.clients.values() if (c.user_id, c.device_id) == (user_id, client.device_id)
            ]
            if not others:
                with contextlib.suppress(AppError):
                    self.forget_device(user_id, client.device_id)

    def delete_old_devices(self, db: Session, cutoff: datetime) -> int:
        with self.lock:
            now = self.clock()
            online = {(c.user_id, c.device_id) for c in self.clients.values() if c.online(now)}
            old = [
                row
                for row in db.scalars(select(Device).where(Device.last_seen_at < cutoff))
                if (row.user_id, row.device_id) not in online
            ]
            for row in old:
                db.delete(row)
            db.commit()
            return len(old)

    def user_deleted(self, user_id: int) -> None:
        with self.lock, self.session_factory() as db:
            session = self.sessions.pop(user_id, None)
            if session is not None:
                self.outputs.release(session)
            for key in [key for key in self.clients if key[0] == user_id]:
                del self.clients[key]
            self.party.user_deleted(db, user_id)
            self.outputs.forget_deleted_bridges(db)

    # --- operations of the API ---------------------------------------------------------------------

    def get(self, user_id: int) -> dict[str, Any]:
        with self.lock, self.session_factory() as db:
            return self.session_out(self.session(db, user_id))

    def get_queue(self, user_id: int) -> dict[str, Any]:
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            return {
                "queue_revision": session.queue_revision,
                "queue": session.queue,
                "original_queue": session.original_queue,
                "queued": session.queued,
            }

    def patch(
        self,
        user_id: int,
        client_id: str,
        base_revision: int,
        changes: dict[str, Any],
        automatic: bool = False,
    ) -> dict[str, Any]:
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            target = Target("client", client_id)
            if automatic and session.active != target:
                raise AppError(409, "not_active", "This client is not the active target")
            if base_revision != session.revision:
                raise AppError(409, "player_conflict", "The session changed meanwhile")
            queue = changes.get("queue", session.queue)
            index = changes.get("index", session.index)
            if ("queue" in changes and "index" not in changes) or not (
                0 <= index < len(queue) or (index == -1 and not queue)
            ):
                raise AppError(422, "validation_error", "index must point into the queue")

            old_index, last = session.index, len(session.queue) - 1
            went_round = index < old_index and (automatic or (old_index == last and index < old_index - 1))
            if "queue" not in changes and went_round:
                return self._change(
                    db, session, client_id, changes, automatic, self._begin_again(session, index)
                )
            return self._change(db, session, client_id, changes, automatic)

    def _change(
        self,
        db: Session,
        session: PlayerSession,
        client_id: str,
        changes: dict[str, Any],
        automatic: bool,
        correction: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """`correction` is a queue the caller does not know; the second revision makes it load that."""
        now = self.clock()
        before = _Playing(session.track_id, session.index, session.position(now), session.context)
        old = self._queue_state(session)
        self._apply_changes(db, session, changes, now)
        session.ran_dry = automatic and not session.is_playing and session.index == len(session.queue) - 1
        # Pausing, another device and another playlist are no opinion on the song.
        self._left(db, session, before, skipped=not automatic and session.index > before.index)
        is_mixed = self._is_mixed(old, before.context, session, changes)
        if is_mixed:
            correction = self._arranged(db, session)
        if correction:
            session.revision += 1
            self._correct_queue(session, correction)
        if is_mixed or not old.smart_shuffle:
            session.wants_suggestions = session.takes_suggestions
        if not automatic:
            session.last_action_at = now
        if session.is_playing and session.active is None:
            self._client(session.user_id, client_id)
            self._activate(session, Target("client", client_id), now)
        self.outputs.apply(db, session)
        return self.commit(db, session, skip_client=client_id)

    def _left(self, db: Session, session: PlayerSession, before: _Playing, *, skipped: bool) -> None:
        """Tell the radio about the song that played before, when it was one of its context."""
        if self.radio is None or before.context.get("type") != "radio" or before.track_id is None:
            return
        if before.track_id != session.track_id:
            skipped = skipped and session.context == before.context
            self.radio.left(db, session.user_id, before.track_id, before.position_ms, skipped)

    def heard(self, db: Session, session: PlayerSession, track_id: int, played_ms: int) -> None:
        """A play was counted. Called with the lock held; the caller commits."""
        if self.radio is not None and session.context.get("type") == "radio":
            self.radio.heard(db, session.user_id, track_id, played_ms)

    def source_of(self, user_id: int, track_id: int) -> tuple[str | None, int | None]:
        """Where a track that plays right now is from. Only before the caller writes to the database."""
        with self.lock:
            session = self.sessions.get(user_id)
            return session.source if session is not None and session.track_id == track_id else (None, None)

    def plays_counted(self, user_id: int, plays: Iterable[tuple[int, int]]) -> None:
        """A device counted plays (track id, time). Only after the commit of the caller: whoever writes to the
        database must not wait for the lock."""
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            for track_id, played_ms in plays:
                self.heard(db, session, track_id, played_ms)
            db.commit()

    def extend_context(
        self,
        db: Session,
        session: PlayerSession,
        track_ids: list[int],
        instead_of: Collection[int] = (),
    ) -> None:
        """The radio has more songs, some of them in the place of others that have not played yet. When the
        music waits for them, it goes on. Called with the lock held; commits."""
        changes = queue_rules.extend_context(self._queue_state(session), track_ids, instead_of)
        if not changes:
            return
        now = self.clock()
        session.revision += 1
        self._correct_queue(session, changes)
        if "original_queue" in changes:
            session.original_queue = changes["original_queue"]
        if session.ran_dry and session.active is not None:
            session.index += 1
            self.enter(db, session, now)
            session.set_playing(True, now)
            session.position_revision = session.revision
        session.ran_dry = False
        self.outputs.apply(db, session)
        self.commit(db, session)

    def _is_mixed(
        self, old: QueueState, context: dict[str, Any], session: PlayerSession, changes: dict[str, Any]
    ) -> bool:
        """Whether an app has just shuffled the context: the switch was turned on, or a list started. Moving,
        removing and going round change the queue as well, but do not start it with another context."""
        if not session.shuffle or session.track_id is None:
            return False
        if not old.shuffle:
            return True
        starts = "queue" in changes and session.index == 0 and changes.get("position_ms") == 0
        return starts and (session.context != context or self._queue_state(session).context != old.context)

    def _arranged(self, db: Session, session: PlayerSession) -> dict[str, Any]:
        weight = shuffle.weights(db, session.user_id, utcnow())
        artists = self.artists_of(db, session.queue)
        return queue_rules.arrange(
            self._queue_state(session),
            lambda track_ids, last: shuffle.mix(track_ids, last, artists, weight, self.random),
            artists,
        )

    def artists_of(self, db: Session, track_ids: Iterable[int]) -> dict[int, int]:
        rows = db.execute(select(Track.id, Track.artist_id).where(Track.id.in_(set(track_ids))))
        return {track_id: artist_id for track_id, artist_id in rows}

    def mix_in(self, db: Session, session: PlayerSession, suggestions: list[int], every: int) -> None:
        """The songs of the smart shuffle. Called with the lock held; commits."""
        artists = self.artists_of(db, [*session.queue, *suggestions])
        changes = queue_rules.mix_in(self._queue_state(session), suggestions, every, artists)
        if not changes:
            return
        session.revision += 1
        self._correct_queue(session, changes)
        self.outputs.apply(db, session)
        self.commit(db, session)

    def _begin_again(self, session: PlayerSession, index: int) -> dict[str, Any]:
        """An app that goes round by itself only sends the index: the queue it does not know yet."""
        changes = queue_rules.begin_again(self._queue_state(session), index)
        return changes if "queue" in changes else {}

    def _correct_queue(self, session: PlayerSession, changes: dict[str, Any]) -> None:
        """Another queue around the same current entry."""
        session.queue = changes["queue"]
        session.queued = changes["queued"]
        session.index = changes["index"]
        session.queue_revision = session.revision

    def _queue_state(self, session: PlayerSession) -> QueueState:
        return QueueState(
            queue=session.queue,
            original_queue=session.original_queue,
            index=session.index,
            shuffle=session.shuffle,
            repeat=session.repeat,
            position_ms=session.position(self.clock()),
            queued=session.queued,
            smart_shuffle=session.smart_shuffle,
        )

    def command(
        self, user_id: int, client_id: str, command_id: str, name: str, values: dict[str, Any]
    ) -> dict[str, Any]:
        """One action of a native app, applied to the session as it is now."""
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            done = self._commands[user_id]
            if command_id in done:
                return self.session_out(session)
            automatic = name == "ended"
            if automatic:
                self._require_active(db, user_id, client_id)
            if name in ("remove", "move", "jump") and values["queue_revision"] != session.queue_revision:
                raise AppError(409, "player_conflict", "The queue changed meanwhile")
            done.append(command_id)
            if automatic and values["position_revision"] != session.position_revision:
                return self.session_out(session)
            changes = self._command_changes(db, session, name, values)
            if not changes:
                return self.session_out(session)
            return self._change(db, session, client_id, changes, automatic)

    def _command_changes(
        self, db: Session, session: PlayerSession, name: str, values: dict[str, Any]
    ) -> dict[str, Any]:
        state = self._queue_state(session)
        match name:
            case "play_context":
                ready = self._ready(db, session.user_id, values["track_ids"])
                changes = queue_rules.play_context(
                    state,
                    values["track_ids"],
                    values["index"],
                    ready,
                    self.random,
                    radio=values["context"]["type"] == "radio",
                )
                return changes | {"context": values["context"]}
            case "play_next" | "add_to_queue":
                ready = self._ready(db, session.user_id, values["track_ids"])
                track_ids = [track_id for track_id in values["track_ids"] if track_id in ready]
                insert = queue_rules.play_next if name == "play_next" else queue_rules.add_to_queue
                return insert(state, track_ids)
            case "shuffle":
                return queue_rules.set_shuffle(state, values["on"], self.random, values["smart"])
            case "repeat":
                return {"repeat": values["mode"]} if values["mode"] != session.repeat else {}
            case "move":
                return queue_rules.move(state, values["from"], values["to"])
            case "remove":
                return queue_rules.remove(state, values["index"])
            case "jump":
                return queue_rules.jump(state, values["index"])
            case "clear":
                return queue_rules.clear_upcoming(state, values["part"])
            case "next":
                return (
                    queue_rules.next_track(state, self._ready(db, session.user_id, session.queue))
                    if session.queue
                    else {}
                )
            case "previous":
                return queue_rules.previous_track(state) if session.queue else {}
            case "ended":
                return queue_rules.ended(state)
            case "play" | "pause":
                playing = name == "play" and session.track_id is not None
                return {"is_playing": playing} if playing != session.is_playing else {}
            case "seek":
                return {"position_ms": values["position_ms"]} if session.track_id is not None else {}
        raise ValueError(f"Unknown command {name}")

    def _apply_changes(
        self, db: Session, session: PlayerSession, changes: dict[str, Any], now: float
    ) -> None:
        """One change of the session. When the queue names deleted tracks they are dropped with a second
        revision, which tells the caller that the result is not what it sent."""
        old_track, old_index = session.track_id, session.index
        session.revision += 1
        session.notice = None
        session.notice_name = None
        session.errors = 0
        for name in ("context", "shuffle", "smart_shuffle", "repeat", "index"):
            if name in changes:
                setattr(session, name, changes[name])
        # An app that does not know the smart shuffle only switches shuffle off.
        session.smart_shuffle = session.smart_shuffle and session.shuffle
        if "queue" in changes:
            session.queue = list(changes["queue"])
            # An app that does not know `queued` sends a queue without it.
            queued = set(changes.get("queued") or [])
            session.queued = [position for position in range(len(session.queue)) if position in queued]
        if "original_queue" in changes:
            session.original_queue = changes["original_queue"]
        if "queue" in changes or "original_queue" in changes:
            session.queue_revision = session.revision
        entry_changed = session.track_id != old_track or (
            "queue" not in changes and session.index != old_index
        )
        if entry_changed:
            self.enter(db, session, now)
        if "position_ms" in changes:
            session.set_position(changes["position_ms"], now)
            if session.position_ms == 0 and not entry_changed:
                session.continued = False
                self.outputs.restarted(session)
        if entry_changed or "position_ms" in changes:
            session.position_revision = session.revision
        if "is_playing" in changes:
            session.set_playing(changes["is_playing"] and session.track_id is not None, now)
        if "queue" in changes or "original_queue" in changes:
            gone = self._missing(db, session.user_id, session.queue + (session.original_queue or []))
            if gone:
                self._remove_tracks(session, gone, now)
                self._load_duration(db, session)
        if session.track_id is None:
            session.set_playing(False, now)

    def claim(
        self,
        user_id: int,
        client_id: str,
        action_age_ms: int,
        is_playing: bool,
        position_ms: int,
        state: dict[str, Any],
    ) -> dict[str, Any]:
        """A client that played without the server wants its music to be the session. The most recent user
        action wins; the caller sees in `active` whether it was its own."""
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            target = Target("client", client_id)
            now = self.clock()
            action_at = now - action_age_ms / 1000
            other_active = session.active is not None and session.active != target
            if other_active and session.last_action_at >= action_at:
                return self.session_out(session)
            queue, index = state["queue"], state["index"]
            if not (0 <= index < len(queue) or (index == -1 and not queue)):
                raise AppError(422, "validation_error", "index must point into the queue")
            self._client(user_id, client_id)
            self._activate(session, target, now)
            changes = {**state, "is_playing": is_playing, "position_ms": position_ms}
            self._apply_changes(db, session, changes, now)
            session.last_action_at = action_at
            return self.commit(db, session, skip_client=client_id)

    def transfer(
        self, user_id: int, kind: TargetKind, target_id: str, client_id: str | None = None
    ) -> dict[str, Any]:
        """Move the music. Another client is asked first; the caller itself and speakers get it at once."""
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            now = self.clock()
            if kind == "client" and target_id == client_id:
                # The caller is there, even when its event stream is not yet.
                self._client(user_id, client_id)
                online = True
            elif kind == "client":
                client = self.clients.get((user_id, target_id))
                if client is None and db.get(Device, (user_id, target_id)) is None:
                    raise AppError(404, "device_not_found", "Device not found")
                online = client is not None and client.online(now)
            else:
                if not target_id.isdecimal() or db.get(UserOutput, (user_id, int(target_id))) is None:
                    raise AppError(404, "device_not_found", "Device not found")
                online = self.outputs.is_online(int(target_id))
            if not online:
                raise AppError(409, "device_offline", "Device is not reachable")
            if (
                kind == "client"
                and target_id != client_id
                and not self.clients[(user_id, target_id)].awake(now)
            ):
                raise AppError(409, "device_asleep", "The app on this device is not open")
            target = Target(kind, target_id)
            if session.active == target:
                if session.pending is not None:
                    session.pending = None
                    return self.publish_session(session, skip_client=client_id)
                return self.session_out(session)
            if kind == "client" and target_id != client_id:
                session.pending = PendingTransfer(secrets.token_hex(8), target, now + TRANSFER_TIMEOUT_S)
                self.bus.publish(
                    Event(
                        "transfer_request",
                        {"transfer_id": session.pending.id},
                        user_id=user_id,
                        private=True,
                        only_client=target_id,
                    )
                )
                return self.publish_session(session, skip_client=client_id)
            return self._move(db, session, target, now, client_id)

    def accept_transfer(self, user_id: int, transfer_id: str) -> dict[str, Any]:
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            pending = session.pending
            if pending is None or pending.id != transfer_id:
                raise AppError(404, "transfer_not_found", "This transfer is over")
            return self._move(db, session, pending.target, self.clock(), pending.target.id)

    def _move(
        self, db: Session, session: PlayerSession, target: Target, now: float, skip_client: str | None
    ) -> dict[str, Any]:
        session.pending = None
        session.set_position(session.position(now), now)
        self._activate(session, target, now)
        session.revision += 1
        session.position_revision = session.revision
        session.notice = None
        session.notice_name = None
        session.errors = 0
        session.last_action_at = now
        session.continued = True
        self.outputs.apply(db, session)
        return self.commit(db, session, skip_client)

    def expire_transfers(self) -> None:
        with self.lock, self.session_factory() as db:
            now = self.clock()
            for session in list(self.sessions.values()):
                if session.pending is not None and now >= session.pending.until:
                    self._fail_transfer(db, session)

    def _fail_transfer(self, db: Session, session: PlayerSession) -> None:
        """The other device did not answer: the music stays where it is."""
        assert session.pending is not None
        name = self._client_target_out(session.user_id, session.pending.target)
        session.pending = None
        # A new revision, so that clients tell this notice from an earlier one.
        session.revision += 1
        session.notice = "transfer_failed"
        session.notice_name = name["name"] if name is not None else None
        self.commit(db, session)

    def _require_active(self, db: Session, user_id: int, client_id: str) -> tuple[PlayerSession, Client]:
        session = self.session(db, user_id)
        client = self.clients.get((user_id, client_id))
        if client is None or session.active != Target("client", client_id):
            raise AppError(409, "not_active", "This client is not the active target")
        return session, client

    def progress(
        self,
        user_id: int,
        client_id: str,
        position_revision: int,
        position_ms: int,
        duration_ms: int | None,
        is_playing: bool,
        volume: float | None,
    ) -> dict[str, Any]:
        """A report of the active client. Its position only counts when it knows the last jump, otherwise
        a report sent before a seek or skip would undo it."""
        with self.lock, self.session_factory() as db:
            session, client = self._require_active(db, user_id, client_id)
            now = self.clock()
            client.last_report_at = now
            client.asleep = False
            if volume != client.volume:
                client.volume = volume
                self._volume_changed(session, volume, skip_client=client_id)
            if position_revision == session.position_revision:
                expected = session.position(now)
                if duration_ms:
                    session.duration_ms = duration_ms
                session.advancing = is_playing
                session.set_position(position_ms, now)
                self.save(db, session)
                db.commit()
                if abs(expected - position_ms) > POSITION_TOLERANCE_MS:
                    self.publish_session(session, skip_client=client_id)
            return self.session_out(session)

    def blocked(self, user_id: int, client_id: str) -> dict[str, Any]:
        """The browser refused to play; nothing was heard since the last known position."""
        with self.lock, self.session_factory() as db:
            session, client = self._require_active(db, user_id, client_id)
            now = self.clock()
            position = session.position_ms
            session.set_playing(False, now)
            session.set_position(position, now)
            session.revision += 1
            session.notice = "play_blocked"
            session.notice_name = client.name
            return self.commit(db, session, skip_client=client_id)

    def set_volume(self, user_id: int, volume: float) -> None:
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            if session.active is None:
                raise AppError(409, "no_active_device", "No device is active")
            if session.active.kind == "output":
                supported = self.outputs.set_volume(session.active.output_id, volume)
            else:
                client = self.clients[(user_id, session.active.id)]
                supported = client.volume is not None
                if supported:
                    client.volume = volume
            if not supported:
                raise AppError(409, "volume_not_supported", "The volume of this device cannot be set")
            self._volume_changed(session, volume)

    def _volume_changed(
        self, session: PlayerSession, volume: float | None, skip_client: str | None = None
    ) -> None:
        session.seq += 1
        data = {"volume": volume, "seq": session.seq}
        self.bus.publish(
            Event("player_volume", data, user_id=session.user_id, private=True, skip_client=skip_client)
        )

    def output_volume_changed(self, output_id: int, volume: float | None) -> None:
        for session in self.sessions.values():
            if session.active == Target("output", str(output_id)):
                self._volume_changed(session, volume)
        self.party.speaker_changed("output", str(output_id))

    def devices(self, user_id: int) -> list[dict[str, Any]]:
        """Online devices, one entry per device with its active or newest client, then the ones that are
        not reachable, then outputs."""
        with self.lock, self.session_factory() as db:
            return self._devices(db, self.session(db, user_id))

    def _devices(self, db: Session, session: PlayerSession) -> list[dict[str, Any]]:
        now = self.clock()
        user_id = session.user_id
        active = self._active_client(user_id)
        chosen: dict[str, Client] = {}
        for client in self.clients.values():
            if client.user_id != user_id or not client.online(now):
                continue
            key = client.device_id or client.client_id
            known = chosen.get(key)
            if known is None or client is active or (known is not active and _better(client, known, now)):
                chosen[key] = client
        online = [
            _client_out(client)
            | {"online": True, "active": client is active, "is_group": False, "last_seen_at": None}
            | {"party": client.party}
            for client in sorted(chosen.values(), key=lambda item: item.name.casefold())
        ]
        rows = db.scalars(
            select(Device)
            .where(Device.user_id == user_id)
            .order_by(Device.last_seen_at.desc(), Device.device_id)
        )
        offline = [
            {
                "kind": "client",
                "id": row.device_id,
                "device_id": row.device_id,
                "name": row.name,
                "type": row.type,
                "volume": None,
                "online": False,
                "active": active is not None and active.device_id == row.device_id,
                "is_group": False,
                "last_seen_at": utc_zulu(row.last_seen_at),
                "party": False,
            }
            for row in rows
            if row.device_id not in chosen
        ]
        return online + offline + self.outputs.devices(db, session)

    def track_deleted(self, track_id: int, keep_user: int | None = None) -> None:
        """Drop the track from every loaded session; sessions not in memory do it when they are loaded.
        `keep_user` still sees the track: it became private."""
        with self.lock, self.session_factory() as db:
            now = self.clock()
            for session in list(self.sessions.values()):
                if session.user_id == keep_user:
                    continue
                if track_id not in session.queue and track_id not in (session.original_queue or []):
                    continue
                self._remove_tracks(session, {track_id}, now)
                self._load_duration(db, session)
                self.outputs.apply(db, session)
                self.commit(db, session)
            self.party.track_deleted(db, track_id)

    # --- used by the outputs ------------------------------------------------------------------------

    def advance(self, db: Session, session: PlayerSession, failed: bool) -> None:
        """The output finished the current track (or could not play it): go on with the next ready one."""
        now = self.clock()
        session.revision += 1
        session.notice = None
        session.notice_name = None
        if failed:
            session.errors += 1
            if session.errors >= MAX_ERRORS:
                session.errors = 0
                position = session.position_ms
                session.set_playing(False, now)
                session.set_position(position, now)
                session.notice = "tracks_failed"
                return
        index = self._next_index(db, session, repeat_one=not failed)
        session.position_revision = session.revision
        before = _Playing(session.track_id, session.index, session.position(now), session.context)
        if index is None:
            session.ran_dry = not failed
            session.set_playing(False, now)
            session.set_position(0, now)
            return
        correction = self._begin_again(session, index) if index < session.index else {}
        session.index = index
        if correction:
            self._correct_queue(session, correction)
        self.enter(db, session, now)
        self._left(db, session, before, skipped=False)

    def tracks_in_a_row(self, db: Session, session: PlayerSession) -> tuple[Track | None, Track | None]:
        """The current track and the one an output goes on with after it."""
        if session.track_id is None:
            return None, None
        index = self._next_index(db, session, repeat_one=True)
        following = db.get(Track, session.queue[index]) if index is not None else None
        return db.get(Track, session.track_id), following

    def _next_index(self, db: Session, session: PlayerSession, repeat_one: bool) -> int | None:
        if repeat_one and session.repeat == "one":
            return session.index
        ready = self._ready(db, session.user_id, session.queue)
        order = list(range(session.index + 1, len(session.queue)))
        if session.repeat == "all":
            order += range(session.index + 1)
        return next((index for index in order if session.queue[index] in ready), None)

    def _ready(self, db: Session, user_id: int, track_ids: Iterable[int]) -> set[int]:
        ready = Track.id.in_(set(track_ids)), Track.status == "ready", visible_to(user_id)
        return set(db.scalars(select(Track.id).where(*ready)))

    def normalizes(self, db: Session, user_id: int) -> bool:
        user = db.get(User, user_id)
        return user is not None and user.normalize_volume


def _better(client: Client, other: Client, now: float) -> bool:
    """Two clients of one device: the one that answers, then the newer one."""
    return (client.awake(now), client.connected_at) >= (other.awake(now), other.connected_at)


def _client_out(client: Client) -> dict[str, Any]:
    return {
        "kind": "client",
        "id": client.client_id,
        "device_id": client.device_id,
        "name": client.name,
        "type": client.type,
        "volume": client.volume,
    }
