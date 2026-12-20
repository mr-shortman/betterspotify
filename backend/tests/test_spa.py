from pathlib import Path

from fastapi.testclient import TestClient

from betterspotify.config import Settings
from betterspotify.main import create_app


def test_serves_built_frontend_with_spa_fallback(settings: Settings, tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>app</html>")
    (dist / "assets" / "app.js").write_text("console.log(1)")
    (dist / "icon.svg").write_text("<svg/>")
    (dist / "sw.js").write_text("sw")
    (dist / "registerSW.js").write_text("reg")
    app = create_app(settings.model_copy(update={"frontend_dist": dist}))
    with TestClient(app) as client:
        assert client.get("/").text == "<html>app</html>"
        assert client.get("/library/artists").text == "<html>app</html>"
        assert client.get("/assets/app.js").text == "console.log(1)"
        assert client.get("/icon.svg").text == "<svg/>"
        assert client.get("/sw.js").headers["cache-control"] == "no-cache"
        assert client.get("/registerSW.js").headers["cache-control"] == "no-cache"
        assert "cache-control" not in client.get("/icon.svg").headers
        assert client.get("/api/nope").status_code == 404
        assert client.get("/api/health").json() == {"status": "ok"}
