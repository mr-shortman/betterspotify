"""Cover image endpoint."""

import re
from collections.abc import Collection

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from betterspotify import paths
from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import Track, User
from betterspotify.security import current_user
from betterspotify.visibility import visible_to

router = APIRouter(prefix="/api/covers", tags=["covers"])

# YouTube ids are exactly 11 characters of this alphabet; anything else is rejected so the id can never
# become a path trick.
_YOUTUBE_ID_RE = re.compile(r"[A-Za-z0-9_-]{11}")
CACHE_CONTROL = "private, max-age=86400"


def cover_response(
    db: Session, settings: Settings, youtube_id: str, size: int, user_ids: Collection[int]
) -> FileResponse:
    """The cover, when one of the users sees a track that has it."""
    if not _YOUTUBE_ID_RE.fullmatch(youtube_id):
        raise AppError(404, "cover_not_found", "Cover not found")
    if size not in paths.COVER_SIZES:
        raise AppError(422, "validation_error", "size must be 120 or 600")
    # -1 is nobody: it leaves the shared tracks.
    seen = or_(*(visible_to(user_id) for user_id in user_ids or (-1,)))
    private = db.scalar(
        select(Track.private_to.is_not(None)).where(Track.youtube_id == youtube_id, seen).limit(1)
    )
    if private is None:
        raise AppError(404, "cover_not_found", "Cover not found")
    file_path = paths.absolute(settings, paths.cover_rel_path(youtube_id, size))
    if not file_path.is_file():
        raise AppError(404, "cover_not_found", "Cover not found")
    cache = "private, no-store" if private else CACHE_CONTROL
    return FileResponse(file_path, media_type="image/jpeg", headers={"Cache-Control": cache})


@router.get("/{youtube_id}")
def get_cover(
    youtube_id: str,
    request: Request,
    size: int = 600,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    return cover_response(db, request.app.state.settings, youtube_id, size, (user.id,))
