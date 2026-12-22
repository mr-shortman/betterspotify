"""The player session of every user: one queue, one position, at most one active target (SPEC §5.2).

`PlayerHub` holds presence, active target and positions in memory and queue and modes in `player_state`.
Endpoints call it from worker threads, the event stream and the tick from the loop, so every public method
takes `lock`. Speakers behind a bridge are driven by `outputs.OutputHub`, which shares the lock.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any, Literal

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from betterspotify.errors import AppError
from betterspotify.events import Event, EventBus
from betterspotify.models import PlayerState, Track, User, UserOutput, utcnow
from betterspotify.outputs import TARGET_TYPES, OutputHub

logger = logging.getLogger(__name__)

TICK_INTERVAL_S = 5
# An active target without a sign of life for this long is lost.
LOST_AFTER_S = 45
# A target that stays paused this long is released.
RELEASE_AFTER_S = 600
# A report this far from the expected position is passed on to the other clients at once.
POSITION_TOLERANCE_MS = 2000
MAX_ERRORS = 3

TargetKind = Literal["client", "output"]
Notice = Literal["target_lost", "taken_over", "play_blocked", "tracks_failed"]


@dataclass
class Client:
    """One open page of the web app."""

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
    was_online: bool = False

    def online(self, now: float) -> bool:
        if self.connections > 0:
            return True
        return self.last_report_at is not None and now - self.last_report_at <= LOST_AFTER_S

    def last_seen(self) -> float:
        return max(self.offline_since or self.connected_at, self.last_report_at or self.connected_at)


@dataclass(frozen=True)
class Target:
    kind: TargetKind
    id: str

    @property
    def output_id(self) -> int:
        return int(self.id)


@dataclass
class PlayerSession:
    user_id: int
    revision: int = 0
    queue_revision: int = 0
    position_revision: int = 0
    queue: list[int] = field(default_factory=list)
    original_queue: list[int] | None = None
    index: int = -1
    context: dict[str, Any] = field(default_factory=lambda: {"type": None, "id": None})
    shuffle: bool = False
    repeat: str = "off"
    is_playing: bool = False
    # Position at `anchor_at`; it runs on from there while `is_playing` and `advancing`.
    position_ms: int = 0
    anchor_at: float = 0.0
    advancing: bool = True
    duration_ms: int | None = None
    active: Target | None = None
    notice: Notice | None = None
    notice_name: str | None = None
    last_action_at: float = float("-inf")
    paused_since: float = 0.0
    # Changes whenever another queue entry becomes current; outputs load a track when it differs.
    entry: int = 0
    errors: int = 0
    # The current play began on another device, which may already have counted it for the history.
    continued: bool = False

    @property
    def track_id(self) -> int | None:
        return self.queue[self.index] if 0 <= self.index < len(self.queue) else None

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
        self.clients: dict[tuple[int, str], Client] = {}
        self.sessions: dict[int, PlayerSession] = {}
        self.outputs = OutputHub(self, bridge_bus)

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
            db.commit()

    async def run(self) -> None:
        while True:
            await asyncio.sleep(TICK_INTERVAL_S)
            try:
                await asyncio.to_thread(self.tick)
            except Exception:
                logger.exception("Player tick failed")

    def tick(self) -> None:
        """Apply the rules "lost" and "released" and notice clients that went offline."""
        with self.lock, self.session_factory() as db:
            now = self.clock()
            for session in list(self.sessions.values()):
                if session.active is None:
                    continue
                if self._is_lost(session, now):
                    self.drop_active(db, session, "target_lost")
                elif not session.is_playing and now - session.paused_since >= RELEASE_AFTER_S:
                    self.drop_active(db, session, None)
            for key, client in list(self.clients.items()):
                self._update_presence(client, now)
                active = self._active_client(client.user_id)
                if not client.was_online and active is not client:
                    del self.clients[key]

    def _is_lost(self, session: PlayerSession, now: float) -> bool:
        assert session.active is not None
        if session.active.kind == "output":
            return self.outputs.is_lost(session, now, LOST_AFTER_S)
        client = self.clients.get((session.user_id, session.active.id))
        if client is None:
            return True
        if session.is_playing:
            return now - (client.last_report_at or client.connected_at) > LOST_AFTER_S
        return client.connections == 0 and now - client.last_seen() > LOST_AFTER_S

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
        session.index = min(state.get("index", -1), len(session.queue) - 1)
        session.context = state.get("context") or session.context
        session.shuffle = bool(state.get("shuffle", False))
        session.repeat = state.get("repeat", "off")
        session.position_ms = state.get("position_ms", 0)
        gone = self._missing(db, session.queue + (session.original_queue or []))
        if gone:
            self._remove_tracks(session, gone, now)
        self._load_duration(db, session)
        return session

    def _missing(self, db: Session, track_ids: Iterable[int]) -> set[int]:
        wanted = set(track_ids)
        if not wanted:
            return set()
        return wanted - set(db.scalars(select(Track.id).where(Track.id.in_(wanted))))

    def _remove_tracks(self, session: PlayerSession, gone: set[int], now: float) -> None:
        queue, index, outcome = without_tracks(session.queue, session.index, session.repeat, gone)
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
            "index": session.index,
            "position_ms": session.position(self.clock()),
            "context": session.context,
            "shuffle": session.shuffle,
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
        data = self.session_out(session)
        self.bus.publish(
            Event("player", data, user_id=session.user_id, private=True, skip_client=skip_client)
        )
        return data

    def session_out(self, session: PlayerSession) -> dict[str, Any]:
        return {
            "revision": session.revision,
            "queue_revision": session.queue_revision,
            "index": session.index,
            "track_id": session.track_id,
            "context": session.context,
            "shuffle": session.shuffle,
            "repeat": session.repeat,
            "is_playing": session.is_playing,
            "position_ms": session.position(self.clock()),
            "position_revision": session.position_revision,
            "duration_ms": session.duration_ms,
            "active": self._target_out(session),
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
        return _client_out(self.clients[(session.user_id, target.id)])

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
        client_id: str,
        device_id: str | None,
        name: str,
        client_type: str,
        volume: float | None,
    ) -> Client:
        """Register an event stream. The client gets the session first of all."""
        with self.lock, self.session_factory() as db:
            now = self.clock()
            client = self.clients.get((user_id, client_id))
            if client is None:
                client = self._client(user_id, client_id)
                client.volume = volume
            renamed = client.name != name
            client.device_id = device_id
            client.name = name
            client.type = client_type
            client.connections += 1
            client.connected_at = now
            session = self.session(db, user_id)
            data = self.session_out(session)
            self.bus.publish(Event("player", data, user_id=user_id, private=True, only_client=client_id))
            if renamed and self._active_client(user_id) is client:
                self.bus.publish(Event("player", data, user_id=user_id, private=True, skip_client=client_id))
            if not self._update_presence(client, now) and renamed:
                self._devices_changed(user_id)
            return client

    def disconnect(self, client: Client) -> None:
        with self.lock:
            now = self.clock()
            client.connections = max(0, client.connections - 1)
            if client.connections == 0:
                client.offline_since = now
            if self.clients.get((client.user_id, client.client_id)) is client:
                self._update_presence(client, now)

    def leave(self, user_id: int, client_id: str) -> None:
        """The page closes. An open stream of it no longer counts."""
        with self.lock, self.session_factory() as db:
            client = self.clients.get((user_id, client_id))
            if client is None:
                return
            if self._active_client(user_id) is client:
                self.drop_active(db, self.sessions[user_id], "target_lost")
            del self.clients[(user_id, client_id)]
            if client.was_online:
                self._devices_changed(user_id)

    def _update_presence(self, client: Client, now: float) -> bool:
        online = client.online(now)
        if online == client.was_online:
            return False
        client.was_online = online
        self._devices_changed(client.user_id)
        return True

    def _devices_changed(self, user_id: int) -> None:
        self.bus.publish(Event("devices", {}, user_id=user_id, private=True))

    def user_deleted(self, user_id: int) -> None:
        with self.lock, self.session_factory() as db:
            session = self.sessions.pop(user_id, None)
            if session is not None:
                self.outputs.release(session)
            for key in [key for key in self.clients if key[0] == user_id]:
                del self.clients[key]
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

            now = self.clock()
            self._apply_changes(db, session, changes, now)
            if not automatic:
                session.last_action_at = now
            if session.is_playing and session.active is None:
                self._client(user_id, client_id)
                self._activate(session, target, now)
            self.outputs.apply(db, session)
            return self.commit(db, session, skip_client=client_id)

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
        for name in ("context", "shuffle", "repeat", "index"):
            if name in changes:
                setattr(session, name, changes[name])
        if "queue" in changes:
            session.queue = list(changes["queue"])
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
            gone = self._missing(db, session.queue + (session.original_queue or []))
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

    def transfer(self, user_id: int, kind: TargetKind, target_id: str) -> dict[str, Any]:
        with self.lock, self.session_factory() as db:
            session = self.session(db, user_id)
            now = self.clock()
            if kind == "client":
                client = self.clients.get((user_id, target_id))
                if client is None:
                    raise AppError(404, "device_not_found", "Device not found")
                online = client.online(now)
            else:
                if not target_id.isdecimal() or db.get(UserOutput, (user_id, int(target_id))) is None:
                    raise AppError(404, "device_not_found", "Device not found")
                online = self.outputs.is_online(int(target_id))
            if not online:
                raise AppError(409, "device_offline", "Device is not reachable")
            target = Target(kind, target_id)
            if session.active == target:
                return self.session_out(session)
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
            return self.commit(db, session)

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
            if volume != client.volume:
                client.volume = volume
                self._volume_changed(user_id, volume, skip_client=client_id)
            if position_revision == session.position_revision:
                expected = session.position(now)
                if duration_ms:
                    session.duration_ms = duration_ms
                session.advancing = is_playing
                session.set_position(position_ms, now)
                self.save(db, session)
                db.commit()
                if abs(expected - position_ms) > POSITION_TOLERANCE_MS:
                    self.publish_position(session, skip_client=client_id)
            return self.session_out(session)

    def publish_position(self, session: PlayerSession, skip_client: str | None = None) -> None:
        self.bus.publish(
            Event(
                "player",
                self.session_out(session),
                user_id=session.user_id,
                private=True,
                skip_client=skip_client,
            )
        )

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
            self._volume_changed(user_id, volume)

    def _volume_changed(self, user_id: int, volume: float | None, skip_client: str | None = None) -> None:
        self.bus.publish(
            Event("player_volume", {"volume": volume}, user_id=user_id, private=True, skip_client=skip_client)
        )

    def output_volume_changed(self, output_id: int, volume: float | None) -> None:
        for session in self.sessions.values():
            if session.active == Target("output", str(output_id)):
                self._volume_changed(session.user_id, volume)

    def devices(self, user_id: int) -> list[dict[str, Any]]:
        """Online browser devices, one entry per device with its active or newest client, then outputs."""
        with self.lock, self.session_factory() as db:
            now = self.clock()
            session = self.session(db, user_id)
            active = self._active_client(user_id)
            chosen: dict[str, Client] = {}
            for client in self.clients.values():
                if client.user_id != user_id or not client.online(now):
                    continue
                key = client.device_id or client.client_id
                known = chosen.get(key)
                if known is None or client is active or (known is not active and _newer(client, known)):
                    chosen[key] = client
            browsers = [
                _client_out(client) | {"online": True, "active": client is active, "is_group": False}
                for client in sorted(chosen.values(), key=lambda item: item.name.casefold())
            ]
            return browsers + self.outputs.devices(db, session)

    def track_deleted(self, track_id: int) -> None:
        """Drop the track from every loaded session; sessions not in memory do it when they are loaded."""
        with self.lock, self.session_factory() as db:
            now = self.clock()
            for session in list(self.sessions.values()):
                if track_id not in session.queue and track_id not in (session.original_queue or []):
                    continue
                self._remove_tracks(session, {track_id}, now)
                self._load_duration(db, session)
                self.outputs.apply(db, session)
                self.commit(db, session)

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
        if index is None:
            session.set_playing(False, now)
            session.set_position(0, now)
            return
        session.index = index
        self.enter(db, session, now)

    def _next_index(self, db: Session, session: PlayerSession, repeat_one: bool) -> int | None:
        if repeat_one and session.repeat == "one":
            return session.index
        ready = set(
            db.scalars(select(Track.id).where(Track.id.in_(set(session.queue)), Track.status == "ready"))
        )
        order = list(range(session.index + 1, len(session.queue)))
        if session.repeat == "all":
            order += range(session.index + 1)
        return next((index for index in order if session.queue[index] in ready), None)

    def normalizes(self, db: Session, user_id: int) -> bool:
        user = db.get(User, user_id)
        return user is not None and user.normalize_volume


def _newer(client: Client, other: Client) -> bool:
    return client.connected_at >= other.connected_at


def _client_out(client: Client) -> dict[str, Any]:
    return {
        "kind": "client",
        "id": client.client_id,
        "device_id": client.device_id,
        "name": client.name,
        "type": client.type,
        "volume": client.volume,
    }
