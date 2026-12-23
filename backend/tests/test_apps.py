"""The Android app that the server hands out."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from homejam.config import Settings


def publish(settings: Settings, **changes: object) -> Path:
    release = {"version_code": 5, "version_name": "2.2.0", "file": "homejam-5.apk", **changes}
    apk = settings.apps_dir / "homejam-5.apk"
    apk.write_bytes(b"apk")
    (settings.apps_dir / "android.json").write_text(json.dumps(release))
    return apk


def test_describes_and_sends_the_app(admin_client: TestClient, settings: Settings) -> None:
    assert admin_client.get("/api/apps/android").json() is None
    assert admin_client.get("/api/apps/android/file").status_code == 404
    publish(settings)
    assert admin_client.get("/api/apps/android").json() == {
        "version_code": 5,
        "version_name": "2.2.0",
        "size_bytes": 3,
    }
    response = admin_client.get("/api/apps/android/file")
    assert response.content == b"apk"
    assert response.headers["content-type"] == "application/vnd.android.package-archive"
    assert 'filename="Homejam-2.2.0.apk"' in response.headers["content-disposition"]


@pytest.mark.parametrize(
    "changes", [{"file": "../homejam.db"}, {"file": "homejam-6.apk"}, {"version_code": "x"}]
)
def test_hands_out_nothing_else(
    admin_client: TestClient, settings: Settings, changes: dict[str, object]
) -> None:
    publish(settings, **changes)
    assert admin_client.get("/api/apps/android").json() is None
    assert admin_client.get("/api/apps/android/file").status_code == 404


def test_needs_a_login(client: TestClient, settings: Settings) -> None:
    publish(settings)
    assert client.get("/api/apps/android").status_code == 401
    assert client.get("/api/apps/android/file").status_code == 401
