"""Shared test helpers."""

from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from betterspotify.models import User, utcnow
from betterspotify.security import hash_password


def create_user(db: Session, username: str, password: str = "password123", role: str = "user") -> User:
    user = User(
        username=username,
        password_hash=hash_password(password),
        role=role,
        created_at=utcnow(),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def db_session(client: TestClient) -> Session:
    app = cast(FastAPI, client.app)
    session: Session = app.state.sessionmaker()
    return session
