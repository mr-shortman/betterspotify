"""Import endpoints (SPEC §3.2, appendix B "Import"): preview and job creation for single videos."""

from typing import Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.downloader import Downloader
from betterspotify.errors import AppError
from betterspotify.events import Event, EventBus
from betterspotify.importer import (
    ImportRequest,
    JobDetailOut,
    JobOut,
    PreviewCache,
    PreviewOut,
    create_import,
    job_detail_out,
    job_out,
    preview,
)
from betterspotify.models import ImportJob, User
from betterspotify.security import current_user
from betterspotify.worker import Worker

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


@router.post("", response_model=JobDetailOut, status_code=201)
def create_import_job(
    body: ImportRequest,
    request: Request,
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    cache: PreviewCache = Depends(get_preview_cache),
    user: User = Depends(current_user),
) -> JobDetailOut:
    job, tracks = create_import(db, downloader, cache, user, body)
    bus: EventBus = request.app.state.events
    bus.publish(Event(type="job", data=job_out(job).model_dump(mode="json"), user_id=user.id))
    for track in tracks:
        bus.publish(
            Event(type="track", data={"id": track.id, "youtube_id": track.youtube_id, "status": track.status})
        )
    worker: Worker = request.app.state.worker
    worker.wake()
    return job_detail_out(job)


@router.get("/jobs", response_model=list[JobOut])
def list_import_jobs(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    scope: Literal["mine", "all"] = "mine",
) -> list[JobOut]:
    if scope == "all" and user.role != "admin":
        raise AppError(403, "forbidden", "Admin access required")
    statement = select(ImportJob).order_by(ImportJob.id.desc()).limit(100)
    if scope == "mine":
        statement = statement.where(ImportJob.user_id == user.id)
    return [job_out(job) for job in db.scalars(statement)]


@router.get("/jobs/{job_id}", response_model=JobDetailOut)
def get_import_job(
    job_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> JobDetailOut:
    job = db.get(ImportJob, job_id)
    if job is None or (job.user_id != user.id and user.role != "admin"):
        raise AppError(404, "job_not_found", "Import not found")
    return job_detail_out(job)
