import pytest

from betterspotify.metadata import TrackMetadata, clean_channel, clean_title, extract_metadata


@pytest.mark.parametrize(
    ("info", "expected"),
    [
        (
            {
                "title": "Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams, Nile Rodgers",
                "channel": "DaftPunkVEVO",
            },
            TrackMetadata("Get Lucky ft. Pharrell Williams, Nile Rodgers", "Daft Punk", None, None),
        ),
        (
            {"title": "Adele - Hello [HD]", "channel": "AdeleVEVO"},
            TrackMetadata("Hello", "Adele", None, None),
        ),
        (
            {
                "title": "Bohemian Rhapsody (Remastered 2011)",
                "channel": "Queen - Topic",
                "track": "Bohemian Rhapsody (Remastered 2011)",
                "artists": ["Queen"],
                "album": "A Night at the Opera",
                "release_year": 1975,
            },
            TrackMetadata("Bohemian Rhapsody (Remastered 2011)", "Queen", "A Night at the Opera", 1975),
        ),
        (
            {"title": "Some Song", "channel": "Some Artist - Topic"},
            TrackMetadata("Some Song", "Some Artist", None, None),
        ),
        (
            {"title": "Artist – Title – Extended Mix (Lyrics)", "channel": "x"},  # noqa: RUF001
            TrackMetadata("Title – Extended Mix", "Artist", None, None),  # noqa: RUF001
        ),
        (
            {"title": "Live at Wembley (Live)", "uploader": "Band"},
            TrackMetadata("Live at Wembley (Live)", "Band", None, None),
        ),
        (
            {"title": " - Title", "channel": "Chan"},
            TrackMetadata("- Title", "Chan", None, None),
        ),
        (
            {"title": "A - B", "artist": "X, Y", "channel": "c"},
            TrackMetadata("B", "X", None, None),
        ),
        (
            {"title": "Song (Official Music Video)", "channel": "VEVO"},
            TrackMetadata("Song", "VEVO", None, None),
        ),
        (
            {"release_year": 3000, "title": "t", "channel": "c"},
            TrackMetadata("t", "c", None, None),
        ),
        ({}, TrackMetadata("Unknown title", "Unknown artist", None, None)),
    ],
)
def test_extract_metadata(info: dict[str, object], expected: TrackMetadata) -> None:
    assert extract_metadata(info) == expected


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        ("Song (Official Video) [HD]", "Song"),
        ("Song (Remastered 2011)", "Song (Remastered 2011)"),
        ("Song  (Live)  ", "Song (Live)"),
        ("Song (feat. X)", "Song (feat. X)"),
    ],
)
def test_clean_title(title: str, expected: str) -> None:
    assert clean_title(title) == expected


@pytest.mark.parametrize(
    ("channel", "expected"),
    [
        ("Some Artist - Topic", "Some Artist"),
        ("DaftPunkVEVO", "DaftPunk"),
        ("Adele VEVO", "Adele"),
        ("VEVO", "VEVO"),
        ("  Band  Channel  ", "Band Channel"),
        ("", ""),
    ],
)
def test_clean_channel(channel: str, expected: str) -> None:
    assert clean_channel(channel) == expected
