"""SoundCloud: links, short links and the search."""

import email.message
import io
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from homejam.config import Settings
from homejam.downloader import DownloadError, YtDlpDownloader, _SoundcloudSearch
from homejam.soundcloud import SoundcloudRef, parse_short_link, parse_soundcloud_url, resolve_short_link
from homejam.youtube_url import UrlError
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session

TRACK_URL = "https://soundcloud.com/artist/slug"


def app_for(client: TestClient) -> FastAPI:
    app = client.app
    assert isinstance(app, FastAPI)
    return app


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("https://soundcloud.com/artist/slug", TRACK_URL),
        ("soundcloud.com/artist/slug", TRACK_URL),
        ("https://www.soundcloud.com/artist/slug", TRACK_URL),
        ("https://soundcloud.com/artist/slug?si=abc&utm_source=share", TRACK_URL),
        ("http://m.soundcloud.com/artist/slug/#t=10", TRACK_URL),
        ("https://soundcloud.com/artist/slug/", TRACK_URL),
    ],
)
def test_parse_soundcloud_track_url(text: str, expected: str) -> None:
    ref = parse_soundcloud_url(text)
    assert ref == SoundcloudRef(kind="track", url=expected)


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ("https://soundcloud.com/artist/sets/my-set", "unsupported_url"),
        ("https://soundcloud.com/artist/sets", "unsupported_url"),
        ("https://soundcloud.com/sets/my-set", "unsupported_url"),
        ("https://soundcloud.com/artist", "unsupported_url"),
        ("https://soundcloud.com/artist/slug/extra", "unsupported_url"),
        ("https://soundcloud.com/", "unsupported_url"),
        ("https://on.soundcloud.com/abc", "unsupported_url"),
        ("https://vimeo.com/artist/slug", "unsupported_url"),
        ("hello world", "invalid_url"),
        ("", "invalid_url"),
        ("   ", "invalid_url"),
        ("localhost", "invalid_url"),
    ],
)
def test_parse_soundcloud_url_errors(text: str, code: str) -> None:
    with pytest.raises(UrlError) as exc_info:
        parse_soundcloud_url(text)
    assert exc_info.value.code == code


SHORT_LINK = "https://on.soundcloud.com/2zUMDTQpmR6ba5Ygwl"


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (SHORT_LINK, SHORT_LINK),
        (" on.soundcloud.com/2zUMDTQpmR6ba5Ygwl/?x=1 ", SHORT_LINK),
        ("https://on.soundcloud.com/", None),
        ("https://on.soundcloud.com/a/b", None),
        ("https://on.soundcloud.com.example.com/abc", None),
        ("https://example.com/on.soundcloud.com/abc", None),
        (TRACK_URL, None),
    ],
)
def test_parse_short_link(text: str, expected: str | None) -> None:
    assert parse_short_link(text) == expected


def answer_with(monkeypatch: pytest.MonkeyPatch, status: int, location: str | None) -> None:
    def redirect(self: Any, request: urllib.request.Request) -> Any:
        headers = email.message.Message()
        if location is not None:
            headers["Location"] = location
        return self.parent.error("http", request, _response(status, headers), status, "", headers)

    monkeypatch.setattr(urllib.request.HTTPSHandler, "https_open", redirect)


def _response(status: int, headers: email.message.Message) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(SHORT_LINK, status, "", headers, io.BytesIO())


def test_a_short_link_is_not_followed(monkeypatch: pytest.MonkeyPatch) -> None:
    answer_with(monkeypatch, 302, "http://127.0.0.1/secret")
    assert resolve_short_link(SHORT_LINK) == "http://127.0.0.1/secret"
    answer_with(monkeypatch, 404, None)
    assert resolve_short_link(SHORT_LINK) is None
    answer_with(monkeypatch, 503, None)
    with pytest.raises(OSError, match="503"):
        resolve_short_link(SHORT_LINK)


def test_short_link_errors_have_codes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    downloader = YtDlpDownloader(Settings(data_dir=tmp_path))
    for status, code in ((404, "video_unavailable"), (429, "soundcloud_unavailable")):
        answer_with(monkeypatch, status, None)
        with pytest.raises(DownloadError) as exc_info:
            downloader.resolve_short_link(SHORT_LINK)
        assert exc_info.value.code == code


