"""YouTube Music client tests (SPEC §3.9): response parsing, paging, cache and errors. The payloads are
shortened copies of real responses; nothing touches the network."""

import json
import urllib.error
from collections.abc import Callable
from typing import Any

import pytest

from betterspotify.ytmusic import WebYtMusicClient, YtMusicError

ARTIST_ID = "UCRr1xG_2WIDs18a6cIiCxeA"
ALBUM_ID = "MPREb_K8qWMWVqXGi"
PLAYLIST_ID = "OLAK5uy_kNhM2yaBTOVwrcZJepB1C9P3-n5_Sfy5c"

Reply = dict[str, Any] | int | Exception


class FakeApi:
    """An `HttpFetch` that answers from `reply(endpoint, body)` and records the requests."""

    def __init__(self, reply: Callable[[str, dict[str, Any]], Reply]) -> None:
        self.reply = reply
        self.requests: list[tuple[str, dict[str, Any], dict[str, str]]] = []

    def __call__(
        self, method: str, url: str, headers: dict[str, str], body: bytes | None
    ) -> tuple[int, bytes]:
        assert method == "POST" and body is not None
        endpoint = url.split("/v1/")[1].split("?")[0]
        payload = json.loads(body)
        self.requests.append((endpoint, payload, headers))
        answer = self.reply(endpoint, payload)
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, int):
            return answer, b"error"
        return 200, json.dumps(answer).encode()


def client_for(api: FakeApi, clock: Callable[[], float] = lambda: 0.0) -> WebYtMusicClient:
    return WebYtMusicClient(fetch=api, clock=clock, sleep=lambda seconds: None)


def runs(*parts: str | tuple[str, str]) -> dict[str, Any]:
    """Text runs; a tuple is a run that links to a browse id."""
    return {
        "runs": [
            {"text": part}
            if isinstance(part, str)
            else {"text": part[0], "navigationEndpoint": {"browseEndpoint": {"browseId": part[1]}}}
            for part in parts
        ]
    }


def thumbnail(*widths: int) -> dict[str, Any]:
    images = [{"url": f"https://img.test/{width}.jpg", "width": width} for width in widths]
    return {"musicThumbnailRenderer": {"thumbnail": {"thumbnails": images}}}


def row(
    *columns: dict[str, Any],
    video_id: str | None = None,
    browse_id: str | None = None,
    playlist_id: str | None = None,
    duration: str | None = None,
) -> dict[str, Any]:
    item: dict[str, Any] = {
        "thumbnail": thumbnail(60, 120),
        "flexColumns": [{"musicResponsiveListItemFlexColumnRenderer": {"text": text}} for text in columns],
    }
    if video_id is not None:
        item["playlistItemData"] = {"videoId": video_id}
    if browse_id is not None:
        item["navigationEndpoint"] = {"browseEndpoint": {"browseId": browse_id}}
    if playlist_id is not None:
        item["overlay"] = [{"playlistId": f"RDAMPL{playlist_id}"}, {"playlistId": playlist_id}]
    if duration is not None:
        item["fixedColumns"] = [{"musicResponsiveListItemFixedColumnRenderer": {"text": runs(duration)}}]
    return {"musicResponsiveListItemRenderer": item}


def search_page(*rows: dict[str, Any]) -> dict[str, Any]:
    return {
        "contents": {"sectionListRenderer": {"contents": [{"musicShelfRenderer": {"contents": list(rows)}}]}}
    }


def release_item(browse_id: str, title: str, kind: str, year: str, playlist_id: str) -> dict[str, Any]:
    return {
        "musicTwoRowItemRenderer": {
            "thumbnailRenderer": thumbnail(226, 544),
            "title": runs(title),
            "subtitle": runs(kind, " • ", year),
            "navigationEndpoint": {"browseEndpoint": {"browseId": browse_id}},
            "thumbnailOverlay": {"watchPlaylistEndpoint": {"playlistId": playlist_id}},
        }
    }


def grid(items: list[dict[str, Any]], token: str | None) -> dict[str, Any]:
    result: dict[str, Any] = {"items": items}
    if token is not None:
        result["continuations"] = [{"nextContinuationData": {"continuation": token}}]
    return result


def artist_page(items: list[dict[str, Any]], token: str | None = None) -> dict[str, Any]:
    return {
        "responseContext": {"visitorData": "visitor-1"},
        "header": {"musicHeaderRenderer": {"title": runs("Daft Punk")}},
        "contents": {"sectionListRenderer": {"contents": [{"gridRenderer": grid(items, token)}]}},
    }


