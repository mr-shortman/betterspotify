"""iOS shortcut import endpoint."""

from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from homejam.api.imports import get_downloader, get_preview_cache, publish_import
from homejam.db import get_db
from homejam.downloader import Downloader
from homejam.errors import AppError
from homejam.importer import ImportRequest, PreviewCache, create_import
from homejam.models import User
from homejam.security import token_user
from homejam.youtube_url import UrlError, find_youtube_url, parse_youtube_url

router = APIRouter(prefix="/api/shortcut", tags=["shortcut"])


class ShortcutImportRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2000)


class ShortcutImportOut(BaseModel):
    title: str
    kind: Literal["video", "playlist"]
    already_in_library: bool


@router.post("/import", response_model=ShortcutImportOut, status_code=201)
def shortcut_import(
    body: ShortcutImportRequest,
    request: Request,
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    cache: PreviewCache = Depends(get_preview_cache),
    user: User = Depends(token_user),
) -> ShortcutImportOut:
    url = find_youtube_url(body.url)
    try:
        ref = parse_youtube_url(url)
    except UrlError as exc:
        raise AppError(400, exc.code, str(exc)) from exc
    mode: Literal["video", "playlist"] = "playlist" if ref.kind == "playlist" else "video"
    job, tracks = create_import(db, downloader, cache, user, ImportRequest(url=url, mode=mode))
    publish_import(request, job, tracks)
    already_in_library = job.type == "video" and len(job.items) == 1 and job.items[0].status == "reused"
    return ShortcutImportOut(
        title=job.title,
        kind="playlist" if job.type == "playlist" else "video",
        already_in_library=already_in_library,
    )
