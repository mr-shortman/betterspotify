"""Analyzers of an admin: add, rename, remove, and how far they are."""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.events import publish_changed
from betterspotify.models import Analyzer, User, utcnow
from betterspotify.schemas import ApiModel, UtcDateTime
from betterspotify.security import create_analyzer, require_admin
from betterspotify.sound import progress

router = APIRouter(prefix="/api/analyzers", tags=["analyzers"])
MAX_ID = 2**63 - 1
# An analyzer asks for work at least every minute, except during a long song.
ONLINE_FOR = timedelta(minutes=3)


class ProgressOut(ApiModel):
    kind: str
    done: int
    failed: int
    total: int


class AnalyzerOut(BaseModel):
    id: int
    name: str
    online: bool
    last_seen_at: UtcDateTime | None
    created_at: UtcDateTime


class AnalyzerCreatedOut(AnalyzerOut):
    token: str


class AnalyzersOut(BaseModel):
    analyzers: list[AnalyzerOut]
    progress: list[ProgressOut]


class AnalyzerIn(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        stripped = value.strip()
        if not 1 <= len(stripped) <= 50:
            raise ValueError("Analyzer name must be 1-50 characters")
        return stripped


def _out(analyzer: Analyzer) -> AnalyzerOut:
    seen = analyzer.last_seen_at
    return AnalyzerOut(
        id=analyzer.id,
        name=analyzer.name,
        online=seen is not None and seen > utcnow() - ONLINE_FOR,
        last_seen_at=seen,
        created_at=analyzer.created_at,
    )


def _own_analyzer(db: Session, user: User, analyzer_id: int) -> Analyzer:
    analyzer = db.get(Analyzer, analyzer_id)
    if analyzer is None or analyzer.owner_id != user.id:
        raise AppError(404, "analyzer_not_found", "Analyzer not found")
    return analyzer


@router.get("", response_model=AnalyzersOut)
def list_analyzers(user: User = Depends(require_admin), db: Session = Depends(get_db)) -> AnalyzersOut:
    rows = db.scalars(select(Analyzer).where(Analyzer.owner_id == user.id).order_by(Analyzer.id)).all()
    return AnalyzersOut(
        analyzers=[_out(row) for row in rows],
        progress=[ProgressOut.model_validate(state) for state in progress(db, user.id)],
    )


@router.post("", status_code=201, response_model=AnalyzerCreatedOut)
def add_analyzer(
    body: AnalyzerIn, request: Request, user: User = Depends(require_admin), db: Session = Depends(get_db)
) -> AnalyzerCreatedOut:
    """The token is shown only here; the database has only its HMAC."""
    analyzer, token = create_analyzer(db, request.app.state.settings, user, body.name)
    publish_changed(request, "devices", user.id)
    return AnalyzerCreatedOut(**_out(analyzer).model_dump(), token=token)


@router.patch("/{analyzer_id}", response_model=AnalyzerOut)
def rename_analyzer(
    body: AnalyzerIn,
    request: Request,
    analyzer_id: int = Path(..., ge=0, le=MAX_ID),
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> AnalyzerOut:
    analyzer = _own_analyzer(db, user, analyzer_id)
    analyzer.name = body.name
    db.commit()
    publish_changed(request, "devices", user.id)
    return _out(analyzer)


@router.delete("/{analyzer_id}", status_code=204)
def delete_analyzer(
    request: Request,
    analyzer_id: int = Path(..., ge=0, le=MAX_ID),
    user: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> None:
    """Its fingerprints stay."""
    db.delete(_own_analyzer(db, user, analyzer_id))
    db.commit()
    publish_changed(request, "devices", user.id)
