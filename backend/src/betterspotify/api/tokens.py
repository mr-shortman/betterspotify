"""Personal API tokens (SPEC section 3.8, appendix B "API tokens and shortcut")."""

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import ApiToken, User
from betterspotify.schemas import ApiModel, UtcDateTime
from betterspotify.security import create_api_token, current_user

router = APIRouter(prefix="/api/me/tokens", tags=["tokens"])


class ApiTokenIn(BaseModel):
    name: str

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        stripped = value.strip()
        if not 1 <= len(stripped) <= 50:
            raise ValueError("Token name must be 1-50 characters")
        return stripped


class ApiTokenOut(ApiModel):
    id: int
    name: str
    created_at: UtcDateTime
    last_used_at: UtcDateTime | None


class ApiTokenCreatedOut(ApiTokenOut):
    token: str


@router.get("", response_model=list[ApiTokenOut])
def list_tokens(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> list[ApiTokenOut]:
    rows = db.scalars(
        select(ApiToken)
        .where(ApiToken.user_id == user.id)
        .order_by(ApiToken.created_at.desc(), ApiToken.id.desc())
    ).all()
    return [ApiTokenOut.model_validate(row) for row in rows]


@router.post("", status_code=201, response_model=ApiTokenCreatedOut)
def create_token(
    body: ApiTokenIn,
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> ApiTokenCreatedOut:
    settings: Settings = request.app.state.settings
    api_token, token = create_api_token(db, settings, user, body.name)
    return ApiTokenCreatedOut(
        id=api_token.id,
        name=api_token.name,
        created_at=api_token.created_at,
        last_used_at=api_token.last_used_at,
        token=token,
    )


@router.delete("/{token_id}", status_code=204)
def delete_token(
    token_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> None:
    target = db.get(ApiToken, token_id)
    if target is None or target.user_id != user.id:
        raise AppError(404, "token_not_found", "Token not found")
    db.delete(target)
    db.commit()
