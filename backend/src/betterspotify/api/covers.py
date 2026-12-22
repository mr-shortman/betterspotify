"""Cover image endpoint (SPEC §5, appendix B "Tracks and covers")."""

import re

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse

from betterspotify import paths
from betterspotify.config import Settings
from betterspotify.errors import AppError
from betterspotify.models import User
from betterspotify.security import current_user

router = APIRouter(prefix="/api/covers", tags=["covers"])

# YouTube ids are exactly 11 characters of this alphabet; anything else is rejected so the id can never
# become a path trick.
_YOUTUBE_ID_RE = re.compile(r"[A-Za-z0-9_-]{11}")
CACHE_CONTROL = "private, max-age=86400"


def cover_response(settings: Settings, youtube_id: str, size: int) -> FileResponse:
    if not _YOUTUBE_ID_RE.fullmatch(youtube_id):
        raise AppError(404, "cover_not_found", "Cover not found")
    if size not in paths.COVER_SIZES:
        raise AppError(422, "validation_error", "size must be 120 or 600")
    file_path = paths.absolute(settings, paths.cover_rel_path(youtube_id, size))
    if not file_path.is_file():
        raise AppError(404, "cover_not_found", "Cover not found")
    return FileResponse(file_path, media_type="image/jpeg", headers={"Cache-Control": CACHE_CONTROL})


@router.get("/{youtube_id}")
def get_cover(
    youtube_id: str,
    request: Request,
    size: int = 600,
    _user: User = Depends(current_user),
) -> FileResponse:
    return cover_response(request.app.state.settings, youtube_id, size)
