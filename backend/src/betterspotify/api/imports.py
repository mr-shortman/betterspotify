"""Import preview endpoint (SPEC §3.2, appendix B "Import"); creating jobs is task 011."""

from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.downloader import Downloader
from betterspotify.importer import PreviewCache, PreviewOut, preview
from betterspotify.models import User
from betterspotify.security import current_user

router = APIRouter(prefix="/api/import", tags=["import"])


def get_downloader(request: Request) -> Downloader:
    downloader: Downloader = request.app.state.downloader
    return downloader


def get_preview_cache(request: Request) -> PreviewCache:
    cache: PreviewCache = request.app.state.preview_cache
    return cache


class PreviewRequest(BaseModel):
    url: str
    mode: Literal["video", "playlist"] | None = None


@router.post("/preview", response_model=PreviewOut)
def import_preview(
    body: PreviewRequest,
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    cache: PreviewCache = Depends(get_preview_cache),
    _user: User = Depends(current_user),
) -> PreviewOut:
    return preview(db, downloader, cache, body.url, body.mode)
