"""Setup, login, logout and current-user endpoints (SPEC appendix B "Auth")."""

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import User, UserSession, utcnow
from betterspotify.ratelimit import login_rate_limit
from betterspotify.schemas import MeOut
from betterspotify.security import (
    clear_session_cookie,
    create_session,
    current_session,
    current_user,
    hash_password,
    set_session_cookie,
    validate_password,
    validate_username,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

_DUMMY_HASH = hash_password("dummy-password-not-used-for-login")


class Credentials(BaseModel):
    username: str
    password: str


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _user_agent(request: Request) -> str | None:
    return request.headers.get("user-agent")


@router.get("/status")
def auth_status(db: Session = Depends(get_db)) -> dict[str, bool]:
    has_user = db.scalar(select(User.id).limit(1)) is not None
    return {"setup_required": not has_user}


@router.post("/setup", status_code=201, response_model=MeOut)
def setup(
    credentials: Credentials,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    _rate_limit: None = Depends(login_rate_limit),
) -> MeOut:
    if db.scalar(select(User.id).limit(1)) is not None:
        raise AppError(409, "setup_done", "Setup has already been completed")
    username = validate_username(credentials.username)
    validate_password(credentials.password)
    user = User(
        username=username,
        password_hash=hash_password(credentials.password),
        role="admin",
        created_at=utcnow(),
    )
    db.add(user)
    db.flush()
    token = create_session(db, _settings(request), user, _user_agent(request))
    set_session_cookie(response, _settings(request), token)
    return MeOut.model_validate(user)


@router.post("/login", response_model=MeOut)
def login(
    credentials: Credentials,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    _rate_limit: None = Depends(login_rate_limit),
) -> MeOut:
    username = credentials.username.strip()
    user = db.scalar(select(User).where(User.username == username))
    password_hash = user.password_hash if user is not None else _DUMMY_HASH
    valid = verify_password(password_hash, credentials.password)
    if user is None or not valid:
        raise AppError(401, "invalid_credentials", "Invalid username or password")
    token = create_session(db, _settings(request), user, _user_agent(request))
    set_session_cookie(response, _settings(request), token)
    return MeOut.model_validate(user)


@router.post("/logout", status_code=204)
def logout(
    request: Request,
    response: Response,
    session: UserSession = Depends(current_session),
    db: Session = Depends(get_db),
) -> None:
    db.delete(session)
    db.commit()
    clear_session_cookie(response, _settings(request))


@router.get("/me", response_model=MeOut)
def me(user: User = Depends(current_user)) -> MeOut:
    return MeOut.model_validate(user)
