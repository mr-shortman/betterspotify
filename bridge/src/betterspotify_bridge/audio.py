"""HTTP server for the speakers: passes audio and covers of the server on (SPEC §5.3).

Speakers know neither the login nor the tailnet, so they load `http://{LAN_IP}:{HTTP_PORT}/a/{secret}/…` from
here. A secret belongs to one loaded track and stops working some time after the track was replaced.
"""

from __future__ import annotations

import logging
import re
import secrets
import socket
import subprocess
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import suppress
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx

logger = logging.getLogger(__name__)

# Speakers may still read the end of a track that was already replaced.
GRACE_S = 15 * 60
CHUNK_BYTES = 64 * 1024
MP3_BITRATE = "192k"
_PASSED_HEADERS = ("Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified")
_AUDIO_PATH = re.compile(r"/a/([\w-]+)/(\d+)\.m4a")
_MP3_PATH = re.compile(r"/a/([\w-]+)/(\d+)/(\d+)\.mp3")
_COVER_PATH = re.compile(r"/c/([\w-]+)/([\w-]{11})\.jpg")


@dataclass
class Entry:
    track_id: int
    youtube_id: str
    expires_at: float | None = None


class AudioServer:
    """`port` 0 picks a free one. `clock` is an attribute tests replace."""

    def __init__(self, server_url: str, token: str, port: int, lan_ip: str | None = None) -> None:
        self.clock: Callable[[], float] = time.monotonic
        self._lan_ip = lan_ip
        self._entries: dict[str, Entry] = {}
        self._lock = threading.Lock()
        self.upstream = httpx.Client(
            base_url=server_url,
            headers={"Authorization": f"Bearer {token}"},
            timeout=httpx.Timeout(20),
            limits=httpx.Limits(max_connections=None),
        )
        audio = self

        class Handler(_Handler):
            server_audio = audio

        self._http = ThreadingHTTPServer(("", port), Handler)
        self._http.daemon_threads = True
        self.port: int = self._http.server_address[1]
        self._thread = threading.Thread(target=self._http.serve_forever, name="audio", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def close(self) -> None:
        self._http.shutdown()
        self._http.server_close()
        self.upstream.close()

    # --- secrets ------------------------------------------------------------------------------------

    def publish(self, track_id: int, youtube_id: str) -> str:
        secret = secrets.token_urlsafe(16)
        with self._lock:
            now = self.clock()
            self._entries = {
                key: entry
                for key, entry in self._entries.items()
                if entry.expires_at is None or entry.expires_at > now
            }
            self._entries[secret] = Entry(track_id, youtube_id)
        return secret

    def retire(self, secret: str) -> None:
        with self._lock:
            entry = self._entries.get(secret)
            if entry is not None and entry.expires_at is None:
                entry.expires_at = self.clock() + GRACE_S

    def lookup(self, secret: str) -> Entry | None:
        with self._lock:
            entry = self._entries.get(secret)
            if entry is None or (entry.expires_at is not None and entry.expires_at <= self.clock()):
                return None
            return entry

    # --- addresses ------------------------------------------------------------------------------------

    def base_url(self, speaker: str | None) -> str:
        """The address under which `speaker` (its IP) reaches this host; None is this host itself."""
        if speaker is None:
            return f"http://127.0.0.1:{self.port}"
        return f"http://{self._lan_ip or local_address_for(speaker)}:{self.port}"


def local_address_for(speaker: str) -> str:
    """The own address in the network of `speaker`. Connecting a UDP socket sends nothing."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.connect((speaker, 9))
        address: str = probe.getsockname()[0]
        return address


class _Handler(BaseHTTPRequestHandler):
    server_audio: AudioServer
    protocol_version = "HTTP/1.1"
    server_version = "betterspotify-bridge"
    sys_version = ""
    timeout = 60

    def do_GET(self) -> None:
        self._answer(body=True)

    def do_HEAD(self) -> None:
        self._answer(body=False)

    def _answer(self, body: bool) -> None:
        path = self.path.partition("?")[0]
        # A speaker that skips or stops closes the connection in the middle of the file.
        with suppress(ConnectionError, TimeoutError):
            if match := _AUDIO_PATH.fullmatch(path):
                entry = self._entry(match[1])
                if entry is not None and entry.track_id == int(match[2]):
                    self._pass_on(f"/api/bridge/tracks/{entry.track_id}/stream", "audio/mp4", body)
                    return
            elif match := _MP3_PATH.fullmatch(path):
                entry = self._entry(match[1])
                if entry is not None and entry.track_id == int(match[3]):
                    self._convert(match[1], entry.track_id, int(match[2]), body)
                    return
            elif match := _COVER_PATH.fullmatch(path):
                entry = self._entry(match[1])
                if entry is not None and entry.youtube_id == match[2]:
                    self._pass_on(f"/api/bridge/covers/{entry.youtube_id}", "image/jpeg", body)
                    return
            self._empty(404)

    def _entry(self, secret: str) -> Entry | None:
        return self.server_audio.lookup(secret)

    def _empty(self, status: int) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _pass_on(self, url: str, content_type: str, body: bool) -> None:
        headers = {"Accept-Encoding": "identity"}
        if "Range" in self.headers:
            headers["Range"] = self.headers["Range"]
        answered = False
        try:
            with self.server_audio.upstream.stream("GET", url, headers=headers) as response:
                if response.status_code not in (200, 206):
                    logger.warning("The server answered %s for %s", response.status_code, url)
                    answered = True
                    self._empty(response.status_code if response.status_code < 500 else 502)
                    return
                answered = True
                self.send_response(response.status_code)
                self.send_header("Content-Type", content_type)
                for name in _PASSED_HEADERS:
                    if name in response.headers:
                        self.send_header(name, response.headers[name])
                self._dlna_headers(seekable=True)
                self.end_headers()
                if body:
                    self._write(response.iter_raw(CHUNK_BYTES))
        except httpx.HTTPError as error:
            logger.warning("Could not load %s: %s", url, error)
            if not answered:
                self._empty(502)
            # In the middle of the file only closing tells the speaker that something is missing.
            self.close_connection = True

    def _convert(self, secret: str, track_id: int, start_ms: int, body: bool) -> None:
        """MP3 for devices without AAC. Its length is unknown, so it ends with the connection."""
        self.close_connection = True
        self.send_response(200)
        self.send_header("Content-Type", "audio/mpeg")
        self.send_header("Connection", "close")
        self._dlna_headers(seekable=False)
        self.end_headers()
        if not body:
            return
        source = f"{self.server_audio.base_url(None)}/a/{secret}/{track_id}.m4a"
        command = ["ffmpeg", "-v", "error", "-nostdin", "-ss", str(start_ms / 1000), "-i", source]
        command += ["-vn", "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", MP3_BITRATE, "-f", "mp3", "-"]
        # Unbuffered, so that a read returns what is there instead of waiting for a full chunk.
        with subprocess.Popen(command, stdout=subprocess.PIPE, bufsize=0) as process:
            output = process.stdout
            assert output is not None
            try:
                self._write(iter(lambda: output.read(CHUNK_BYTES), b""))
            finally:
                process.kill()

    def _write(self, chunks: Iterator[bytes]) -> None:
        for chunk in chunks:
            self.wfile.write(chunk)

    def _dlna_headers(self, seekable: bool) -> None:
        self.send_header("transferMode.dlna.org", "Streaming")
        self.send_header("contentFeatures.dlna.org", f"DLNA.ORG_OP={'01' if seekable else '00'}")

    def log_message(self, format: str, *args: object) -> None:
        # Not the path: it contains the secret.
        logger.debug("%s asked for audio", self.client_address[0])
