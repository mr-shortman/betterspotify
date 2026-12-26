"""Cover image endpoint."""

import re
from collections.abc import Collection

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from homejam import paths
from homejam.config import Settings
from homejam.db import get_db
from homejam.errors import AppError
from homejam.files import send_file
from homejam.models import Track, User
from homejam.security import current_user
from homejam.visibility import visible_to

router = APIRouter(prefix="/api/covers", tags=["covers"])

# Ids of YouTube have 11 characters, the ones of SoundCloud are numbers of any length. Anything outside of
# this alphabet is rejected so the id can never become a path trick.
_COVER_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
CACHE_CONTROL = "private, max-age=86400"


def cover_response(
    db: Session,
    settings: Settings,
    cover_id: str,
    size: int,
    user_ids: Collection[int],
    original: bool = False,
) -> FileResponse:
    """The cover, when one of the users sees a track that has it. With `original` also one that only came with
    the audio of a track, which shows another one now. Without it the `youtube_id` of such a track leads to
    the one it shows: apps from before 2026-12-24 and the bridges know no other id."""
    if not _COVER_ID_RE.fullmatch(cover_id):
        raise AppError(404, "cover_not_found", "Cover not found")
    if size not in paths.COVER_SIZES:
        raise AppError(422, "validation_error", "size must be 120 or 600")
    # -1 is nobody: it leaves the shared tracks.
    seen = or_(*(visible_to(user_id) for user_id in user_ids or (-1,)))
    of_audio = or_(Track.youtube_id == cover_id, Track.source_id == cover_id)
    is_exact = Track.cover_id == cover_id
    row = db.execute(
        select(Track.cover_id, Track.private_to)
        .where(or_(is_exact, of_audio if original else Track.youtube_id == cover_id), seen)
        .order_by(is_exact.desc(), Track.private_to.is_not(None))
        .limit(1)
    ).first()
    if row is None:
        raise AppError(404, "cover_not_found", "Cover not found")
    shown, private_to = row
    wanted = cover_id if original else shown
    if wanted is None:
        raise AppError(404, "cover_not_found", "Cover not found")
    file_path = paths.absolute(settings, paths.cover_rel_path(wanted, size))
    if not file_path.is_file():
        raise AppError(404, "cover_not_found", "Cover not found")
    if private_to is not None:
        cache = "private, no-store"
    else:
        # Under the id of the audio there may be another one tomorrow.
        cache = CACHE_CONTROL if wanted == cover_id else "private, no-cache"
    return send_file(db, file_path, "image/jpeg", cache)


@router.get("/{cover_id}")
def get_cover(
    cover_id: str,
    request: Request,
    size: int = 600,
    original: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    return cover_response(db, request.app.state.settings, cover_id, size, (user.id,), original)