def album_page() -> dict[str, Any]:
    header = {
        "thumbnail": thumbnail(60, 226, 544),
        "title": runs("Random Access Memories"),
        "subtitle": runs("Album", " • ", "2013"),
        "straplineTextOne": runs(("Daft Punk", ARTIST_ID)),
        "buttons": [{"playlistId": PLAYLIST_ID}],
    }
    video = row(runs("Give Life Back to Music"), runs("Daft Punk"), video_id="IluRBvnYMoY")
    return {
        "contents": {
            "tabs": [{"musicResponsiveHeaderRenderer": header}],
            "secondaryContents": {"musicShelfRenderer": {"contents": [video]}},
        }
    }


def playlist_page(rows: list[dict[str, Any]], token: str | None = None) -> dict[str, Any]:
    items = list(rows)
    if token is not None:
        items.append(
            {"continuationItemRenderer": {"continuationEndpoint": {"continuationCommand": {"token": token}}}}
        )
    return {
        "responseContext": {"visitorData": "visitor-2"},
        "contents": {"secondaryContents": {"musicPlaylistShelfRenderer": {"contents": items}}},
    }


def test_search_reads_songs_albums_and_artists() -> None:
    song = row(
        runs("Get Lucky (feat. Pharrell Williams)"),
        runs(
            ("Daft Punk", ARTIST_ID),
            " & ",
            "Pharrell Williams",
            " • ",
            ("Random Access Memories", ALBUM_ID),
            " • ",
            "6:10",
        ),
        runs("1.9B plays"),
        video_id="4D7u5KF7SP8",
    )
    without_album = row(runs("Loose"), runs("Somebody", " • ", "1:02:03"), video_id="abcdefghijk")
    album = row(
        runs("Random Access Memories"),
        runs("Album", " • ", ("Daft Punk", ARTIST_ID), " • ", "2013"),
        browse_id=ALBUM_ID,
        playlist_id=PLAYLIST_ID,
    )
    artist = row(runs("Daft Punk"), runs("Artist", " • ", "75.7M monthly audience"), browse_id=ARTIST_ID)
    profile = row(runs("Some user"), runs("Profile"), browse_id="VLnope")

    def reply(endpoint: str, body: dict[str, Any]) -> Reply:
        assert endpoint == "search"
        assert body["query"] == "daft punk"
        pages = {
            "EgWKAQII": search_page(song, without_album, row(runs("No video"), runs("X"))),
            "EgWKAQIY": search_page(album),
            "EgWKAQIg": search_page(artist, profile),
        }
        return pages[body["params"][:8]]

    result = client_for(FakeApi(reply)).search(" daft  punk ")

    assert [song.youtube_id for song in result.songs] == ["4D7u5KF7SP8", "abcdefghijk"]
    first, second = result.songs
    assert first.title == "Get Lucky (feat. Pharrell Williams)"
    assert first.artists == ("Daft Punk", "Pharrell Williams")
    assert first.album == "Random Access Memories"
    assert first.duration_s == 370
    assert first.thumbnail_url == "https://img.test/120.jpg"
    assert (second.artists, second.album, second.duration_s) == (("Somebody",), None, 3723)
    [release] = result.albums
    assert (release.browse_id, release.playlist_id) == (ALBUM_ID, PLAYLIST_ID)
    assert (release.title, release.artists, release.kind, release.year) == (
        "Random Access Memories",
        ("Daft Punk",),
        "album",
        2013,
    )
    assert [(ref.channel_id, ref.name) for ref in result.artists] == [(ARTIST_ID, "Daft Punk")]


