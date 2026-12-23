from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from betterspotify.config import Settings
from betterspotify.main import create_app
from tests.helpers import create_user, db_session

ORIGIN = {"Origin": "http://testserver"}


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        data_dir=tmp_path / "data",
        public_url="http://testserver",
        session_secret="test-secret",
        run_background_tasks=False,
    )


@pytest.fixture
def app(settings: Settings) -> FastAPI:
    return create_app(settings)


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, headers=ORIGIN) as c:
        yield c


@pytest.fixture
def admin_client(app: FastAPI, client: TestClient) -> TestClient:
    response = client.post(
        "/api/auth/setup",
        json={"username": "admin", "password": "adminpass1", "code": app.state.setup_code.value},
    )
    assert response.status_code == 201
    return client


@pytest.fixture
def client_factory(app: FastAPI, client: TestClient) -> Callable[[str, str], TestClient]:
    def make(username: str, role: str = "user") -> TestClient:
        with db_session(client) as db:
            create_user(db, username, role=role)
        new_client = TestClient(app, headers=ORIGIN)
        response = new_client.post(
            "/api/auth/login",
            json={"username": username, "password": "password123"},
        )
        assert response.status_code == 200
        return new_client

    return make
