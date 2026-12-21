from typing import Literal

import pytest

from betterspotify.youtube_url import (
    UrlError,
    YoutubeRef,
    find_youtube_url,
    parse_youtube_url,
    resolve_mode,
    split_lines,
)

PLAYLIST_ID = "PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG"


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", ("video", "dQw4w9WgXcQ", None)),
        ("youtube.com/watch?v=dQw4w9WgXcQ&t=42s", ("video", "dQw4w9WgXcQ", None)),
        ("https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share", ("video", "dQw4w9WgXcQ", None)),
        ("https://youtu.be/dQw4w9WgXcQ?si=abc", ("video", "dQw4w9WgXcQ", None)),
        ("https://music.youtube.com/watch?v=dQw4w9WgXcQ", ("video", "dQw4w9WgXcQ", None)),
        ("https://www.youtube.com/shorts/dQw4w9WgXcQ", ("video", "dQw4w9WgXcQ", None)),
        ("https://www.youtube.com/live/dQw4w9WgXcQ?feature=x", ("video", "dQw4w9WgXcQ", None)),
        ("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", ("video", "dQw4w9WgXcQ", None)),
        (
            f"https://www.youtube.com/watch?v=dQw4w9WgXcQ&list={PLAYLIST_ID}&index=3",
            ("needs_choice", "dQw4w9WgXcQ", PLAYLIST_ID),
        ),
        (
            f"https://youtu.be/dQw4w9WgXcQ?list={PLAYLIST_ID}",
            ("needs_choice", "dQw4w9WgXcQ", PLAYLIST_ID),
        ),
        (
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ",
            ("video", "dQw4w9WgXcQ", None),
        ),
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=WL", ("video", "dQw4w9WgXcQ", None)),
        (
            f"https://www.youtube.com/playlist?list={PLAYLIST_ID}",
            ("playlist", None, PLAYLIST_ID),
        ),
        (
            "https://music.youtube.com/playlist?list=OLAK5uy_kB1m2u3qG8pE2tM6zY5aZ9dQn1L1ZrX0",
            ("playlist", None, "OLAK5uy_kB1m2u3qG8pE2tM6zY5aZ9dQn1L1ZrX0"),
        ),
        ("https://www.youtube.com/playlist?list=RDCLAK5uy_x", ("error", "unsupported_url")),
        ("https://vimeo.com/123456", ("error", "unsupported_url")),
        ("https://www.youtube.com/@somechannel", ("error", "unsupported_url")),
        ("https://www.youtube.com/watch?v=short", ("error", "unsupported_url")),
        ("https://www.youtube.com/watch", ("error", "unsupported_url")),
        ("hello world", ("error", "invalid_url")),
        ("", ("error", "invalid_url")),
        ("   ", ("error", "invalid_url")),
        ("localhost", ("error", "invalid_url")),
    ],
)
def test_parse_youtube_url(text: str, expected: tuple[str, ...]) -> None:
    if expected[0] == "error":
        with pytest.raises(UrlError) as exc_info:
            parse_youtube_url(text)
        assert exc_info.value.code == expected[1]
    else:
        ref = parse_youtube_url(text)
        assert (ref.kind, ref.video_id, ref.playlist_id) == expected


@pytest.mark.parametrize(
    ("ref", "url"),
    [
        (YoutubeRef("video", "dQw4w9WgXcQ"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
        (YoutubeRef("playlist", None, PLAYLIST_ID), f"https://www.youtube.com/playlist?list={PLAYLIST_ID}"),
        (
            YoutubeRef("needs_choice", "dQw4w9WgXcQ", PLAYLIST_ID),
            f"https://www.youtube.com/watch?v=dQw4w9WgXcQ&list={PLAYLIST_ID}",
        ),
    ],
)
def test_canonical_url(ref: YoutubeRef, url: str) -> None:
    assert ref.canonical_url() == url


def test_resolve_mode_none_keeps_ref() -> None:
    ref = YoutubeRef("needs_choice", "dQw4w9WgXcQ", PLAYLIST_ID)
    assert resolve_mode(ref, None) == ref


def test_resolve_mode_needs_choice_as_video() -> None:
    ref = YoutubeRef("needs_choice", "dQw4w9WgXcQ", PLAYLIST_ID)
    assert resolve_mode(ref, "video") == YoutubeRef("video", "dQw4w9WgXcQ")


def test_resolve_mode_needs_choice_as_playlist() -> None:
    ref = YoutubeRef("needs_choice", "dQw4w9WgXcQ", PLAYLIST_ID)
    assert resolve_mode(ref, "playlist") == YoutubeRef("playlist", None, PLAYLIST_ID)


@pytest.mark.parametrize(
    ("ref", "mode"),
    [
        (YoutubeRef("video", "dQw4w9WgXcQ"), "playlist"),
        (YoutubeRef("playlist", None, PLAYLIST_ID), "video"),
    ],
)
def test_resolve_mode_mismatch_raises(ref: YoutubeRef, mode: Literal["video", "playlist"]) -> None:
    with pytest.raises(UrlError) as exc_info:
        resolve_mode(ref, mode)
    assert exc_info.value.code == "unsupported_url"


@pytest.mark.parametrize(
    ("ref", "mode"),
    [
        (YoutubeRef("video", "dQw4w9WgXcQ"), "video"),
        (YoutubeRef("playlist", None, PLAYLIST_ID), "playlist"),
    ],
)
def test_resolve_mode_same_kind_keeps_ref(ref: YoutubeRef, mode: Literal["video", "playlist"]) -> None:
    assert resolve_mode(ref, mode) == ref


def test_split_lines() -> None:
    assert split_lines("a\n\n  b \na\r\n") == ["a", "b"]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "Look at this: https://youtu.be/dQw4w9WgXcQ.",
            "https://youtu.be/dQw4w9WgXcQ",
        ),
        (
            "Watch (https://music.youtube.com/watch?v=dQw4w9WgXcQ)",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
        ),
        (
            "https://example.com then https://youtu.be/dQw4w9WgXcQ,",
            "https://youtu.be/dQw4w9WgXcQ",
        ),
        (
            "See https://example.com/a and more",
            "See https://example.com/a and more",
        ),
        ("  no link here  ", "no link here"),
        ("", ""),
    ],
)
def test_find_youtube_url(text: str, expected: str) -> None:
    assert find_youtube_url(text) == expected
