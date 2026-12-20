from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from betterspotify.config import Settings
from betterspotify.main import create_app


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        data_dir=tmp_path / "data",
        public_url="http://testserver",
        session_secret="test-secret",
        run_background_tasks=False,
    )


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    app = create_app(settings)
    with TestClient(app) as c:
        yield c
