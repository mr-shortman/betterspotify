"""Speakers and local outputs behind a bridge: what is online, who uses it, what comes next.

A part of `player.PlayerHub`: every method runs while the caller holds the hub's lock, except the ones the
bridge API calls directly, which take it themselves. Commands reach the bridge through its event stream.
"""

from __future__ import annotations

import logging
import secrets
from dataclasses import asdict, dataclass, field
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from homejam.events import Event, EventBus, changed
from homejam.models import Bridge, Output, PlayHistory, Track, User, UserOutput, utcnow
from homejam.visibility import is_visible

if TYPE_CHECKING:
    from homejam.player import PlayerHub, PlayerSession

logger = logging.getLogger(__name__)

TARGET_TYPES = {"local": "player", "cast": "cast", "sonos": "sonos", "dlna": "dlna", "snapcast": "snapcast"}
# The bridge decodes for these itself, so the gain does not move the real volume of the speaker.
NORMALIZED_KINDS = ("local", "snapcast")
# How long a report may contradict the last command before it counts as something done at the speaker.
SETTLE_S = 5
SETTLE_LOAD_S = 20
SETTLE_POSITION_MS = 3000
POSITION_TOLERANCE_MS = 2000
# Time between two "playing" reports counts as heard, at most this much per report.
MAX_HEARD_STEP_S = 10
MIN_PLAY_MS = 30000
# Two tracks overlap by at most this part of the shorter one, the same as in `player/crossfade.ts`.
MAX_OVERLAP = 1 / 3
# So many tracks named in advance are remembered: the speaker may begin one while another is on its way to it.
KNOWN_OFFERS = 8

ReportStatus = Literal["playing", "paused", "ended", "error", "taken_over"]


def crossfade_ms(seconds: int, duration_ms: float | None, next_ms: float | None) -> float:
    """How long two tracks overlap, like `crossfadeMs` in `player/crossfade.ts`."""
    if seconds <= 0 or not duration_ms:
        return 0
    return min(seconds * 1000, min(duration_ms, next_ms or duration_ms) * MAX_OVERLAP)


@dataclass
class Offer:
    """The track the bridge goes on with by itself when the current one is over; `track` None: it stops."""

    play_id: str
    track: dict[str, Any] | None
    fade_ms: int
    # The position was moved after the offer when this differs from the session.
    position_revision: int
    # For parties: the entry of the queue.
    entry: int | None = None

    def same(self, other: Offer) -> bool:
        return (self.track, self.fade_ms, self.position_revision, self.entry) == (
            other.track,
            other.fade_ms,
            other.position_revision,
            other.entry,
        )


@dataclass
class OutputItem:
    """A known output and, while somebody uses it, what it was told to play."""

    id: int
    bridge_id: int
    external_id: str
    kind: str
    name: str
    model: str | None
    is_group: bool
    online: bool = False
    offline_since: float = 0.0
    volume: float | None = None
    volume_until: float = 0.0
    user_id: int | None = None
    play_id: str | None = None
    entry: int = -1
    position_revision: int = -1
    playing: bool = False
    # The connected bridge has this `play_id`: it was sent or reported since the bridge connected.
    synced: bool = False
    # A jump that could not be sent because the bridge was away.
    missed_seek: bool = False
    settle_until: float = 0.0
    last_report_at: float = 0.0
    heard_ms: int = 0
    heard_at: float | None = None
    counted: bool = False
    # The party that plays here instead of a session; `party_speakers.py` drives the output then.
    party_id: str | None = None
    # How much later than the command the sound starts, learned from the reports.
    load_lead_ms: float = 0.0
    seek_lead_ms: float = 0.0
    corrections: int = 0
    loading: bool = False
    # The bridge can go on to the next track by itself, and let two tracks overlap.
    follows: bool = False
    fades: bool = False
    # What the bridge was told about the next track, the newest last.
    offers: list[Offer] = field(default_factory=list)
    # In a party: the play before the current one, which the speaker may still be at.
    previous_play_id: str | None = None

    def clear(self) -> None:
        self.user_id = None
        self.party_id = None
        self.play_id = None
        self.playing = False
        self.synced = False
        self.missed_seek = False
        self.heard_at = None
        self.offers = []
        self.previous_play_id = None


