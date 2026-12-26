"""The proxy against a real HTTP server on this host."""

import shutil
import subprocess
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import pytest

from homejam_bridge.audio import GRACE_S, AudioServer, local_address_for
from tests.helpers import FakeClock

DATA = bytes(range(256)) * 100


class Upstream(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    content = DATA
    seen: list[tuple[str, str | None, str | None]] = []  # noqa: RUF012

    def do_GET(self) -> None:
        self.seen.append((self.path, self.headers["Authorization"], self.headers["Range"]))
        if self.path.startswith("/api/bridge/tracks/9/"):
            self.send_response(409)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        body = self.content
        self.send_response(206 if self.headers["Range"] else 200)
        if self.headers["Range"]:
            first, _, last = self.headers["Range"].removeprefix("bytes=").partition("-")
            end = int(last) + 1 if last else len(body)
            self.send_header("Content-Range", f"bytes {first}-{end - 1}/{len(body)}")
            body = body[int(first) : end]
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def upstream() -> Iterator[str]:
    Upstream.seen = []
    Upstream.content = DATA
    server = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


@pytest.fixture
def proxy(upstream: str) -> Iterator[AudioServer]:
    server = AudioServer(upstream, "bb_token", 0)
    server.start()
    yield server
    server.close()


def test_passes_audio_on_with_the_token(proxy: AudioServer) -> None:
    secret = proxy.publish(5, "abcdefghijk")
    response = httpx.get(f"{proxy.base_url(None)}/a/{secret}/5.m4a")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mp4"
    assert response.headers["content-length"] == str(len(DATA))
    assert response.content == DATA
    assert Upstream.seen == [("/api/bridge/tracks/5/stream", "Bearer bb_token", None)]


def test_passes_ranges_on(proxy: AudioServer) -> None:
    secret = proxy.publish(5, "abcdefghijk")
    url = f"{proxy.base_url(None)}/a/{secret}/5.m4a"
    response = httpx.get(url, headers={"Range": "bytes=100-199"})
    assert response.status_code == 206
    assert response.headers["content-range"] == f"bytes 100-199/{len(DATA)}"
    assert response.content == DATA[100:200]


def test_head_has_no_body_and_keeps_the_connection(proxy: AudioServer) -> None:
    secret = proxy.publish(5, "abcdefghijk")
    url = f"{proxy.base_url(None)}/a/{secret}/5.m4a"
    with httpx.Client() as client:
        head = client.head(url)
        assert head.headers["content-length"] == str(len(DATA))
        assert client.get(url).content == DATA


def test_covers(proxy: AudioServer) -> None:
    secret = proxy.publish(5, "abc-efg_ijk")
    response = httpx.get(f"{proxy.base_url(None)}/c/{secret}/abc-efg_ijk.jpg")
    assert response.headers["content-type"] == "image/jpeg"
    assert Upstream.seen[0][0] == "/api/bridge/covers/abc-efg_ijk"
    # The ids of SoundCloud are numbers.
    secret = proxy.publish(6, "987654321")
    assert httpx.get(f"{proxy.base_url(None)}/c/{secret}/987654321.jpg").status_code == 200


def test_only_the_loaded_track_is_available(proxy: AudioServer) -> None:
    secret = proxy.publish(5, "abcdefghijk")
    base = proxy.base_url(None)
    for path in (
        f"/a/{secret}/6.m4a",
        f"/a/{secret}/0/6.mp3",
        "/a/wrong/5.m4a",
        f"/c/{secret}/kjihgfedcba.jpg",
        f"/a/{secret}/5.m4a/../../secret",
        "/",
    ):
        assert httpx.get(base + path).status_code == 404
    assert Upstream.seen == []


def test_a_replaced_track_expires(proxy: AudioServer) -> None:
    clock = FakeClock()
    proxy.clock = clock
    secret = proxy.publish(5, "abcdefghijk")
    clock.now += 100_000
    assert proxy.lookup(secret) is not None
    proxy.retire(secret)
    clock.now += GRACE_S - 1
    assert proxy.lookup(secret) is not None
    clock.now += 1
    assert proxy.lookup(secret) is None


def test_errors_of_the_server(proxy: AudioServer) -> None:
    secret = proxy.publish(9, "abcdefghijk")
    assert httpx.get(f"{proxy.base_url(None)}/a/{secret}/9.m4a").status_code == 409


def test_unreachable_server() -> None:
    proxy = AudioServer("http://127.0.0.1:9", "bb_token", 0)
    proxy.start()
    secret = proxy.publish(5, "abcdefghijk")
    assert httpx.get(f"{proxy.base_url(None)}/a/{secret}/5.m4a").status_code == 502
    proxy.close()


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
def test_mp3_starts_at_the_position(proxy: AudioServer, tmp_path: Path) -> None:
    source = tmp_path / "tone.m4a"
    tone = ["-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:a", "aac", "-movflags", "+faststart"]
    subprocess.run(["ffmpeg", "-v", "error", *tone, str(source)], check=True)
    Upstream.content = source.read_bytes()
    secret = proxy.publish(5, "abcdefghijk")

    def seconds(start_ms: int) -> float:
        response = httpx.get(f"{proxy.base_url(None)}/a/{secret}/{start_ms}/5.mp3")
        assert response.headers["content-type"] == "audio/mpeg"
        result = tmp_path / f"{start_ms}.mp3"
        result.write_bytes(response.content)
        probe = ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(result)]
        return float(subprocess.run(probe, check=True, capture_output=True, text=True).stdout)

    assert seconds(0) == pytest.approx(6, abs=0.3)
    assert seconds(4000) == pytest.approx(2, abs=0.3)


def test_addresses(audio: AudioServer) -> None:
    assert audio.base_url("192.168.1.50") == f"http://192.168.1.2:{audio.port}"
    assert audio.base_url(None) == f"http://127.0.0.1:{audio.port}"
    assert local_address_for("127.0.0.1") == "127.0.0.1"
