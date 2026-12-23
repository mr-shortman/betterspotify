"""Home page rows: recently played, recently added, library playlists, rediscover."""

from __future__ import annotations

import random
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.orm import Session, selectinload

from betterspotify.models import Like, PlayHistory, Playlist, PlaylistFollow, Track, User
from betterspotify.playlists import PlaylistOut, playlist_outs
from betterspotify.schemas import ApiModel, TrackOut, track_outs
from betterspotify.visibility import in_library, visible_to

RECENTLY_PLAYED_LIMIT = 20
RECENTLY_ADDED_LIMIT = 20
PLAYLISTS_LIMIT = 10
REDISCOVER_LIMIT = 20
REDISCOVER_MIN_PLAYS = 3
REDISCOVER_DAYS = 30


class HomeOut(ApiModel):
    recently_played: list[TrackOut]
    recently_added: list[TrackOut]
    playlists: list[PlaylistOut]
    rediscover: list[TrackOut]


def _track_options() -> tuple[Any, ...]:
    return (
        selectinload(Track.artist),
        selectinload(Track.album),
        selectinload(Track.added_by_user),
    )


def _recently_played(db: Session, user: User) -> list[Track]:
    """The user's history, distinct tracks at their latest play, newest first; deleted tracks drop out."""
    rows = db.execute(
        select(PlayHistory.track_id.label("track_id"))
        .where(PlayHistory.user_id == user.id)
        .group_by(PlayHistory.track_id)
        .order_by(desc(func.max(PlayHistory.played_at)), desc(PlayHistory.track_id))
        .limit(RECENTLY_PLAYED_LIMIT)
    )
    track_ids = [row.track_id for row in rows]
    tracks = {
        track.id: track
        for track in db.scalars(
            select(Track).where(Track.id.in_(track_ids), visible_to(user.id)).options(*_track_options())
        )
    }
    return [tracks[track_id] for track_id in track_ids if track_id in tracks]


def _recently_added(db: Session, user: User) -> list[Track]:
    """Ready tracks of all users and the private ones of `user`, newest added first."""
    return list(
        db.scalars(
            select(Track)
            .where(Track.status == "ready", in_library(user.id))
            .order_by(desc(Track.added_at), desc(Track.id))
            .limit(RECENTLY_ADDED_LIMIT)
            .options(*_track_options())
        )
    )


def _library_playlists(db: Session, user: User) -> list[Playlist]:
    """Own and followed playlists, most recently updated first."""
    followed_ids = select(PlaylistFollow.playlist_id).where(PlaylistFollow.user_id == user.id)
    return list(
        db.scalars(
            select(Playlist)
            .where(or_(Playlist.owner_id == user.id, Playlist.id.in_(followed_ids)))
            .order_by(desc(Playlist.updated_at), Playlist.id.desc())
            .limit(PLAYLISTS_LIMIT)
        )
    )


def _rediscover(db: Session, user: User, now: datetime) -> list[Track]:
    """Ready tracks played >= 3 times or liked, last play more than 30 days ago (liked and never
    played: liked more than 30 days ago). Stable random order for one UTC day (seed: user id + date)."""
    plays = (
        select(
            PlayHistory.track_id.label("track_id"),
            func.count().label("play_count"),
            func.max(PlayHistory.played_at).label("last_play"),
        )
        .where(PlayHistory.user_id == user.id)
        .group_by(PlayHistory.track_id)
        .subquery()
    )
    likes = (
        select(Like.track_id.label("track_id"), Like.created_at.label("liked_at"))
        .where(Like.user_id == user.id)
        .subquery()
    )
    cutoff = now - timedelta(days=REDISCOVER_DAYS)
    candidates = list(
        db.scalars(
            select(Track)
            .join(plays, plays.c.track_id == Track.id, isouter=True)
            .join(likes, likes.c.track_id == Track.id, isouter=True)
            .where(
                Track.status == "ready",
                in_library(user.id),
                or_(plays.c.play_count >= REDISCOVER_MIN_PLAYS, likes.c.track_id.isnot(None)),
                or_(
                    plays.c.last_play < cutoff,
                    and_(plays.c.track_id.is_(None), likes.c.liked_at < cutoff),
                ),
            )
            .options(*_track_options())
        )
    )
    candidates.sort(key=lambda track: track.id)
    random.Random(f"{user.id}-{now.date().isoformat()}").shuffle(candidates)
    return candidates[:REDISCOVER_LIMIT]


def home_rows(db: Session, user: User, now: datetime) -> HomeOut:
    """The four home rows for `user`; `now` decides the rediscover cutoff and the daily seed."""
    recent = _recently_played(db, user)
    added = _recently_added(db, user)
    playlists = _library_playlists(db, user)
    rediscover = _rediscover(db, user, now)
    return HomeOut(
        recently_played=track_outs(db, recent, user),
        recently_added=track_outs(db, added, user),
        playlists=playlist_outs(db, playlists, user),
        rediscover=track_outs(db, rediscover, user),
    )
