"""SoundCloud link parser tests (task 083)."""

import pytest

from betterspotify.soundcloud import SoundcloudRef, parse_soundcloud_url
from betterspotify.youtube_url import UrlError

TRACK_URL = "https://soundcloud.com/artist/slug"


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
