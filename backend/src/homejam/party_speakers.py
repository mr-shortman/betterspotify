"""Speakers behind a bridge that play a party.

The bridge knows nothing of parties: it gets the same commands as for a user. The difference is who decides:
here the timeline of the party does, and a speaker that is too far away from it is sent to the right place.
Every method runs while the caller holds the hub's lock.
"""

from __future__ import annotations

import secrets
from typing import TYPE_CHECKING

from sqlalchemy.orm import Session

from homejam.models import Track
from homejam.outputs import NORMALIZED_KINDS, Offer, OutputItem, ReportStatus, track_out

if TYPE_CHECKING:
    from homejam.party import Party, PartyHub

# Reports this soon after a command may still describe the time before it.
CHECK_AFTER_S = 2.5
# A speaker that is paused by hand this long after the last command leaves the party.
SETTLE_S = 20
# Seeking is audible, so smaller differences stay.
TOLERANCE_MS = 700
MAX_CORRECTIONS = 3
MAX_LEAD_MS = 8000
# A speaker that changes tracks by itself does so this much earlier or later than the timeline at most.
CHANGE_WITHIN_S = 5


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
                self._offer_next(db, party, item)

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
            if not self._goes_on(party, item, entry.id):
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
        item.offers = []
        item.previous_play_id = None
        self._sent(item)
        self.outputs._send(
            item,
            "load",
            item.play_id,
            track=track_out(track, party.duration_ms, self._normalizes(db, party, item)),
            position_ms=self._position(party, item.load_lead_ms),
        )

    def _normalizes(self, db: Session, party: Party, item: OutputItem) -> bool:
        return item.kind in NORMALIZED_KINDS and self.party_hub.hub.normalizes(db, party.host_id)

    def _offer_next(self, db: Session, party: Party, item: OutputItem) -> None:
        """What the speaker goes on with by itself. One that cannot fade has to cut when the others do, which
        only a new track does."""
        if not item.follows or item.play_id is None:
            return
        offer = Offer(secrets.token_hex(8), None, 0, party.line)
        index = party.find(party.next_entry_id) if party.next_entry_id is not None else None
        if index is not None and (item.fades or party.overlap_ms == 0):
            entry = party.queue[index]
            track = db.get(Track, entry.track_id)
            if track is not None:
                duration_ms = self.party_hub.duration_ms(db, track.id)
                offer.track = track_out(track, duration_ms, self._normalizes(db, party, item))
                offer.fade_ms = round(party.overlap_ms)
                offer.entry = entry.id
        self.outputs.offer(item, offer)

    def _goes_on(self, party: Party, item: OutputItem, entry_id: int) -> bool:
        """The timeline reached the next track, and the speaker changes to it at about the same time."""
        offer = item.offers[-1] if item.offers else None
        if item.play_id is None or offer is None or offer.entry != entry_id or offer.track is None:
            return False
        by_itself = party.raw_position(self.party_hub.hub.clock()) < CHANGE_WITHIN_S * 1000
        if offer.position_revision != party.line or not by_itself:
            return False
        item.previous_play_id = item.play_id
        item.play_id = offer.play_id
        item.offers = []
        item.entry = entry_id
        item.corrections = 0
        item.loading = False
        self._sent(item)
        return True

    def _seek(self, party: Party, item: OutputItem) -> None:
        item.loading = False
        self._sent(item)
        self.outputs._send(item, "seek", item.play_id, position_ms=self._position(party, item.seek_lead_ms))

    def _position(self, party: Party, lead_ms: float) -> int:
        return max(0, round(party.raw_position(self.party_hub.hub.clock()) + lead_ms))

    def _sent(self, item: OutputItem) -> None:
        item.last_report_at = self.party_hub.hub.clock()

    def report(
        self, db: Session, item: OutputItem, play_id: str, status: ReportStatus, position_ms: int
    ) -> bool:
        """Whether the report is about something the party told the speaker to play."""
        party = self._party(item)
        since = self.party_hub.hub.clock() - item.last_report_at
        early = any(offer.play_id == play_id for offer in item.offers)
        late = play_id == item.previous_play_id
        current = party.current if party is not None and party.is_playing else None
        if (early or late) and current is None:
            # Paused in the moment between two tracks: the caller stops it, and "play" loads the right one.
            item.play_id = None
            item.entry = -1
            item.offers = []
            item.previous_play_id = None
        elif party is not None and current is not None:
            ended = status in ("ended", "error")
            if early and party.ends_at - self.party_hub.hub.clock() < CHANGE_WITHIN_S and not ended:
                return True
            if late and since < CHANGE_WITHIN_S and not ended:
                return True
            if early or late:
                # It did not go on, or with something else than the party.
                self._load(db, party, item, current.id, current.track_id)
                self._offer_next(db, party, item)
                return True
        if play_id != item.play_id:
            return False
        if party is None:
            return True
        if status in ("ended", "error"):
            # The timeline goes on by itself; the next entry loads the next track.
            item.play_id = None
            item.playing = False
        elif status == "taken_over" or (status == "paused" and party.is_playing and since > SETTLE_S):
            item.play_id = None
            self.party_hub.output_gone(db, item.id)
        elif status == "playing" and party.is_playing and since >= CHECK_AFTER_S:
            self._correct(party, item, position_ms - party.raw_position(self.party_hub.hub.clock()))
        return True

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
        item.offers = []
        item.previous_play_id = None
        if party is not None:
            self._drive(db, party, item)
            self._offer_next(db, party, item)
