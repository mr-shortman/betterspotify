"""Audio CDs that the desktop app reads: what is on a disc, and which of its songs the library has already.
The songs themselves arrive as uploads."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy.orm import Session

from homejam.api.uploads import ExistingSongOut, existing_out
from homejam.db import get_db
from homejam.models import User
from homejam.musicbrainz import DiscRelease, MusicBrainz
from homejam.security import current_user
from homejam.uploads import LibrarySongs, Song

router = APIRouter(prefix="/api/cds", tags=["cds"])
MAX_TRACKS = 99
# https://musicbrainz.org/doc/Disc_ID_Calculation
DiscId = Annotated[str, Path(pattern=r"^[A-Za-z0-9._]{27}-$")]
Name = Annotated[str, StringConstraints(max_length=500)]


class CdSong(BaseModel):
    title: Name
    artist: Name
    duration_s: int = Field(ge=0, le=100_000)
    recording_id: UUID | None = None


class CdSongs(BaseModel):
    songs: list[CdSong] = Field(max_length=MAX_TRACKS)


@router.get("/{disc_id}")
def look_up(
    request: Request,
    disc_id: DiscId,
    tracks: int = Query(ge=1, le=MAX_TRACKS),
    _: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[DiscRelease]:
    """Sends only the id of the disc to MusicBrainz."""
    # Both requests to others may take long and must not keep a database connection.
    db.close()
    music: MusicBrainz = request.app.state.musicbrainz
    return music.disc(disc_id, tracks)


@router.get("/covers/{release_id}")
def cover(
    request: Request,
    release_id: UUID,
    _: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> Response:
    db.close()
    music: MusicBrainz = request.app.state.musicbrainz
    data = music.cover(release_id)
    kind = "png" if data.startswith(b"\x89PNG") else "webp" if data.startswith(b"RIFF") else "jpeg"
    return Response(data, media_type=f"image/{kind}", headers={"Cache-Control": "private, max-age=86400"})


@router.post("/compare")
def compare(
    body: CdSongs, db: Session = Depends(get_db), user: User = Depends(current_user)
) -> list[ExistingSongOut | None]:
    """For every song the one in the library that an upload of it would meet."""
    songs = [
        Song(
            song.title,
            song.artist,
            song.duration_s,
            source_id="",
            recording_id=str(song.recording_id) if song.recording_id else None,
        )
        for song in body.songs
    ]
    library = LibrarySongs(db, user.id, songs)
    found = [library.find(song) for song in songs]
    # A failed download has no audio: the CD is simply its new source.
    return [existing_out(track) if track and track.status != "failed" else None for track in found]