@dataclass
class BridgeConnection:
    bridge_id: int
    # The outputs a bridge reports first after connecting are compared with what should play.
    reconciled: bool = False


class OutputHub:
    def __init__(self, hub: PlayerHub, bus: EventBus) -> None:
        self.hub = hub
        self.bus = bus
        self.items: dict[int, OutputItem] = {}
        self.connections: dict[int, BridgeConnection] = {}

    # --- state of the outputs -----------------------------------------------------------------------

    def load(self, db: Session) -> None:
        for row in db.scalars(select(Output)).all():
            self._remember(row)

    def _remember(self, row: Output) -> OutputItem:
        item = self.items.get(row.id)
        if item is None:
            item = OutputItem(
                id=row.id,
                bridge_id=row.bridge_id,
                external_id=row.external_id,
                kind=row.kind,
                name=row.name,
                model=row.model,
                is_group=row.is_group,
                offline_since=self.hub.clock(),
            )
            self.items[row.id] = item
        item.name = row.name
        item.model = row.model
        item.is_group = row.is_group
        return item

    def is_online(self, output_id: int) -> bool:
        item = self.items.get(output_id)
        return item is not None and item.online

    def listeners(self, bridge_id: int) -> set[int]:
        """The users whose music plays on the bridge; it gets their private tracks."""
        with self.hub.lock:
            return {item.user_id for item in self._of_bridge(bridge_id) if item.user_id is not None}

    def online_ids(self) -> set[int]:
        with self.hub.lock:
            return {item.id for item in self.items.values() if item.online}

    def bridge_online(self, bridge_id: int) -> bool:
        return bridge_id in self.connections

    def devices(self, db: Session, session: PlayerSession) -> list[dict[str, Any]]:
        rows = db.scalars(
            select(Output)
            .join(UserOutput, UserOutput.output_id == Output.id)
            .where(UserOutput.user_id == session.user_id)
            .order_by(Output.name.collate("NOCASE"), Output.id)
        ).all()
        active = session.active
        result = []
        for row in rows:
            item = self._remember(row)
            result.append(
                {
                    "kind": "output",
                    "id": str(row.id),
                    "device_id": None,
                    "name": row.name,
                    "type": TARGET_TYPES[row.kind],
                    "volume": item.volume,
                    "online": item.online,
                    "active": active is not None and active.kind == "output" and active.output_id == row.id,
                    "is_group": row.is_group,
                    "last_seen_at": None,
                    "party": True,
                }
            )
        return result

    # --- bridges --------------------------------------------------------------------------------------

    def connect(self, bridge_id: int) -> BridgeConnection:
        """The event stream of a bridge opened; an older one of the same bridge no longer counts."""
        with self.hub.lock:
            connection = BridgeConnection(bridge_id)
            self.connections[bridge_id] = connection
            for item in self._of_bridge(bridge_id):
                item.synced = False
            self._changed()
            return connection

    def disconnect(self, connection: BridgeConnection) -> None:
        with self.hub.lock:
            if self.connections.get(connection.bridge_id) is not connection:
                return
            del self.connections[connection.bridge_id]
            for item in self._of_bridge(connection.bridge_id):
                self._set_online(item, False)
            with self.hub.session_factory() as db:
                bridge = db.get(Bridge, connection.bridge_id)
                if bridge is not None:
                    bridge.last_seen_at = utcnow()
                    db.commit()
            self._changed()

    def _of_bridge(self, bridge_id: int) -> list[OutputItem]:
        return [item for item in self.items.values() if item.bridge_id == bridge_id]

    def _set_online(self, item: OutputItem, online: bool) -> None:
        if item.online and not online:
            item.offline_since = self.hub.clock()
        item.online = online

    def _changed(self) -> None:
        """Outputs and bridges are visible to several users; the event itself carries nothing."""
        self.hub.bus.publish(changed("devices"))

    def set_outputs(self, bridge_id: int, outputs: list[dict[str, Any]]) -> None:
        """The complete list of a bridge. An output that is missing in it is offline."""
        with self.hub.lock, self.hub.session_factory() as db:
            bridge = db.get(Bridge, bridge_id)
            if bridge is None:
                return
            now = utcnow()
            rows = {row.external_id: row for row in db.scalars(_outputs_of(bridge_id))}
            seen: set[str] = set()
            for data in outputs:
                external_id = data["external_id"]
                if external_id in seen:
                    continue
                seen.add(external_id)
                row = rows.get(external_id)
                if row is None:
                    row = Output(bridge_id=bridge_id, external_id=external_id, kind=data["kind"])
                    db.add(row)
                row.kind = data["kind"]
                row.name = data["name"]
                row.model = data["model"]
                row.is_group = data["is_group"]
                row.last_seen_at = now
                created = external_id not in rows
                db.flush()
                if created and row.kind == "local":
                    db.add(UserOutput(user_id=bridge.owner_id, output_id=row.id, created_at=now))
                item = self._remember(row)
                item.follows = data["follows"]
                item.fades = data["fades"]
                self._set_online(item, bridge_id in self.connections)
                self._reported_volume(item, data["volume"])
            db.commit()
            for item in self._of_bridge(bridge_id):
                if item.external_id not in seen:
                    self._set_online(item, False)
            connection = self.connections.get(bridge_id)
            if connection is not None and not connection.reconciled:
                connection.reconciled = True
                self._reconcile(db, bridge_id)
            self._changed()

    def _reconcile(self, db: Session, bridge_id: int) -> None:
        """After a reconnect: outputs that still play the wanted track only get what differs."""
        for item in self._of_bridge(bridge_id):
            # Nobody knows whether the last one arrived.
            item.offers = []
            if item.party_id is not None:
                self.hub.party.speakers.reconnected(db, item)
                continue
            session = self._session_of(item)
            if session is None or item.play_id is None:
                continue
            if item.synced:
                if item.missed_seek:
                    item.position_revision = -1
                self.apply(db, session)
            elif session.is_playing:
                self.apply(db, session, reload=True)
                self.hub.commit(db, session)
            else:
                item.clear()

    def forget_deleted_bridges(self, db: Session) -> None:
        """Bridges deleted in the database: end their streams and the music on their outputs."""
        existing = set(db.scalars(select(Bridge.id)))
        known = {item.bridge_id for item in self.items.values()} | set(self.connections)
        for bridge_id in known - existing:
            for item in self._of_bridge(bridge_id):
                self._drop_sessions(db, item, None)
                self.hub.party.output_gone(db, item.id)
                del self.items[item.id]
            self.connections.pop(bridge_id, None)
            self.bus.close_streams(bridge_id)
        self._changed()

    def bridges_deleted(self) -> None:
        with self.hub.lock, self.hub.session_factory() as db:
            self.forget_deleted_bridges(db)

    def removed_from_account(self, user_id: int, output_id: int) -> None:
        """The user may no longer use the output: stop their music on it."""
        with self.hub.lock, self.hub.session_factory() as db:
            item = self.items.get(output_id)
            if item is not None:
                self._drop_sessions(db, item, user_id)
                self.hub.party.output_gone(db, output_id, user_id)

    def _drop_sessions(self, db: Session, item: OutputItem, user_id: int | None) -> None:
        for session in list(self.hub.sessions.values()):
            active = session.active
            if active is None or active.kind != "output" or active.output_id != item.id:
                continue
            if user_id is None or session.user_id == user_id:
                self.hub.drop_active(db, session, "target_lost" if user_id is None else None)

    def delete_unused(self, db: Session, cutoff: Any) -> int:
        """Outputs not seen since `cutoff` that are in nobody's account; online ones count as seen now."""
        with self.hub.lock:
            online = {item.id for item in self.items.values() if item.online}
            for row in db.scalars(select(Output).where(Output.id.in_(online))):
                row.last_seen_at = utcnow()
            db.flush()
            unused = list(
                db.scalars(
                    select(Output.id).where(
                        Output.last_seen_at < cutoff, Output.id.not_in(select(UserOutput.output_id))
                    )
                )
            )
            db.execute(delete(Output).where(Output.id.in_(unused)))
            db.commit()
            for output_id in unused:
                self.items.pop(output_id, None)
            return len(unused)

    # --- commands -------------------------------------------------------------------------------------

    def _send(self, item: OutputItem, action: str, play_id: str | None, **values: Any) -> None:
        data = {"external_id": item.external_id, "action": action, "play_id": play_id, **values}
        self.bus.publish(Event("command", data, user_id=item.bridge_id, private=True))

    def _session_of(self, item: OutputItem) -> PlayerSession | None:
        """The session that plays on the output."""
        session = self.hub.sessions.get(item.user_id) if item.user_id is not None else None
        if session is None or session.active is None or session.active.kind != "output":
            return None
        return session if session.active.output_id == item.id else None

    def _item_of(self, session: PlayerSession) -> OutputItem | None:
        if session.active is None or session.active.kind != "output":
            return None
        return self.items[session.active.output_id]

    def apply(self, db: Session, session: PlayerSession, *, reload: bool = False) -> None:
        """Make the active output play what the session says."""
        item = self._item_of(session)
        if item is None:
            return
        self._drive(db, session, item, reload)
        self._offer_next(db, session, item)

    def _offer_next(self, db: Session, session: PlayerSession, item: OutputItem) -> None:
        """Tell the bridge what follows, as far as it does not know: nobody can change tracks without a gap,
        or let them overlap, when the server names the next one only after the end."""
        if not item.follows or item.play_id is None or item.user_id != session.user_id:
            return
        current, following = self.hub.tracks_in_a_row(db, session)
        offer = Offer(secrets.token_hex(8), None, 0, session.position_revision)
        if following is not None:
            normalize = item.kind in NORMALIZED_KINDS and self.hub.normalizes(db, session.user_id)
            offer.track = track_out(following, _duration_ms(following), normalize)
            user = db.get(User, session.user_id)
            if item.fades and user is not None and current is not None and following.id != current.id:
                offer.fade_ms = round(
                    crossfade_ms(user.crossfade_s, _duration_ms(current), _duration_ms(following))
                )
        self.offer(item, offer)

    def offer(self, item: OutputItem, offer: Offer) -> None:
        if item.offers and item.offers[-1].same(offer):
            return
        if not item.offers and offer.track is None:
            return
        item.offers = [*item.offers, offer][-KNOWN_OFFERS:]
        following = None if offer.track is None else {"play_id": offer.play_id, "track": offer.track}
        self._send(item, "next", item.play_id, following=following, fade_ms=offer.fade_ms)

    def _drive(self, db: Session, session: PlayerSession, item: OutputItem, reload: bool) -> None:
        loaded = item.user_id == session.user_id and item.play_id is not None
        same_entry = loaded and item.entry == session.entry and not reload
        if not session.is_playing:
            if loaded and not same_entry:
                self._stop(item)
            elif loaded:
                if item.playing:
                    item.playing = False
                    self._settle(item, SETTLE_S)
                    self._send(item, "pause", item.play_id)
                self._seek(item, session)
            return
        if not same_entry:
            self._load_track(db, session, item)
            return
        self._seek(item, session)
        if not item.playing:
            now = self.hub.clock()
            item.playing = True
            item.last_report_at = now
            self._settle(item, SETTLE_S)
            self._send(item, "play", item.play_id)

    def _settle(self, item: OutputItem, seconds: float) -> None:
        item.settle_until = max(item.settle_until, self.hub.clock() + seconds)

    def _seek(self, item: OutputItem, session: PlayerSession) -> None:
        if item.position_revision == session.position_revision:
            return
        item.position_revision = session.position_revision
        item.missed_seek = not self.bridge_online(item.bridge_id)
        item.heard_at = None
        self._settle(item, SETTLE_S)
        position = session.position(self.hub.clock())
        self._send(item, "seek", item.play_id, position_ms=position)

    def _load_track(self, db: Session, session: PlayerSession, item: OutputItem) -> None:
        now = self.hub.clock()
        while True:
            track = db.get(Track, session.track_id) if session.track_id is not None else None
            if track is not None and track.status == "ready" and is_visible(track, session.user_id):
                break
            self.hub.advance(db, session, failed=True)
            if not session.is_playing:
                if item.user_id == session.user_id:
                    self._stop(item)
                return
        previous = self._session_of(item)
        if previous is not None and previous is not session:
            self.hub.drop_active(db, previous, "taken_over")
        if item.party_id is not None:
            self.hub.party.output_gone(db, item.id)
        position = session.position(now)
        if item.user_id != session.user_id or item.entry != session.entry:
            # Moved here from another device: from the threshold on the other side has counted the play.
            item.counted = session.continued and position >= _threshold_ms(track)
            item.heard_ms = position if session.continued and not item.counted else 0
        item.user_id = session.user_id
        item.play_id = secrets.token_hex(8)
        item.entry = session.entry
        item.position_revision = session.position_revision
        item.playing = True
        item.synced = self.bridge_online(item.bridge_id)
        item.missed_seek = False
        item.last_report_at = now
        item.heard_at = None
        item.offers = []
        item.settle_until = now + SETTLE_LOAD_S
        normalize = item.kind in NORMALIZED_KINDS and self.hub.normalizes(db, session.user_id)
        self._send(
            item,
            "load",
            item.play_id,
            track=track_out(track, _duration_ms(track), normalize),
            position_ms=position,
        )

    def _stop(self, item: OutputItem) -> None:
        self._send(item, "stop", item.play_id)
        item.clear()

    def release(self, session: PlayerSession) -> None:
        """The session leaves its output."""
        item = self._item_of(session)
        if item is not None and item.user_id == session.user_id:
            if item.play_id is not None:
                self._stop(item)
            item.clear()

    def restarted(self, session: PlayerSession) -> None:
        """The current track starts again from the beginning: a new play for the history."""
        item = self._item_of(session)
        if item is not None and item.user_id == session.user_id:
            item.heard_ms = 0
            item.counted = False

    def set_volume(self, output_id: int, volume: float) -> bool:
        item = self.items[output_id]
        if item.volume is None:
            return False
        item.volume = volume
        item.volume_until = self.hub.clock() + SETTLE_S
        self._send(item, "volume", item.play_id, volume=volume)
        return True

    # --- after a server restart -----------------------------------------------------------------------

    def stored(self, session: PlayerSession) -> dict[str, Any] | None:
        """What `player_state` keeps so that a speaker plays on through a server restart."""
        item = self._item_of(session)
        if item is None or not session.is_playing or item.user_id != session.user_id:
            return None
        stored: dict[str, Any] = {
            "id": item.id,
            "play_id": item.play_id,
            "counted": item.counted,
            "heard_ms": item.heard_ms,
        }
        if item.offers:
            stored["next"] = asdict(item.offers[-1])
        return stored

    def resume(self, session: PlayerSession, stored: dict[str, Any]) -> bool:
        from homejam.player import Target

        item = self.items.get(stored.get("id", -1))
        if item is None or item.user_id is not None or session.track_id is None:
            return False
        now = self.hub.clock()
        session.active = Target("output", str(item.id))
        session.is_playing = True
        session.anchor_at = now
        item.user_id = session.user_id
        item.play_id = stored.get("play_id")
        item.entry = session.entry
        item.position_revision = session.position_revision
        item.playing = True
        item.last_report_at = now
        item.settle_until = now + SETTLE_LOAD_S
        item.counted = bool(stored.get("counted"))
        item.heard_ms = int(stored.get("heard_ms") or 0)
        if isinstance(stored.get("next"), dict):
            item.offers = [Offer(**stored["next"])]
        return True

    # --- reports --------------------------------------------------------------------------------------

    def is_lost(self, session: PlayerSession, now: float, limit_s: float) -> bool:
        item = self._item_of(session)
        assert item is not None
        if session.is_playing:
            return now - item.last_report_at > limit_s
        return not item.online and now - item.offline_since > limit_s

    def _reported_volume(self, item: OutputItem, volume: float | None) -> None:
        if volume is None or volume == item.volume or self.hub.clock() < item.volume_until:
            return
        item.volume = volume
        self.hub.output_volume_changed(item.id, volume)

    def report(
        self,
        bridge_id: int,
        external_id: str,
        play_id: str | None,
        status: ReportStatus,
        position_ms: int,
        duration_ms: int | None,
        volume: float | None,
    ) -> None:
        with self.hub.lock, self.hub.session_factory() as db:
            item = next((i for i in self._of_bridge(bridge_id) if i.external_id == external_id), None)
            if item is None:
                return
            self._reported_volume(item, volume)
            if play_id is None:
                return
            if item.party_id is not None and self.hub.party.speakers.report(
                db, item, play_id, status, position_ms
            ):
                return
            session = self._session_of(item)
            offer = next((o for o in item.offers if o.play_id == play_id), None)
            if session is not None and offer is not None:
                self._went_on(db, session, item, offer, position_ms)
            if play_id != item.play_id or session is None:
                if status in ("playing", "paused"):
                    self._send(item, "stop", play_id)
                return
            now = self.hub.clock()
            item.last_report_at = now
            connection = self.connections.get(bridge_id)
            if status in ("playing", "paused") and connection is not None and not connection.reconciled:
                # Only tells what survived the interruption; `_reconcile` sends what differs.
                item.synced = True
                item.playing = status == "playing"
                if item.playing and session.is_playing and not item.missed_seek:
                    session.set_position(position_ms, now)
            elif status in ("ended", "error"):
                item.play_id = None
                item.heard_ms = 0
                item.counted = False
                session.continued = False
                self.hub.advance(db, session, failed=status == "error")
                self.apply(db, session)
                self.hub.commit(db, session)
            elif status == "taken_over":
                item.play_id = None
                self.hub.drop_active(db, session, "taken_over")
            else:
                self._playing_report(db, session, item, status == "playing", position_ms, duration_ms, now)

    def _went_on(
        self, db: Session, session: PlayerSession, item: OutputItem, offer: Offer, position_ms: int
    ) -> None:
        """The first report of a track the bridge began by itself. Usually the session follows; when the user
        did something at the same moment, the speaker does."""
        now = self.hub.clock()
        moved_meanwhile = offer.position_revision != session.position_revision
        current = offer is item.offers[-1]
        item.play_id = offer.play_id
        item.offers = []
        if not moved_meanwhile:
            item.heard_ms = 0
            item.heard_at = None
            item.counted = False
            self.hub.advance(db, session, failed=False)
        track = db.get(Track, session.track_id) if session.track_id is not None else None
        if moved_meanwhile or not current or offer.track is None or not _is_audio_of(offer.track, track):
            if session.is_playing:
                self._load_track(db, session, item)
            else:
                self._stop(item)
        else:
            item.entry = session.entry
            item.position_revision = session.position_revision
            item.synced = self.bridge_online(item.bridge_id)
            item.missed_seek = False
            item.settle_until = 0.0
            item.last_report_at = now
            item.playing = session.is_playing
            session.set_position(position_ms, now)
            if not session.is_playing:
                # Paused a moment too late: the command was for the track before.
                self._settle(item, SETTLE_S)
                self._send(item, "pause", item.play_id)
        self._offer_next(db, session, item)
        self.hub.commit(db, session)

    def _playing_report(
        self,
        db: Session,
        session: PlayerSession,
        item: OutputItem,
        playing: bool,
        position_ms: int,
        duration_ms: int | None,
        now: float,
    ) -> None:
        counted = self._count_heard(db, session, item, playing, now)
        # What follows may have changed without anybody touching the session: a song got ready, a setting.
        self._offer_next(db, session, item)
        self._apply_report(db, session, item, playing, position_ms, duration_ms, now)
        if counted:
            self.hub.bus.publish(changed("history", session.user_id))

    def _apply_report(
        self,
        db: Session,
        session: PlayerSession,
        item: OutputItem,
        playing: bool,
        position_ms: int,
        duration_ms: int | None,
        now: float,
    ) -> None:
        """Always commits."""
        if duration_ms:
            session.duration_ms = duration_ms
        expected = session.position(now)
        contradicts = playing != session.is_playing or abs(position_ms - expected) > SETTLE_POSITION_MS
        if contradicts and now < item.settle_until:
            db.commit()
            return
        item.settle_until = 0.0
        if playing and position_ms > 0:
            session.errors = 0
        changed = playing != session.is_playing
        session.set_playing(playing, now)
        session.set_position(position_ms, now)
        item.playing = playing
        if changed:
            session.revision += 1
            session.last_action_at = now
            self.hub.commit(db, session)
            return
        self.hub.save(db, session)
        db.commit()
        if abs(position_ms - expected) > POSITION_TOLERANCE_MS:
            self.hub.publish_session(session)

    def _count_heard(
        self, db: Session, session: PlayerSession, item: OutputItem, playing: bool, now: float
    ) -> bool:
        """Whether the play was counted right now."""
        if not playing:
            item.heard_at = None
            return False
        if item.heard_at is not None:
            item.heard_ms += round(min(now - item.heard_at, MAX_HEARD_STEP_S) * 1000)
        item.heard_at = now
        track = db.get(Track, session.track_id) if session.track_id is not None else None
        if item.counted or track is None or item.heard_ms < _threshold_ms(track):
            return False
        item.counted = True
        context_type, context_id = session.source
        db.add(
            PlayHistory(
                user_id=session.user_id,
                track_id=track.id,
                played_at=utcnow(),
                played_ms=item.heard_ms,
                context_type=context_type,
                context_id=context_id,
            )
        )
        self.hub.heard(db, session, track.id, item.heard_ms)
        return True


def track_out(track: Track, duration_ms: int | None, normalize: bool) -> dict[str, Any]:
    """A track as the bridge gets it."""
    return {
        "id": track.id,
        "youtube_id": track.youtube_id,
        "title": track.title,
        "artist": track.artist.name,
        "album": track.album.title if track.album is not None else None,
        "duration_ms": duration_ms,
        "gain_db": track.gain_db if normalize else None,
    }


def _is_audio_of(data: dict[str, Any], track: Track | None) -> bool:
    return track is not None and (data["id"], data["youtube_id"]) == (track.id, track.youtube_id)


def _duration_ms(track: Track) -> int | None:
    return track.duration_s * 1000 if track.duration_s is not None else None


def _outputs_of(bridge_id: int) -> Any:
    return select(Output).where(Output.bridge_id == bridge_id)


def _threshold_ms(track: Track) -> int:
    return min(MIN_PLAY_MS, track.duration_s * 500) if track.duration_s is not None else MIN_PLAY_MS
