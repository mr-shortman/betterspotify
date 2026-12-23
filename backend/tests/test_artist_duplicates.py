"""Suggestions for artists that are probably the same."""

import pytest
from fastapi.testclient import TestClient

from betterspotify.artist_duplicates import similar_pairs
from tests.helpers import create_track, create_user, db_session


@pytest.mark.parametrize(
    ("a", "b", "similar"),
    [
        ("Alligatoah", "Alligataoh", True),  # swapped letters
        ("Achtiver", "AchtVier", True),
        ("Pöbel MC", "PöbelMC", True),
        ("Run-D.M.C.", "Run-DMC", True),
        ("Beatles", "The Beatles", True),
        ("Kollegah & Farid Bang", "Farid Bang, Kollegah", True),
        ("Savas & Sido", "Savas und Sido", True),
        ("Disarstar", "Disarstarr", True),
        ("Haze", "Maze", False),  # too short for a typo
        ("Luvre47", "Luvre48", False),
        ("Ski Aggu", "Ski Aggu & Bausa", False),
        ("Eminem", "Eminence", False),
        ("The The", "And", False),
        ("!!!", "???", False),
    ],
)
def test_similar_pairs(a: str, b: str, similar: bool) -> None:
    assert similar_pairs([(2, a), (1, b)]) == ({(1, 2)} if similar else set())


def _names(client: TestClient) -> list[list[tuple[str, int]]]:
    pairs = client.get("/api/artists/duplicates").json()
    return [[(artist["name"], artist["track_count"]) for artist in pair["artists"]] for pair in pairs]


def test_suggest_merge_and_keep_apart(admin_client: TestClient) -> None:
    settings = admin_client.app.state.settings  # type: ignore[attr-defined]
    with db_session(admin_client) as db:
        for number, artist in enumerate(["Alligataoh", "Alligatoah", "Alligatoah", "Adele", "Adela"]):
            create_track(db, settings, f"aa00000000{number}", title="S", artist=artist, with_file=False)
    assert _names(admin_client) == [[("Adele", 1), ("Adela", 1)], [("Alligatoah", 2), ("Alligataoh", 1)]]

    adele, adela = admin_client.get("/api/artists/duplicates").json()[0]["artists"]
    path = f"/api/artists/{adele['id']}/distinct"
    for _ in range(2):  # a second user may answer at the same time
        assert admin_client.post(path, json={"other_id": adela["id"]}).status_code == 204
    assert _names(admin_client) == [[("Alligatoah", 2), ("Alligataoh", 1)]]
    assert admin_client.post(path, json={"other_id": adele["id"]}).status_code == 400
    assert admin_client.post(path, json={"other_id": 999}).status_code == 404

    right, wrong = admin_client.get("/api/artists/duplicates").json()[0]["artists"]
    admin_client.post(f"/api/artists/{wrong['id']}/merge", json={"into_id": right["id"]})
    assert _names(admin_client) == []


def test_private_artists_of_others_are_not_suggested(admin_client: TestClient) -> None:
    settings = admin_client.app.state.settings  # type: ignore[attr-defined]
    with db_session(admin_client) as db:
        other = create_user(db, "bob")
        create_track(db, settings, "aa000000001", artist="Alligatoah", with_file=False)
        hidden = create_track(
            db, settings, "aa000000002", artist="Alligataoh", with_file=False, private_to=other.id
        )
        shared_id = admin_client.get("/api/artists").json()[0]["id"]
        hidden_id = hidden.artist_id
    assert _names(admin_client) == []
    response = admin_client.post(f"/api/artists/{shared_id}/distinct", json={"other_id": hidden_id})
    assert response.status_code == 404
