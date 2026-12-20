"""Shared Pydantic output models (SPEC appendix B)."""

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, PlainSerializer


def _utc_zulu(value: datetime) -> str:
    return value.replace(microsecond=0).isoformat() + "Z"


UtcDateTime = Annotated[datetime, PlainSerializer(_utc_zulu, when_used="json")]


class ApiModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserRefOut(ApiModel):
    id: int
    username: str


class UserOut(UserRefOut):
    role: str
    created_at: UtcDateTime


class MeOut(UserOut):
    locale: str | None
    theme: str
    normalize_volume: bool
