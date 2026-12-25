"""The songs that the smart shuffle adds to a playlist or to the liked songs: from the library of the user
and only when an analyzer knows the songs (`mood.py`).

Finding them takes a moment, so it happens after the answer to the app and without the lock of the
sessions."""

from __future__ import annotations

import random
from collections.abc import Collection
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from homejam import mood, shuffle
from homejam.models import Like, PlaylistTrack, Track, User, utcnow
from homejam.player import PlayerHub
from homejam.radio_rules import RANK_BASE, bare_title
from homejam.sound import SoundHub

# So many songs of the list are asked what goes with them.
SEEDS = 20
# Not every song is analyzed, so more of them are looked at.
SEED_TRIES = 3 * SEEDS
# Chance picks from this many times the songs needed; more of them would let in what hardly fits.
CHOICE = 3
MIN_CHOICE = 15


class SmartShuffle:
    """`random` is an attribute tests replace."""

    def __init__(self, session_factory: sessionmaker[Session], player: PlayerHub, sound: SoundHub) -> None:
        self._session_factory = session_factory
        self._player = player
        self._sound = sound
        self.random = random.Random()

    def refresh(self, user_id: int) -> None:
        """The user wants another number of suggestions."""
        with self._player.lock, self._session_factory() as db:
            session = self._player.session(db, user_id)
            session.wants_suggestions = session.takes_suggestions
        self.fill(user_id)

    def fill(self, user_id: int) -> None:
        """Adds songs to the queue of the user when it waits for them."""
        with self._player.lock, self._session_factory() as db:
            session = self._player.session(db, user_id)
            if not session.wants_suggestions:
                return
            session.wants_suggestions = False
            context, own = dict(session.context), list(session.original_queue or [])
        with self._session_factory() as db:
            user = db.get(User, user_id)
            if user is None:
                return
            every = user.smart_shuffle_every
            suggestions = self._suggestions(db, user_id, context, own, len(own) // every + 1)
        with self._player.lock, self._session_factory() as db:
            session = self._player.session(db, user_id)
            # Whatever else happened meanwhile, the songs still go with the same list.
            if session.takes_suggestions and session.context == context:
                self._player.mix_in(db, session, suggestions, every)

    def _suggestions(
        self, db: Session, user_id: int, context: dict[str, Any], own: list[int], needed: int
    ) -> list[int]:
        """The queue holds only what can play, and at most 1000 songs; the list may have more."""
        if context["type"] == "playlist":
            members = select(PlaylistTrack.track_id).where(PlaylistTrack.playlist_id == context["id"])
        else:
            members = select(Like.track_id).where(Like.user_id == user_id)
        listed = {*own, *db.scalars(members)}
        tried = self.random.sample(own, min(SEED_TRIES, len(own)))
        seeds = list(db.scalars(select(Track).where(Track.id.in_(tried)).order_by(Track.id)))
        self.random.shuffle(seeds)
        found = self._without_same(db, mood.fitting(self._sound, db, user_id, seeds, SEEDS), listed)
        places = {track_id: at for at, track_id in enumerate(found[: max(MIN_CHOICE, CHOICE * needed)])}
        fresh = shuffle.weights(db, user_id, utcnow())
        return shuffle.draw(
            list(places),
            lambda track_id: fresh.get(track_id, 1.0) / (RANK_BASE + places[track_id]),
            self.random.random,
        )

    def _without_same(self, db: Session, track_ids: list[int], listed: Collection[int]) -> list[int]:
        """Without what is in the list, also as another version, and without two versions of one song."""
        if not track_ids:
            return []
        titles = {
            track_id: bare_title(title)
            for track_id, title in db.execute(
                select(Track.id, Track.title).where(Track.id.in_({*track_ids, *listed}))
            )
        }
        there = {titles[track_id] for track_id in listed if track_id in titles}
        result = []
        for track_id in track_ids:
            if track_id not in listed and titles[track_id] not in there:
                there.add(titles[track_id])
                result.append(track_id)
        return result