def test_a_short_link_is_imported(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake
    fake.short_links[SHORT_LINK] = f"{TRACK_URL}?ref=clipboard&si=x"
    fake.urls[TRACK_URL] = fake_video("123456789")
    preview = admin_client.post("/api/import/preview", json={"url": SHORT_LINK})
    assert preview.json()["video"]["youtube_id"] == "123456789"
    job = admin_client.post("/api/import", json={"url": SHORT_LINK, "mode": "video"})
    assert (job.status_code, job.json()["url"]) == (201, TRACK_URL)


@pytest.mark.parametrize(
    ("target", "status", "code"),
    [
        ("https://soundcloud.com/artist/sets/my-set", 400, "unsupported_url"),
        ("https://soundcloud.com/artist?si=x", 400, "unsupported_url"),
        ("http://127.0.0.1/a/b", 400, "unsupported_url"),
        (DownloadError("soundcloud_unavailable", "x"), 422, "soundcloud_unavailable"),
    ],
)
def test_short_links_to_something_else(
    admin_client: TestClient, target: str | DownloadError, status: int, code: str
) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake
    fake.short_links[SHORT_LINK] = target
    for path, body in (("/preview", {"url": SHORT_LINK}), ("", {"url": SHORT_LINK, "mode": "video"})):
        response = admin_client.post(f"/api/import{path}", json=body)
        assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    assert {kind for kind, _ in fake.calls} == {"resolve_short_link"}


def test_a_song_has_its_cover(admin_client: TestClient) -> None:
    with db_session(admin_client) as db:
        create_track(db, app_for(admin_client).state.settings, "987654321")
    for size in (120, 600):
        assert admin_client.get(f"/api/covers/987654321?size={size}").status_code == 200


def api_track(number: int, *protocols: str, **fields: Any) -> dict[str, Any]:
    """A track as the API of SoundCloud describes it."""
    return {
        "id": number,
        "uri": f"https://api.soundcloud.com/tracks/{number}",
        "title": f"Song {number}",
        "duration": 201_619,
        "permalink_url": f"https://soundcloud.com/artist/song-{number}",
        "artwork_url": "https://i1.sndcdn.com/artworks-1-large.png",
        "user": {"username": "Artist"},
        "media": {"transcodings": [{"format": {"protocol": protocol}} for protocol in protocols]},
        **fields,
    }


def test_the_search_leaves_out_what_cannot_be_downloaded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    preview = {"transcodings": [{"format": {"protocol": "hls"}, "snipped": True}]}
    tracks = [
        api_track(1, "ctr-encrypted-hls", "cbc-encrypted-hls"),
        api_track(2, "ctr-encrypted-hls", "hls"),
        api_track(3, media=preview),
        api_track(4, "hls", permalink_url="https://example.com/artist/song"),
        api_track(5, "progressive", artwork_url=None, user={"username": "B", "avatar_url": None}),
        api_track(6, "hls"),
    ]
    asked: list[str] = []

    def call_api(self: Any, url: str, *args: Any, **kwargs: Any) -> dict[str, Any]:
        asked.append(url)
        return {"collection": tracks, "next_href": None}

    monkeypatch.setattr(_SoundcloudSearch, "_call_api", call_api)
    monkeypatch.setattr(_SoundcloudSearch, "_initialize_pre_login", lambda self: None)
    monkeypatch.setattr(_SoundcloudSearch, "_CLIENT_ID", "x", raising=False)
    # Every request apart from the one of the search would make it slow.
    monkeypatch.setattr(_SoundcloudSearch, "_request_webpage", None)
    found = YtDlpDownloader(Settings(data_dir=tmp_path)).search_soundcloud("a: b", 2)
    assert len(asked) == 1
    assert [(track.youtube_id, track.raw["webpage_url"]) for track in found] == [
        ("2", "https://soundcloud.com/artist/song-2"),
        ("5", "https://soundcloud.com/artist/song-5"),
    ]
    first, second = found
    assert (first.title, first.channel, first.duration_s) == ("Song 2", "Artist", 201)
    assert first.thumbnail_url == "https://i1.sndcdn.com/artworks-1-t300x300.jpg"
    assert second.thumbnail_url is None


def test_search_endpoint(admin_client: TestClient) -> None:
    fake = FakeDownloader()
    app_for(admin_client).state.downloader = fake
    fake.urls[TRACK_URL] = fake_video("123456789")
    admin_client.post("/api/import", json={"url": TRACK_URL, "mode": "video"})
    other = "https://soundcloud.com/artist/other"
    fake.soundcloud_searches["fake song"] = [
        fake_video("123456789", webpage_url=TRACK_URL),
        fake_video("987654321", title="Other", channel="DJ", duration_s=60, webpage_url=other),
    ]
    known, new = admin_client.get("/api/soundcloud/search?q=%20fake%20%20song").json()
    assert known["existing_track_id"] is not None
    assert new == {
        "url": other,
        "title": "Other",
        "channel": "DJ",
        "duration_s": 60,
        "thumbnail_url": None,
        "existing_track_id": None,
    }
    assert admin_client.get("/api/soundcloud/search?q=%20").json() == []
    fake.soundcloud_searches["broken"] = DownloadError("youtube_rate_limited", "x")
    failed = admin_client.get("/api/soundcloud/search?q=broken")
    assert (failed.status_code, failed.json()["error"]["code"]) == (502, "soundcloud_unavailable")
