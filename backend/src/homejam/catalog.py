"""Artist/album identity and the FTS5 search index.

Every write path that creates, edits, merges or deletes tracks, artists or albums uses these functions.
None of them commits; the caller owns the transaction.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Sequence
from pathlib import Path

import sqlalchemy
from sqlalchemy import insert, literal, or_, select
from sqlalchemy.orm import Session

from homejam import paths
from homejam.config import Settings
from homejam.fuzzy import FuzzyQuery, closest, levenshtein, normalize_name
from homejam.metadata import split_guests
from homejam.models import Album, AlbumFavorite, Artist, Track
from homejam.visibility import ID_CHUNK, in_library


def _identity(name: str) -> str:
    """The normalized name, or the name itself when it only has symbols (artist `!!!`, album `÷`)."""
    return normalize_name(name) or name.strip().casefold()


def get_or_create_artist(db: Session, name: str) -> Artist:
    """Match by normalized name; an existing artist's name never changes. Flushes so the id is set.
    Guests (`A feat. B`) are no part of the artist: `metadata.title_with_guests` puts them into the title."""
    name = split_guests(name)[0]
    normalized = _identity(name)
    if not normalized:
        raise ValueError(f"artist name is empty after normalization: {name!r}")
    artist = db.scalar(select(Artist).where(Artist.name_normalized == normalized))
    if artist is not None:
        return artist
    artist = Artist(name=name.strip(), name_normalized=normalized)
    db.add(artist)
    db.flush()
    return artist


def get_or_create_album(db: Session, artist: Artist, title: str, year: int | None = None) -> Album:
    """Match by (artist_id, title_normalized); an existing album's year is only filled, never overwritten."""
    normalized = _identity(title)
    if not normalized:
        raise ValueError(f"album title is empty after normalization: {title!r}")
    album = db.scalar(select(Album).where(Album.artist_id == artist.id, Album.title_normalized == normalized))
    if album is not None:
        if year is not None and album.year is None:
            album.year = year
        return album
    album = Album(title=title.strip(), title_normalized=normalized, artist_id=artist.id, year=year)
    db.add(album)
    return album


def _id_params(ids: Sequence[int]) -> dict[str, int]:
    return {f"id_{index}": track_id for index, track_id in enumerate(ids)}


def _id_placeholders(ids: Sequence[int]) -> str:
    return ", ".join(f":id_{index}" for index in range(len(ids)))


def _remove_fts_rows(db: Session, ids: Sequence[int]) -> None:
    if not ids:
        return
    params = _id_params(ids)
    db.execute(sqlalchemy.text(f"DELETE FROM tracks_fts WHERE rowid IN ({_id_placeholders(ids)})"), params)


def reindex_tracks(db: Session, track_ids: Iterable[int]) -> None:
    """Replace the FTS rows of these tracks with current values; deleted track ids just disappear."""
    all_ids = list(track_ids)
    db.flush()
    for start in range(0, len(all_ids), ID_CHUNK):
        _reindex(db, all_ids[start : start + ID_CHUNK])


def _reindex(db: Session, ids: Sequence[int]) -> None:
    _remove_fts_rows(db, ids)
    params = _id_params(ids)
    db.execute(
        sqlalchemy.text(
            "INSERT INTO tracks_fts (rowid, title, artist, album) "
            "SELECT t.id, t.title, a.name, COALESCE(al.title, '') FROM tracks t "
            "JOIN artists a ON a.id = t.artist_id "
            "LEFT JOIN albums al ON al.id = t.album_id "
            f"WHERE t.id IN ({_id_placeholders(ids)})"
        ),
        params,
    )


def remove_from_index(db: Session, track_ids: Iterable[int]) -> None:
    ids = list(track_ids)
    _remove_fts_rows(db, ids)


def delete_fingerprints(db: Session) -> None:
    """Delete what is known about the sound of audio that no track has any more."""
    db.flush()
    for table in ("fingerprints", "fingerprint_failures"):
        db.execute(
            sqlalchemy.text(f"DELETE FROM {table} WHERE audio_id NOT IN (SELECT youtube_id FROM tracks)")
        )


def delete_orphans(db: Session) -> None:
    """Delete albums without tracks, then artists without tracks and without albums, and fingerprints."""
    delete_fingerprints(db)
    db.execute(
        sqlalchemy.text(
            "DELETE FROM albums WHERE id NOT IN (SELECT album_id FROM tracks WHERE album_id IS NOT NULL)"
        )
    )
    db.execute(
        sqlalchemy.text(
            "DELETE FROM artists WHERE id NOT IN (SELECT artist_id FROM tracks) "
            "AND id NOT IN (SELECT artist_id FROM albums)"
        )
    )


def is_source_shared(db: Session, youtube_id: str, except_ids: Collection[int]) -> bool:
    """Whether another track has the same source. Files belong to the source, not to the track, so private and
    shared tracks with one source use the same files."""
    statement = select(Track.id).where(Track.youtube_id == youtube_id, Track.id.not_in(except_ids))
    return db.scalar(statement.limit(1)) is not None


def _is_cover_needed(db: Session, cover_id: str, except_ids: Collection[int]) -> bool:
    """Whether another track shows this cover, or could because it came with its audio (`track_covers.py`)."""
    statement = select(Track.id).where(
        or_(Track.cover_id == cover_id, Track.youtube_id == cover_id, Track.source_id == cover_id),
        Track.id.not_in(except_ids),
    )
    return db.scalar(statement.limit(1)) is not None


