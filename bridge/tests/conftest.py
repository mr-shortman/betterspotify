from collections.abc import Iterator

import pytest

from betterspotify_bridge.audio import AudioServer


@pytest.fixture
def audio() -> Iterator[AudioServer]:
    """Not started: only hands out addresses."""
    server = AudioServer("http://server.invalid", "bb_token", 0, "192.168.1.2")
    yield server
    server._http.server_close()
    server.upstream.close()
