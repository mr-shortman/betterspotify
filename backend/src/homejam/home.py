"""Home page: what the user heard last and where it came from, what is new, and suggestions."""

from __future__ import annotations

import random
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.orm import Session, selectinload

from homejam.models import Album, Artist, Like, PlayHistory, Playlist, PlaylistFollow, Track, User
from homejam.playlists import PlaylistOut, can_see, playlist_outs
from homejam.radio import RadioRefOut
from homejam.schemas import AlbumOut, ApiModel, TrackOut, album_outs, track_outs
from homejam.suggestions import SimilarSongs, suggest
from homejam.visibility import in_library, visible_to

RECENTLY_PLAYED_LIMIT = 20
RECENTLY_ADDED_LIMIT = 20
PLAYLISTS_LIMIT = 10
REDISCOVER_LIMIT = 20
REDISCOVER_MIN_PLAYS = 3
REDISCOVER_DAYS = 30
RECENT_LIMIT = 20
RECENT_ARTISTS_LIMIT = 12
# So many plays are looked at for the two rows above.
RECENT_PLAYS = 1000
# Songs without a place of their own (search, library, queue, party): so many of them in a row are shown.
# Otherwise an evening with the shuffled library would push out everything else.
SINGLES_PER_RUN = 3
RUN_GAP = timedelta(hours=1)


class RecentOut(ApiModel):
    """Something the user heard; the field with the name of the type is set. Liked songs have none."""

    type: Literal["playlist", "album", "radio", "liked", "track"]
    playlist: PlaylistOut | None = None
    album: AlbumOut | None = None
    radio: RadioRefOut | None = None
    track: TrackOut | None = None


class RecentArtistOut(ApiModel):
    id: int
    name: str
    # Of the song of the artist that was heard last: artists have no picture.
    cover_id: str | None


class SimilarRowOut(ApiModel):
    seed: TrackOut
    tracks: list[TrackOut]


class HomeOut(ApiModel):
    # Single songs, for apps from before 2026-12-25; the others use `recent`.
    recently_played: list[TrackOut]
    recent: list[RecentOut]
    recent_artists: list[RecentArtistOut]
    recently_added: list[TrackOut]
    playlists: list[PlaylistOut]
    rediscover: list[TrackOut]
    # Suggestions (`suggestions.py`).
    similar: list[SimilarRowOut]
    albums: list[AlbumOut]
    unheard: list[TrackOut]
    # Good songs to begin a radio with.
    radio_songs: list[TrackOut]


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


@dataclass(frozen=True)
class _Play:
    played_at: datetime
    context_type: str | None
    context_id: int | None
    track_id: int
    artist_id: int
    album_id: int | None
    cover_id: str | None
    # Not only borrowed by a radio.
    kept: bool


def _plays(db: Session, user: User) -> list[_Play]:
    rows = db.execute(
        select(
            PlayHistory.played_at,
            PlayHistory.context_type,
            PlayHistory.context_id,
            Track.id,
            Track.artist_id,
            Track.album_id,
            Track.cover_id,
            Track.temporary_until.is_(None),
        )
        .join(Track, Track.id == PlayHistory.track_id)
        .where(PlayHistory.user_id == user.id, visible_to(user.id))
        .order_by(desc(PlayHistory.played_at), desc(PlayHistory.id))
        .limit(RECENT_PLAYS)
    )
    return [_Play(*row) for row in rows]


type _Place = tuple[str, int]


def _places(plays: Sequence[_Play], albums: Collection[int]) -> dict[_Place, datetime]:
    """Where the music came from with the time of the last play, the newest first. `albums` have more than one
    song: a song that was not started from anywhere counts for its album, one without stays a song."""
    places: dict[_Place, datetime] = {}
    singles = 0
    before: datetime | None = None
    for play in plays:
        if before is not None and before - play.played_at > RUN_GAP:
            singles = 0
        before = play.played_at
        place: _Place | None = None
        match play.context_type:
            case ("playlist" | "radio") as kind if play.context_id is not None:
                place = (kind, play.context_id)
            # The album of the song instead of the one that was opened: albums are merged and renamed.
            case "album" if play.album_id is not None and play.kept:
                place = ("album", play.album_id)
            case "liked":
                place = ("liked", 0)
            case "artist":
                # Stands in the row of the artists.
                singles = 0
                continue
        if place is not None:
            singles = 0
            places.setdefault(place, play.played_at)
        elif play.kept:
            in_album = play.album_id is not None and play.album_id in albums
            place = ("album", play.album_id or 0) if in_album else ("track", play.track_id)
            if place not in places and singles < SINGLES_PER_RUN:
                singles += 1
                places[place] = play.played_at
    return places


