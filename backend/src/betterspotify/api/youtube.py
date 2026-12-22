"""Search for regular YouTube videos, for what YouTube Music does not have. They are imported like links."""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from betterspotify.api.imports import get_downloader
from betterspotify.db import get_db
from betterspotify.downloader import Downloader, DownloadError
from betterspotify.errors import AppError
from betterspotify.models import User
from betterspotify.schemas import ApiModel
from betterspotify.security import current_user
from betterspotify.visibility import existing_track_ids

router = APIRouter(prefix="/api/youtube", tags=["youtube"])

MAX_QUERY_LENGTH = 200
RESULTS = 20


class YoutubeVideoOut(ApiModel):
    youtube_id: str
    title: str
    channel: str
    duration_s: int | None
    thumbnail_url: str | None
    existing_track_id: int | None


@router.get("/search", response_model=list[YoutubeVideoOut])
def search_youtube(
    q: str = Query("", max_length=MAX_QUERY_LENGTH),
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    user: User = Depends(current_user),
) -> list[YoutubeVideoOut]:
    query = " ".join(q.split())
    if not query:
        return []
    try:
        videos = downloader.search_videos(query, RESULTS)
    except DownloadError as exc:
        raise AppError(502, exc.code, exc.detail) from exc
    existing = existing_track_ids(db, user.id, [video.youtube_id for video in videos])
    return [
        YoutubeVideoOut(
            youtube_id=video.youtube_id,
            title=video.title,
            channel=video.channel,
            duration_s=video.duration_s,
            thumbnail_url=video.thumbnail_url,
            existing_track_id=existing.get(video.youtube_id),
        )
        for video in videos
    ]