def test_album_takes_the_audio_tracks_of_the_playlist_not_the_music_videos() -> None:
    rows = [
        row(runs("Give Life Back to Music"), runs("Daft Punk"), video_id="zKSsP2084nU", duration="4:36"),
        row(runs("Gone"), runs("Daft Punk")),
    ]

    def reply(endpoint: str, body: dict[str, Any]) -> Reply:
        if body.get("continuation") == "next-page":
            more = [row(runs("Contact"), runs(), video_id="UoF1dFWKsVk", duration="6:24")]
            return {
                "onResponseReceivedActions": [{"appendContinuationItemsAction": {"continuationItems": more}}]
            }
        return {ALBUM_ID: album_page(), f"VL{PLAYLIST_ID}": playlist_page(rows, "next-page")}[
            body["browseId"]
        ]

    api = FakeApi(reply)
    album = client_for(api).album(ALBUM_ID)

    assert album.release.title == "Random Access Memories"
    assert album.release.artists == ("Daft Punk",)
    assert album.release.year == 2013
    assert album.release.thumbnail_url == "https://img.test/226.jpg"
    assert [(track.youtube_id, track.title, track.duration_s) for track in album.tracks] == [
        ("zKSsP2084nU", "Give Life Back to Music", 276),
        (None, "Gone", None),
        ("UoF1dFWKsVk", "Contact", 384),
    ]
    assert album.tracks[2].artists == ("Daft Punk",)
    assert api.requests[-1][1]["context"]["client"]["visitorData"] == "visitor-2"


def test_artist_follows_all_pages_with_the_visitor_id() -> None:
    first = [release_item(ALBUM_ID, "Random Access Memories", "Album", "2013", PLAYLIST_ID)]
    second = [
        release_item(ALBUM_ID, "Random Access Memories", "Album", "2013", PLAYLIST_ID),
        release_item("MPREb_ePmUY37w4pZ", "Around the World", "EP", "1997", "OLAK5uy_ep"),
        release_item("MPREb_uWQeJO6Z53u", "One More Time", "Single", "2000", "OLAK5uy_single"),
    ]

    def reply(endpoint: str, body: dict[str, Any]) -> Reply:
        if "continuation" in body:
            assert body["continuation"] == "page-2"
            return {"continuationContents": {"gridContinuation": grid(second, None)}}
        assert body["browseId"] == f"MPAD{ARTIST_ID}"
        return artist_page(first, "page-2")

    api = FakeApi(reply)
    artist = client_for(api).artist(ARTIST_ID)

    assert artist.name == "Daft Punk"
    assert artist.truncated is False
    assert [(item.title, item.kind, item.year, item.playlist_id) for item in artist.releases] == [
        ("Random Access Memories", "album", 2013, PLAYLIST_ID),
        ("Around the World", "ep", 1997, "OLAK5uy_ep"),
        ("One More Time", "single", 2000, "OLAK5uy_single"),
    ]
    _, body, headers = api.requests[1]
    assert body["context"]["client"]["visitorData"] == "visitor-1"
    assert headers["X-Goog-Visitor-Id"] == "visitor-1"


def test_unknown_ids_are_not_found() -> None:
    broken_artist: dict[str, Any] = {"header": {"musicHeaderRenderer": {"title": {}}}, "contents": {}}
    client = client_for(FakeApi(lambda endpoint, body: broken_artist))
    with pytest.raises(YtMusicError) as artist_error:
        client.artist(ARTIST_ID)
    assert artist_error.value.code == "ytmusic_not_found"
    with pytest.raises(YtMusicError) as album_error:
        client.album(ALBUM_ID)
    assert album_error.value.code == "ytmusic_not_found"
    with pytest.raises(YtMusicError) as status_error:
        client_for(FakeApi(lambda endpoint, body: 404)).album(ALBUM_ID)
    assert status_error.value.code == "ytmusic_not_found"


def test_temporary_errors_are_retried() -> None:
    replies: list[Reply] = [urllib.error.URLError("down"), 503, search_page()]
    api = FakeApi(lambda endpoint, body: replies.pop(0))
    assert client_for(api).search_songs("x") == ()
    assert len(api.requests) == 3


@pytest.mark.parametrize(("reply", "attempts"), [(500, 3), (429, 3), (403, 1), ({"unexpected": True}, 1)])
def test_lasting_errors_make_it_unavailable(reply: Reply, attempts: int) -> None:
    api = FakeApi(lambda endpoint, body: reply)
    with pytest.raises(YtMusicError) as exc_info:
        client_for(api).search_songs("x")
    assert exc_info.value.code == "ytmusic_unavailable"
    assert len(api.requests) == attempts


def test_results_are_cached_for_ten_minutes() -> None:
    now = 0.0
    api = FakeApi(lambda endpoint, body: search_page())
    client = client_for(api, clock=lambda: now)
    client.search_songs("Daft Punk")
    client.search_songs(" daft  punk")
    assert len(api.requests) == 1
    now = 601.0
    client.search_songs("Daft Punk")
    assert len(api.requests) == 2