def _recent(
    db: Session, user: User, plays: Sequence[_Play], radios: Sequence[RadioRefOut]
) -> list[RecentOut]:
    """Playlists, albums, radios and single songs, each once. What was deleted or hidden drops out."""
    sizes = select(Track.album_id).where(Track.album_id.is_not(None), in_library(user.id))
    albums = {
        id_ for id_ in db.scalars(sizes.group_by(Track.album_id).having(func.count() > 1)) if id_ is not None
    }
    places = _places(plays, albums)

    def ids(kind: str) -> list[int]:
        return [id_ for type_, id_ in places if type_ == kind]

    playlists = [
        playlist
        for playlist in db.scalars(select(Playlist).where(Playlist.id.in_(ids("playlist"))))
        # SQLite gives the id of a deleted playlist to a new one.
        if can_see(playlist, user) and places["playlist", playlist.id] >= playlist.created_at
    ]
    listed = {radio.seed_track_id: radio for radio in radios}
    in_albums = select(Track.album_id).where(Track.album_id.in_(ids("album")), in_library(user.id))
    known: dict[str, Collection[int | None]] = {
        "playlist": {playlist.id for playlist in playlists},
        "album": set(db.scalars(in_albums)),
        "radio": set(listed),
        "liked": {0},
        "track": set(ids("track")),
    }
    shown = [(type_, id_) for type_, id_ in places if id_ in known[type_]][:RECENT_LIMIT]
    wanted = set(shown)
    playlist_of = {
        out.id: out for out in playlist_outs(db, [p for p in playlists if ("playlist", p.id) in wanted], user)
    }
    album_rows = db.scalars(select(Album).where(Album.id.in_([i for type_, i in shown if type_ == "album"])))
    album_of = {out.id: out for out in album_outs(db, list(album_rows), user)}
    track_of = _tracks(db, user, [id_ for type_, id_ in shown if type_ == "track"])
    result = []
    for type_, id_ in shown:
        match type_:
            case "playlist":
                result.append(RecentOut(type="playlist", playlist=playlist_of[id_]))
            case "album":
                result.append(RecentOut(type="album", album=album_of[id_]))
            case "radio":
                result.append(RecentOut(type="radio", radio=listed[id_]))
            case "liked":
                result.append(RecentOut(type="liked"))
            case "track" if id_ in track_of:
                result.append(RecentOut(type="track", track=track_of[id_]))
    return result


def _recent_artists(db: Session, plays: Sequence[_Play]) -> list[RecentArtistOut]:
    covers: dict[int, str | None] = {}
    for play in plays:
        if not play.kept:
            continue
        if play.artist_id not in covers and len(covers) == RECENT_ARTISTS_LIMIT:
            continue
        covers[play.artist_id] = covers.get(play.artist_id) or play.cover_id
    names = dict(db.execute(select(Artist.id, Artist.name).where(Artist.id.in_(covers))).all())
    return [RecentArtistOut(id=id_, name=names[id_], cover_id=cover) for id_, cover in covers.items()]


def _tracks(db: Session, user: User, ids: Collection[int]) -> dict[int, TrackOut]:
    rows = db.scalars(select(Track).where(Track.id.in_(ids), visible_to(user.id)).options(*_track_options()))
    return {track.id: track for track in track_outs(db, list(rows), user)}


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


def home_rows(
    db: Session,
    user: User,
    now: datetime,
    *,
    radios: Sequence[RadioRefOut] = (),
    sound: SimilarSongs | None = None,
) -> HomeOut:
    """The home page of `user`; `now` decides the rediscover cutoff and what is drawn for the day.
    `radios` are those that stand among the playlists."""
    plays = _plays(db, user)
    added = _recently_added(db, user)
    suggested = suggest(
        db,
        user,
        now,
        sound,
        recently_added=[track.id for track in added],
        radio_seeds=[radio.seed_track_id for radio in radios],
    )
    ids = [*suggested.unheard, *suggested.radio_songs]
    for seed, similar in suggested.similar:
        ids += [seed, *similar]
    tracks = _tracks(db, user, ids)
    albums = {album.id: album for album in db.scalars(select(Album).where(Album.id.in_(suggested.albums)))}
    return HomeOut(
        recently_played=track_outs(db, _recently_played(db, user), user),
        recent=_recent(db, user, plays, radios),
        recent_artists=_recent_artists(db, plays),
        recently_added=track_outs(db, added, user),
        playlists=playlist_outs(db, _library_playlists(db, user), user),
        rediscover=track_outs(db, _rediscover(db, user, now), user),
        similar=[
            SimilarRowOut(seed=tracks[seed], tracks=[tracks[id_] for id_ in similar])
            for seed, similar in suggested.similar
        ],
        albums=album_outs(db, [albums[id_] for id_ in suggested.albums], user),
        unheard=[tracks[id_] for id_ in suggested.unheard],
        radio_songs=[tracks[id_] for id_ in suggested.radio_songs],
    )
