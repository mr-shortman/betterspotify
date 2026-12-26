"""Search on SoundCloud, for remixes and sets. The songs are imported like links."""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from homejam.api.imports import get_downloader
from homejam.db import get_db
from homejam.downloader import Downloader, DownloadError
from homejam.errors import AppError
from homejam.models import User
from homejam.schemas import ApiModel
from homejam.security import current_user
from homejam.visibility import existing_track_ids

router = APIRouter(prefix="/api/soundcloud", tags=["soundcloud"])

MAX_QUERY_LENGTH = 200
RESULTS = 20


class SoundcloudTrackOut(ApiModel):
    url: str
    title: str
    channel: str
    duration_s: int | None
    thumbnail_url: str | None
    existing_track_id: int | None


@router.get("/search", response_model=list[SoundcloudTrackOut])
def search_soundcloud(
    q: str = Query("", max_length=MAX_QUERY_LENGTH),
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    user: User = Depends(current_user),
) -> list[SoundcloudTrackOut]:
    query = " ".join(q.split())
    if not query:
        return []
    try:
        tracks = downloader.search_soundcloud(query, RESULTS)
    except DownloadError as exc:
        # The codes of the downloads speak of YouTube.
        raise AppError(502, "soundcloud_unavailable", exc.detail) from exc
    existing = existing_track_ids(db, user.id, [track.youtube_id for track in tracks])
    return [
        SoundcloudTrackOut(
            url=track.raw["webpage_url"],
            title=track.title,
            channel=track.channel,
            duration_s=track.duration_s,
            thumbnail_url=track.thumbnail_url,
            existing_track_id=existing.get(track.youtube_id),
        )
        for track in tracks
    ]
