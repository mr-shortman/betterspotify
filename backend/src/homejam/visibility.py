"""Who may see a track. A private track (`tracks.private_to`) exists only for the user who imported it; for
everybody else, admins included, it is as if it did not exist.

Every query that shows, counts, plays or compares tracks for a user has to use `visible_to`, and `in_library`
when it is about what the user has: songs a radio loaded for them can be played, but are in no list until
they are kept (`temporary.py`)."""

from collections.abc import Collection, Iterable, Iterator, Sequence
from typing import cast

from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.orm import Session

from homejam.errors import AppError
from homejam.events import changed, publish_after_commit, track_event
from homejam.models import Album, Radio, RadioFeedback, Track, User, utcnow

# SQLite allows 32,766 values in one statement; CSV imports can have more tracks.
ID_CHUNK = 10_000


def visible_to(user_id: int) -> ColumnElement[bool]:
    return or_(Track.private_to.is_(None), Track.private_to == user_id)


def in_library(user_id: int) -> ColumnElement[bool]:
    return and_(visible_to(user_id), Track.temporary_until.is_(None))


def is_visible(track: Track, user_id: int) -> bool:
    return track.private_to is None or track.private_to == user_id


def get_visible_track(db: Session, track_id: int, user_id: int) -> Track:
    return get_visible_track_for_any(db, track_id, (user_id,))


def get_visible_track_for_any(db: Session, track_id: int, user_ids: Collection[int]) -> Track:
    """A stream belongs to one user or to the users playing on a bridge."""
    track = db.get(Track, track_id)
    if track is None or (track.private_to is not None and track.private_to not in user_ids):
        raise AppError(404, "track_not_found", "Track not found")
    return track


def is_artist_visible(db: Session, artist_id: int, user_id: int) -> bool:
    """Whether the user sees a track of the artist, or one on an album of the artist."""
    albums = select(Album.id).where(Album.artist_id == artist_id)
    statement = select(Track.id).where(
        or_(Track.artist_id == artist_id, Track.album_id.in_(albums)), visible_to(user_id)
    )
    return db.scalar(statement.limit(1)) is not None


def wants_private(user: User, private: bool | None) -> bool:
    """What an import asks for; without an answer (shortcut, older apps) the user's default decides."""
    return user.import_private if private is None else private


def keep_track(db: Session, track: Track, private: bool) -> bool:
    """A song of the radio becomes a normal track of the library, shared or private like an import; False
    when it already is one. It may still be loading. It stays private while the library has the same source:
    joining the two would stop the music. The caller commits."""
    user_id = track.private_to
    if track.temporary_until is None or user_id is None:
        return False
    track.temporary_until = None
    track.added_at = utcnow()
    remember_radio_song(db, user_id, track.youtube_id, "kept")
    if not private and track.status != "failed":
        shared = select(Track.id).where(Track.youtube_id == track.youtube_id, Track.private_to.is_(None))
        if db.scalar(shared.limit(1)) is None:
            track.private_to = None
    db.flush()
    publish_after_commit(db, track_event(track), changed("radio", user_id))
    return True


def remember_radio_song(
    db: Session, user_id: int, youtube_id: str, result: str, played_ms: int = 0, seed_id: str | None = None
) -> None:
    """What a user did with a song of the radio. A song that was kept stays that."""
    row = db.get(RadioFeedback, (user_id, youtube_id))
    if row is None:
        seed_id = seed_id or _radio_with(db, user_id, youtube_id)
        row = RadioFeedback(user_id=user_id, youtube_id=youtube_id, seed_id=seed_id, played_ms=0)
        row.result = result
        db.add(row)
    elif row.result != "kept":
        row.result = result
    if seed_id is not None:
        row.seed_id = seed_id
    row.played_ms = max(row.played_ms, played_ms)
    row.updated_at = utcnow()


def _radio_with(db: Session, user_id: int, youtube_id: str) -> str | None:
    """The video of the radio that suggested the song, the last one if there are several."""
    radios = select(Radio.state).where(Radio.user_id == user_id).order_by(Radio.updated_at.desc())
    for state in db.scalars(radios):
        if any(entry["youtube_id"] == youtube_id for entry in state["entries"]):
            return cast(str | None, state["seed"]["youtube_id"])
    return None


def _chunks(youtube_ids: Iterable[str]) -> Iterator[list[str]]:
    unique = list(dict.fromkeys(youtube_ids))
    return (unique[start : start + ID_CHUNK] for start in range(0, len(unique), ID_CHUNK))


def existing_track_ids(db: Session, user_id: int, youtube_ids: Sequence[str]) -> dict[str, int]:
    """Id of the track in the library of the user per YouTube id, any status: the one with the whole audio,
    else a cut."""
    found: dict[str, int] = {}
    for chunk in _chunks(youtube_ids):
        for column in (Track.source_id, Track.youtube_id):  # the later ones replace the earlier ones
            rows = db.execute(
                select(column, Track.id)
                .where(column.in_(chunk), in_library(user_id))
                .order_by(Track.private_to.is_not(None), Track.id.desc())
            )
            found.update({youtube_id: track_id for youtube_id, track_id in rows if youtube_id is not None})
    return found


def usable_tracks(
    db: Session,
    user_id: int,
    youtube_ids: Sequence[str],
    private: bool,
    *,
    cuts: bool = True,
    keep: bool = True,
) -> dict[str, Track]:
    """The tracks an import uses instead of new ones. The user's own private track always counts. A shared
    one counts for a private import only when it is ready: loading it would show everybody what was imported.
    With `cuts` a ready cut of a video counts where its whole audio is missing. An import keeps what the
    radio had loaded; only the radio itself asks without `keep`."""
    shared: ColumnElement[bool] = Track.private_to.is_(None)
    if private:
        shared = shared & (Track.status == "ready")
    statement = (
        select(Track)
        .where(or_(shared, Track.private_to == user_id))
        .order_by(Track.private_to.is_(None) if private else Track.private_to.is_not(None), Track.id)
    )
    found: dict[str, Track] = {}
    for chunk in _chunks(youtube_ids):
        for track in db.scalars(statement.where(Track.youtube_id.in_(chunk))):
            found.setdefault(track.youtube_id, track)
        if cuts:
            for track in db.scalars(statement.where(Track.source_id.in_(chunk), Track.status == "ready")):
                found.setdefault(track.source_id or "", track)
    if keep:
        for track in found.values():
            keep_track(db, track, private)
    return found
