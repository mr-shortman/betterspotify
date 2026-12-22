"""Artist/album identity and the FTS5 search index (SPEC §4, appendix A).

Every write path that creates, edits, merges or deletes tracks, artists or albums uses these functions.
None of them commits; the caller owns the transaction.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Collection, Iterable, Sequence

import sqlalchemy
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from betterspotify import paths
from betterspotify.config import Settings
from betterspotify.models import Album, Artist, Track


def normalize_name(name: str) -> str:
    """NFKD, drop combining characters, casefold, every run of non-alphanumeric characters becomes a space."""
    decomposed = unicodedata.normalize("NFKD", name)
    without_marks = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    spaced = "".join(ch if ch.isalnum() else " " for ch in without_marks.casefold())
    return " ".join(spaced.split())


def _identity(name: str) -> str:
    """The normalized name, or the name itself when it only has symbols (artist `!!!`, album `÷`)."""
    return normalize_name(name) or name.strip().casefold()


def get_or_create_artist(db: Session, name: str) -> Artist:
    """Match by normalized name; an existing artist's name never changes. Flushes so the id is set."""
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
    ids = list(track_ids)
    db.flush()
    _remove_fts_rows(db, ids)
    if not ids:
        return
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


def delete_orphans(db: Session) -> None:
    """Delete albums without tracks, then artists without tracks and without albums."""
    db.flush()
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


def delete_tracks(db: Session, settings: Settings, tracks: Sequence[Track]) -> None:
    """Delete tracks with their files, and the albums and artists that only they had."""
    for track in tracks:
        if track.file_path is not None:
            paths.absolute(settings, track.file_path).unlink(missing_ok=True)
        for size in paths.COVER_SIZES:
            paths.absolute(settings, paths.cover_rel_path(track.youtube_id, size)).unlink(missing_ok=True)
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


def levenshtein(a: str, b: str) -> int:
    """Edit distance between two strings: insertions, deletions, substitutions and adjacent swaps
    each cost one."""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    two_rows_back: list[int] | None = None
    previous = list(range(len(b) + 1))
    for i, char_a in enumerate(a, 1):
        current = [i]
        for j, char_b in enumerate(b, 1):
            cost = 0 if char_a == char_b else 1
            value = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
            if two_rows_back is not None and i > 1 and j > 1 and char_a == b[j - 2] and a[i - 2] == char_b:
                value = min(value, two_rows_back[j - 2] + 1)
            current.append(value)
        two_rows_back = previous
        previous = current
    return previous[-1]


def fuzzy_distance(a: str, b: str) -> int:
    return levenshtein(normalize_name(a), normalize_name(b))


def fuzzy_threshold(normalized_query: str) -> int:
    """One typo up to 9 characters, two from 10."""
    return max(1, len(normalized_query) // 5)


def fts_query(text: str) -> str | None:
    """Normalize into words, quote each and turn it into a prefix search; None when there are no words."""
    words = normalize_name(text).split()
    if not words:
        return None
    return " ".join(f'"{word}"*' for word in words)


def search_track_ids(db: Session, text: str, limit: int) -> list[int]:
    """Track ids matching the text, best bm25 rank first."""
    query = fts_query(text)
    if query is None:
        return []
    rows = db.execute(
        sqlalchemy.text(
            "SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH :query "
            "ORDER BY bm25(tracks_fts) LIMIT :limit"
        ),
        {"query": query, "limit": limit},
    ).scalars()
    return list(rows)


def search_track_ids_fuzzy(db: Session, text: str, limit: int, exclude: Collection[int] = ()) -> list[int]:
    """Track ids whose title, artist or album is within the typo threshold, closest first,
    then newest first; ids in `exclude` are skipped."""
    query = normalize_name(text)
    if not query or limit <= 0:
        return []
    threshold = fuzzy_threshold(query)
    skipped = set(exclude)
    tracks = db.scalars(select(Track).options(selectinload(Track.artist), selectinload(Track.album)))
    scored: list[tuple[int, Track]] = []
    for track in tracks:
        if track.id in skipped:
            continue
        distances = [
            levenshtein(query, normalize_name(track.title)),
            levenshtein(query, track.artist.name_normalized),
        ]
        if track.album is not None:
            distances.append(levenshtein(query, track.album.title_normalized))
        distance = min(distances)
        if distance <= threshold:
            scored.append((distance, track))
    scored.sort(key=lambda pair: (pair[1].added_at, pair[1].id), reverse=True)
    scored.sort(key=lambda pair: pair[0])
    return [track.id for _, track in scored[:limit]]
