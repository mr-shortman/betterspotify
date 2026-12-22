"""Speakers behind a bridge that play a party.

The bridge knows nothing of parties: it gets the same commands as for a user. The difference is who decides:
here the timeline of the party does, and a speaker that is too far away from it is sent to the right place.
Every method runs while the caller holds the hub's lock.
"""

from __future__ import annotations

import secrets
from typing import TYPE_CHECKING

from sqlalchemy.orm import Session

from betterspotify.models import Track
from betterspotify.outputs import NORMALIZED_KINDS, OutputItem, ReportStatus

if TYPE_CHECKING:
    from betterspotify.party import Party, PartyHub

# Reports this soon after a command may still describe the time before it.
CHECK_AFTER_S = 2.5
# A speaker that is paused by hand this long after the last command leaves the party.
SETTLE_S = 20
# Seeking is audible, so smaller differences stay.
TOLERANCE_MS = 700
MAX_CORRECTIONS = 3
MAX_LEAD_MS = 8000


class PartySpeakers:
    def __init__(self, party_hub: PartyHub) -> None:
        self.party_hub = party_hub
        self.outputs = party_hub.hub.outputs

    def _party(self, item: OutputItem) -> Party | None:
        return self.party_hub.parties.get(item.party_id or "")

    def drive(self, db: Session, party: Party) -> None:
        for speaker in party.speakers:
            item = self.outputs.items.get(int(speaker.id)) if speaker.kind == "output" else None
            if item is not None and item.party_id == party.id:
                self._drive(db, party, item)

    def _drive(self, db: Session, party: Party, item: OutputItem) -> None:
        entry = party.current
        if entry is None or not party.is_playing:
            if item.play_id is not None and item.playing:
                item.playing = False
                self._sent(item)
                self.outputs._send(item, "pause", item.play_id)
            return
        same_line = item.entry == entry.id and item.position_revision == party.line
        if item.play_id is None and same_line:
            return  # It has reached the end, or cannot play the track.
        if item.play_id is None or item.entry != entry.id:
            self._load(db, party, item, entry.id, entry.track_id)
        elif not same_line:
            item.position_revision = party.line
            item.corrections = 0
            self._seek(party, item)
            if not item.playing:
                self.outputs._send(item, "play", item.play_id)
        item.playing = True

    def _load(self, db: Session, party: Party, item: OutputItem, entry_id: int, track_id: int) -> None:
        track = db.get(Track, track_id)
        if track is None:
            return
        item.play_id = secrets.token_hex(8)
        item.entry = entry_id
        item.position_revision = party.line
        item.corrections = 0
        item.loading = True
        self._sent(item)
        normalize = item.kind in NORMALIZED_KINDS and self.party_hub.hub.normalizes(db, party.host_id)
        self.outputs._send(
            item,
            "load",
            item.play_id,
            track={
                "id": track.id,
                "youtube_id": track.youtube_id,
                "title": track.title,
                "artist": track.artist.name,
                "album": track.album.title if track.album is not None else None,
                "duration_ms": party.duration_ms,
                "gain_db": track.gain_db if normalize else None,
            },
            position_ms=self._position(party, item.load_lead_ms),
        )

    def _seek(self, party: Party, item: OutputItem) -> None:
        item.loading = False
        self._sent(item)
        self.outputs._send(item, "seek", item.play_id, position_ms=self._position(party, item.seek_lead_ms))

    def _position(self, party: Party, lead_ms: float) -> int:
        return max(0, round(party.raw_position(self.party_hub.hub.clock()) + lead_ms))

    def _sent(self, item: OutputItem) -> None:
        item.last_report_at = self.party_hub.hub.clock()

    def report(self, db: Session, item: OutputItem, status: ReportStatus, position_ms: int) -> None:
        party = self._party(item)
        if party is None:
            return
        since = self.party_hub.hub.clock() - item.last_report_at
        if status in ("ended", "error"):
            # The timeline goes on by itself; the next entry loads the next track.
            item.play_id = None
            item.playing = False
        elif status == "taken_over" or (status == "paused" and party.is_playing and since > SETTLE_S):
            item.play_id = None
            self.party_hub.output_gone(db, item.id)
        elif status == "playing" and party.is_playing and since >= CHECK_AFTER_S:
            self._correct(party, item, position_ms - party.raw_position(self.party_hub.hub.clock()))

    def _correct(self, party: Party, item: OutputItem, error_ms: float) -> None:
        if abs(error_ms) <= TOLERANCE_MS or item.corrections >= MAX_CORRECTIONS:
            return
        if item.loading:
            item.load_lead_ms = min(MAX_LEAD_MS, max(0.0, item.load_lead_ms - error_ms))
        else:
            item.seek_lead_ms = min(MAX_LEAD_MS, max(0.0, item.seek_lead_ms - error_ms))
        item.corrections += 1
        self._seek(party, item)

    def take(self, db: Session, party: Party, output_id: int) -> None:
        """The output leaves whoever used it and belongs to the party."""
        hub = self.party_hub.hub
        item = self.outputs.items[output_id]
        previous = self.outputs._session_of(item)
        if previous is not None:
            hub.drop_active(db, previous, "taken_over")
        if item.party_id is not None:
            self.party_hub.output_gone(db, output_id)
        item.party_id = party.id
        item.entry = -1

    def release(self, output_id: int) -> None:
        item = self.outputs.items.get(output_id)
        if item is None or item.party_id is None:
            return
        if item.play_id is not None:
            self.outputs._send(item, "stop", item.play_id)
        item.clear()

    def reconnected(self, db: Session, item: OutputItem) -> None:
        """The bridge was away and may have missed anything."""
        party = self._party(item)
        item.entry = -1
        item.play_id = None
        item.playing = False
        if party is not None:
            self._drive(db, party, item)