def own_files(db: Session, settings: Settings, tracks: Sequence[Track]) -> list[Path]:
    """The audio and cover files that nobody needs without these tracks. The whole audio of a cut track can
    also belong to the uncut track and to other cuts."""
    ids = {track.id for track in tracks}
    files: list[str] = []
    covers = {id for track in tracks for id in (track.youtube_id, track.source_id, track.cover_id) if id}
    for cover_id in covers:
        if not _is_cover_needed(db, cover_id, ids):
            files += [paths.cover_rel_path(cover_id, size) for size in paths.COVER_SIZES]
    for track in tracks:
        is_own_cut = track.source_id is not None and not is_source_shared(db, track.youtube_id, ids)
        if is_own_cut and track.file_path is not None:
            files.extend([track.file_path, paths.flac_rel_path(track.youtube_id)])
        whole = track.source_id or track.youtube_id
        others = select(Track.id).where(
            or_(Track.youtube_id == whole, Track.source_id == whole), Track.id.not_in(ids)
        )
        if db.scalar(others.limit(1)) is None:
            files.extend(
                [paths.audio_rel_path(whole), paths.flac_rel_path(whole), paths.original_rel_path(whole)]
            )
    return [paths.absolute(settings, file) for file in files]


def delete_tracks(db: Session, settings: Settings, tracks: Sequence[Track]) -> None:
    """Delete tracks with their files, and the albums and artists that only they had."""
    for file in own_files(db, settings, tracks):
        file.unlink(missing_ok=True)
    remove_from_index(db, [track.id for track in tracks])
    for track in tracks:
        db.delete(track)
    delete_orphans(db)


def merge_artists(db: Session, source: Artist, target: Artist) -> list[int]:
    """Move all albums and tracks of `source` to `target`, merging albums by normalized title and
    deleting the source artist. Returns the ids of all moved tracks; does not commit."""
    if source.id == target.id:
        return []
    source_albums = list(db.scalars(select(Album).where(Album.artist_id == source.id)))
    for album in source_albums:
        target_album = db.scalar(
            select(Album).where(
                Album.artist_id == target.id, Album.title_normalized == album.title_normalized
            )
        )
        if target_album is not None:
            if target_album.year is None and album.year is not None:
                target_album.year = album.year
            for track in db.scalars(select(Track).where(Track.album_id == album.id)):
                track.album_id = target_album.id
                track.album = target_album
            db.execute(
                insert(AlbumFavorite)
                .prefix_with("OR IGNORE")
                .from_select(
                    ["user_id", "album_id", "created_at"],
                    select(AlbumFavorite.user_id, literal(target_album.id), AlbumFavorite.created_at).where(
                        AlbumFavorite.album_id == album.id
                    ),
                )
            )
            db.delete(album)
        else:
            album.artist_id = target.id
            album.artist = target
    db.flush()
    tracks = list(db.scalars(select(Track).where(Track.artist_id == source.id)))
    moved_ids = [track.id for track in tracks]
    for track in tracks:
        track.artist_id = target.id
        track.artist = target
    db.flush()
    db.delete(source)
    db.flush()
    reindex_tracks(db, moved_ids)
    return moved_ids


def fuzzy_distance(a: str, b: str) -> int:
    return levenshtein(normalize_name(a), normalize_name(b))


def fts_query(text: str) -> str | None:
    """Normalize into words, quote each and turn it into a prefix search; None when there are no words."""
    words = normalize_name(text).split()
    if not words:
        return None
    return " ".join(f'"{word}"*' for word in words)


def search_track_ids(db: Session, user_id: int, text: str, limit: int) -> list[int]:
    """Ids of the tracks in the library of the user matching the text, best bm25 rank first."""
    query = fts_query(text)
    if query is None:
        return []
    rows = db.execute(
        sqlalchemy.text(
            "SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH :query AND rowid NOT IN "
            "(SELECT id FROM tracks WHERE private_to IS NOT NULL AND private_to != :user_id "
            "OR temporary_until IS NOT NULL) "
            "ORDER BY bm25(tracks_fts) LIMIT :limit"
        ),
        {"query": query, "user_id": user_id, "limit": limit},
    ).scalars()
    return list(rows)


def search_track_ids_fuzzy(
    db: Session,
    user_id: int,
    text: str,
    limit: int,
    exclude: Collection[int] = (),
    careful: bool = False,
) -> list[int]:
    """Ids of the tracks in the library of the user whose title, artist and album match the text despite typos
    (`fuzzy.FuzzyQuery`), closest first, then newest first; ids in `exclude` are skipped."""
    query = FuzzyQuery(text, careful)
    if not query.enabled or limit <= 0:
        return []
    skipped = set(exclude)
    rows = db.execute(
        select(Track.id, Track.title, Artist.name, Album.title)
        .join(Artist, Artist.id == Track.artist_id)
        .outerjoin(Album, Album.id == Track.album_id)
        .where(in_library(user_id))
        .order_by(Track.added_at.desc(), Track.id.desc())
    )
    scored: list[tuple[int, int]] = []
    for track_id, title, artist, album in rows:
        if track_id in skipped:
            continue
        score = query.score(title, artist, album)
        if score is not None:
            scored.append((score, track_id))
    return closest(scored, limit)
