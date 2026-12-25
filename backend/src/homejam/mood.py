"""Songs of the library that go with another one in sound and mood.

The fingerprints that listen hear the genre first: next to a sad techno song they put party techno. Two
directions among the same fingerprints (`mood_axes.json`, made by `scripts/mood-axes.py`) tell the mood
apart: from happy to sad and from calm to hard. So the model does not have to run for it."""

from __future__ import annotations

import base64
import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from homejam.models import Fingerprint, Track, get_server_state
from homejam.radio_rules import fuse
from homejam.sound import SoundHub, Vector, Vectors
from homejam.visibility import in_library

AXES_FILE = Path(__file__).with_name("mood_axes.json")

# Compared with the song a radio began with.
Mood = Literal["same", "sadder", "happier", "calmer", "harder"]
# How far another mood is from the song, in standard deviations of the library: (sadness, energy).
SHIFTS: dict[Mood, tuple[float, float]] = {
    "same": (0.0, 0.0),
    "sadder": (1.0, 0.0),
    "happier": (-1.0, 0.0),
    "calmer": (0.0, -1.0),
    "harder": (0.0, 1.0),
}
# How much a wrong mood counts against the likeness. More of it leaves the genre.
MOOD_WEIGHT = 0.5
MOOD_WEIGHT_SHIFTED = 1.0
# The other axis, and the energy as long as nobody asked for another one.
SIDE_WEIGHT = 0.5
# The genre comes first: only so many of the most similar songs are looked at, and none that is hardly
# more similar than any other.
NEAREST = 0.03
NEAREST_SHIFTED = 0.06
AT_LEAST = 60
MIN_LIKENESS = 1.0
# Worse than so many songs of the library is no fit any more.
UNFIT = 0.6
# Among only a few songs the standard scores say nothing.
MIN_SONGS = 30
# For a whole list of songs each of them suggests only its best ones.
PER_SONG = 20


@dataclass(frozen=True)
class Companions:
    # Ids of tracks, the best fit first.
    tracks: list[int] = field(default_factory=list)
    # Videos of those that YouTube knows, one of each artist and none of the artist of the song.
    videos: list[str] = field(default_factory=list)
    # Tracks of the library that sound like something else.
    unfit: frozenset[int] = frozenset()


@lru_cache(maxsize=1)
def axes() -> tuple[str, Vector, Vector]:
    """The model, the sadness and the energy."""
    data = json.loads(AXES_FILE.read_text())
    sadness, energy = (
        np.frombuffer(base64.b64decode(data[name]), dtype="<f4") for name in ("sadness", "energy")
    )
    return data["model"], sadness, energy


def is_known(db: Session, track: Track) -> bool:
    """Whether the mood of the track can be compared with others. Pages ask for it often, so it does not load
    the vectors, which change with every song an analyzer brings."""
    model = axes()[0]
    if get_server_state(db, "sound_model_sound") != model or not db.get(
        Fingerprint, (track.youtube_id, model)
    ):
        return False
    some = select(Fingerprint.audio_id).where(Fingerprint.model == model).limit(MIN_SONGS)
    return len(db.scalars(some).all()) == MIN_SONGS


def companions(
    sound: SoundHub, db: Session, user_id: int, track: Track, mood: Mood = "same"
) -> Companions | None:
    """What the user has that goes with the track; None when no analyzer knows it or enough others."""
    vectors = _vectors(sound, db)
    target = vectors.get(track.youtube_id) if vectors is not None else None
    if vectors is None or target is None:
        return None
    songs = _songs(vectors, db, user_id)
    return _companions(songs, track, target, mood) if songs is not None else None


def fitting(sound: SoundHub, db: Session, user_id: int, tracks: Sequence[Track], most: int) -> list[int]:
    """What the user has that goes with a list of songs, the best fit first; the first `most` that an analyzer
    knows are asked. The songs of the list can be among them."""
    vectors = _vectors(sound, db)
    if vectors is None:
        return []
    known = [(track, target) for track in tracks if (target := vectors.get(track.youtube_id)) is not None]
    songs = _songs(vectors, db, user_id) if known else None
    if songs is None:
        return []
    ranks = {
        track.id: {id_: rank for rank, id_ in enumerate(_companions(songs, track, target).tracks[:PER_SONG])}
        for track, target in known[:most]
    }
    return fuse(ranks, dict.fromkeys(ranks, 1.0))


def _vectors(sound: SoundHub, db: Session) -> Vectors | None:
    return next((some for some in sound.vectors(db) if some.model.key == axes()[0]), None)


@dataclass(frozen=True)
class _Songs:
    """The analyzed songs of a user, one row of the matrix each."""

    rows: Sequence[Any]
    matrix: Vector


def _songs(vectors: Vectors, db: Session, user_id: int) -> _Songs | None:
    """None when there are too few to compare."""
    # Only the songs of the user count, so the scores tell nothing about those of others.
    rows = [
        row
        for row in db.execute(
            select(
                Track.id,
                Track.youtube_id,
                Track.source_id,
                Track.artist_id,
                Track.album_id,
                Track.uploaded,
                Track.soundcloud_url,
            )
            .where(in_library(user_id), Track.status == "ready")
            .order_by(Track.id)
        )
        if row.youtube_id in vectors.row_of
    ]
    if len(rows) < MIN_SONGS:
        return None
    return _Songs(rows, vectors.matrix[[vectors.row_of[row.youtube_id] for row in rows]])


def _companions(songs: _Songs, track: Track, target: Vector, mood: Mood = "same") -> Companions:
    rows, matrix = songs.rows, songs.matrix
    _, sadness_axis, energy_axis = axes()
    likeness, _ = _standard(matrix, target)
    sadness, own_sadness = _standard(matrix, sadness_axis, target)
    energy, own_energy = _standard(matrix, energy_axis, target)
    more_sadness, more_energy = SHIFTS[mood]
    weight = MOOD_WEIGHT if mood == "same" else MOOD_WEIGHT_SHIFTED
    off = np.abs(sadness - own_sadness - more_sadness), np.abs(energy - own_energy - more_energy)
    main, side = reversed(off) if more_energy else off
    score = likeness - weight * (main + SIDE_WEIGHT * side)

    share = NEAREST if mood == "same" else NEAREST_SHIFTED
    nearest = np.argsort(-likeness, kind="stable")[: max(AT_LEAST, int(len(rows) * share))]
    nearest = nearest[likeness[nearest] >= MIN_LIKENESS]
    whole = track.source_id or track.youtube_id
    tracks: list[int] = []
    videos: list[str] = []
    artists = {track.artist_id}
    for index in nearest[np.argsort(-score[nearest], kind="stable")]:
        row = rows[index]
        video = row.source_id or row.youtube_id
        if row.id == track.id or video == whole:
            continue
        tracks.append(row.id)
        # Without an album it is often an upload that YouTube Music knows as little as nothing about.
        is_known_there = not row.uploaded and row.soundcloud_url is None and row.album_id is not None
        if is_known_there and row.artist_id not in artists:
            artists.add(row.artist_id)
            videos.append(video)
    limit = np.quantile(score, UNFIT)
    unfit = frozenset(row.id for row, value in zip(rows, score, strict=True) if value < limit)
    return Companions(tracks, videos, unfit)


def _standard(matrix: Vector, direction: Vector, own: Vector | None = None) -> tuple[Vector, float]:
    """The standard scores of all songs in a direction, and the one of `own`."""
    values = matrix @ direction
    mean, spread = float(values.mean()), max(float(values.std()), 1e-6)
    return (values - mean) / spread, (float(own @ direction) - mean) / spread if own is not None else 0.0
