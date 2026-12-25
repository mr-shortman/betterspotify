"""Parties: shared queue, timeline, speakers, invitations and guests."""

from collections.abc import Callable
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from homejam.models import Party, PlayHistory, Track, UserOutput
from homejam.party import CALIBRATION_S, START_LEAD_S, PartyHub
from homejam.player import PlayerHub, Registration
from tests.conftest import ORIGIN
from tests.helpers import create_track, db_session
from tests.player_helpers import Browser, Player, drain, make_tracks
from tests.test_bridge import FakeBridge, add_kitchen, output

Factory = Callable[..., TestClient]


def code(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


class Page(Browser):
    """An open page that can be a speaker."""

    def __init__(self, player: Player, http: TestClient, username: str, client_id: str) -> None:
        super().__init__(player, http, username, client_id)
        self.registration = Registration(
            client_id, f"device-{client_id}", f"Page {client_id}", "phone", 1.0, True
        )
        self.connect()

    @property
    def view(self) -> dict[str, Any]:
        response = self.http.get("/api/party")
        assert response.status_code == 200
        return dict(response.json())

    @property
    def party(self) -> dict[str, Any]:
        party = self.view["party"]
        assert party is not None
        return dict(party)

    def do(self, name: str, **values: Any) -> dict[str, Any]:
        if name in ("next", "previous", "seek"):
            values = {"entry_id": self.party["entry_id"]} | values
        response = self.http.post("/api/party/command", json={"command": {"type": name, **values}})
        assert response.status_code == 200, response.text
        return dict(response.json())

    def queue(self) -> list[dict[str, Any]]:
        response = self.http.get("/api/party/queue")
        assert response.status_code == 200, response.text
        return list(response.json()["entries"])

    def track_ids(self) -> list[int]:
        return [entry["track"]["id"] for entry in self.queue()]

    def speaker(self, on: bool = True, kind: str = "client", id: str | None = None) -> Any:
        return self.http.put("/api/party/speakers", json={"kind": kind, "id": id or self.id, "on": on})


@pytest.fixture
def player(client: TestClient) -> Player:
    return Player(client)


@pytest.fixture
def alice(player: Player, client_factory: Factory) -> Page:
    return Page(player, client_factory("alice"), "alice", "a")


@pytest.fixture
def bob(player: Player, client_factory: Factory) -> Page:
    return Page(player, client_factory("bob"), "bob", "b")


@pytest.fixture
def tracks(client: TestClient) -> list[int]:
    return make_tracks(client, 6)


def start(page: Page, *guests: Page, public: bool = False) -> dict[str, Any]:
    response = page.http.post("/api/party", json={"public": public})
    assert response.status_code == 201, response.text
    party = response.json()["party"]
    if guests:
        ids = [guest.user_id for guest in guests]
        assert page.http.post("/api/party/invitations", json={"user_ids": ids}).status_code == 200
        for guest in guests:
            accepted = guest.http.post(f"/api/party/invitations/{party['id']}/accept")
            assert accepted.status_code == 200, accepted.text
    return dict(party)


def advance(player: Player, seconds: float) -> None:
    """Time passes in small steps, like the loop of the app."""
    while seconds > 0:
        step = min(1.0, seconds)
        player.advance(step)
        player.hub.party.tick()
        seconds -= step


def history(client: TestClient) -> list[tuple[int, int]]:
    with db_session(client) as db:
        rows = db.execute(select(PlayHistory.user_id, PlayHistory.track_id).order_by(PlayHistory.id))
        return [(user_id, track_id) for user_id, track_id in rows]


# --- start, invitations, leaving -------------------------------------------------------------------------


def test_the_party_takes_over_what_plays(player: Player, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:4], index=1)
    player.advance(20)
    party = start(alice)
    assert alice.track_ids() == tracks[:4]
    assert (party["track_id"], party["position_ms"], party["is_playing"]) == (tracks[1], 20000, True)
    assert [speaker["id"] for speaker in party["speakers"]] == ["a"]
    assert party["host"]["username"] == "alice"
    assert party["link"] is None
    session = alice.session()
    assert (session["is_playing"], session["active"], session["position_ms"]) == (False, None, 20000)


def test_private_and_missing_songs_stay_out(
    client: TestClient, player: Player, alice: Page, tracks: list[int]
) -> None:
    with db_session(client) as db:
        for track_id in tracks[:2]:
            track = db.get(Track, track_id)
            assert track is not None
            track.private_to = alice.user_id
        db.commit()
    alice.play(tracks[:4])
    party = start(alice)
    assert alice.track_ids() == tracks[2:4]
    # Another song than the one that played does not begin in the middle, or by itself.
    assert (party["is_playing"], party["position_ms"], party["speakers"]) == (False, 0, [])
    assert alice.do("add", track_ids=[tracks[0]])["added"] == 0


def test_only_invited_users_see_and_join_an_internal_party(
    player: Player, alice: Page, bob: Page, client_factory: Factory
) -> None:
    carol = Page(player, client_factory("carol"), "carol", "c")
    party = start(alice)
    assert code(bob.http.post(f"/api/party/invitations/{party['id']}/accept")) == (404, "party_not_found")
    users = alice.http.get("/api/party/users").json()
    assert [user["username"] for user in users] == ["bob", "carol"]

    drain(bob.events)
    alice.http.post("/api/party/invitations", json={"user_ids": [bob.user_id, 999]})
    [event] = [event for event in drain(bob.events) if event.type == "party"]
    assert event.data["party"] is None
    [invitation] = event.data["invitations"]
    assert (invitation["host"]["username"], invitation["member_count"]) == ("alice", 1)
    assert carol.view["invitations"] == []

    joined = bob.http.post(f"/api/party/invitations/{party['id']}/accept").json()
    assert joined["invitations"] == []
    assert [member["username"] for member in alice.party["members"]] == ["alice", "bob"]
    # Everybody in the party may invite.
    assert (
        bob.http.post("/api/party/invitations", json={"user_ids": [carol.user_id]}).json()["party"][
            "invited"
        ][0]["username"]
        == "carol"
    )
    assert carol.http.post(f"/api/party/invitations/{party['id']}/decline").json()["invitations"] == []
    assert alice.party["invited"] == []


def test_a_user_is_in_one_party(alice: Page, bob: Page) -> None:
    party = start(alice)
    start(bob)
    alice.http.post("/api/party/invitations", json={"user_ids": [bob.user_id]})
    response = bob.http.post(f"/api/party/invitations/{party['id']}/accept")
    assert code(response) == (409, "already_in_party")
    assert code(alice.http.post("/api/party", json={})) == (409, "already_in_party")


def test_the_longest_participant_becomes_host_and_the_last_one_ends_it(
    client: TestClient, player: Player, alice: Page, bob: Page, tracks: list[int]
) -> None:
    alice.play(tracks)
    start(alice, bob)
    left = alice.http.post("/api/party/leave").json()
    assert left["party"] is None
    party = bob.party
    assert party["host"]["username"] == "bob"
    # The speaker of alice went with her, and nobody else has one.
    assert (party["speakers"], party["is_playing"]) == ([], False)
    bob.http.post("/api/party/leave")
    assert bob.view["party"] is None
    with db_session(client) as db:
        assert db.scalars(select(Party)).all() == []


def test_what_only_the_host_may_do(alice: Page, bob: Page) -> None:
    start(alice, bob)
    assert code(bob.http.delete("/api/party")) == (403, "forbidden")
    assert code(bob.http.put("/api/party/privacy", json={"public": True})) == (403, "forbidden")
    assert code(bob.http.delete(f"/api/party/members/{alice.user_id}")) == (403, "forbidden")
    drain(bob.events)
    alice.http.delete(f"/api/party/members/{bob.user_id}")
    assert [event.data["party"] for event in drain(bob.events) if event.type == "party"] == [None]
    assert code(bob.http.get("/api/party/queue")) == (409, "not_in_party")
    assert alice.http.delete("/api/party").json()["party"] is None


# --- queue -------------------------------------------------------------------------------------------------


def test_songs_of_participants_play_before_the_rest(alice: Page, bob: Page, tracks: list[int]) -> None:
    alice.play(tracks[:3])
    start(alice, bob)
    assert bob.do("add", track_ids=[tracks[3]])["added"] == 1
    alice.do("add", track_ids=[tracks[4]])
    alice.do("add", track_ids=[tracks[5]], at_front=True)
    assert alice.track_ids() == [tracks[0], tracks[5], tracks[3], tracks[4], tracks[1], tracks[2]]
    names = [entry["added_by"] and entry["added_by"]["name"] for entry in alice.queue()]
    assert names == [None, "alice", "bob", "alice", None, None]


def test_move_remove_jump_and_clear(alice: Page, tracks: list[int]) -> None:
    alice.play(tracks)
    start(alice)
    ids = [entry["id"] for entry in alice.queue()]
    alice.do("move", entry_id=ids[5], to_entry_id=ids[1])
    assert alice.track_ids() == [tracks[i] for i in (0, 5, 1, 2, 3, 4)]
    alice.do("remove", entry_id=ids[1])
    alice.do("remove", entry_id=ids[0])  # It plays, so it stays.
    assert alice.track_ids() == [tracks[i] for i in (0, 5, 2, 3, 4)]
    alice.do("add", track_ids=[tracks[1]])
    alice.do("jump", entry_id=ids[3])
    # What was added still comes next.
    assert alice.track_ids() == [tracks[i] for i in (0, 5, 2, 3, 1, 4)]
    assert alice.party["track_id"] == tracks[3]
    alice.do("clear", part="context")
    assert alice.track_ids() == [tracks[i] for i in (0, 5, 2, 3, 1)]


def test_two_people_skip_only_one_song(alice: Page, bob: Page, tracks: list[int]) -> None:
    alice.play(tracks)
    start(alice, bob)
    playing = alice.party["entry_id"]
    alice.do("next", entry_id=playing)
    bob.do("next", entry_id=playing)
    assert bob.party["track_id"] == tracks[1]


def test_a_deleted_or_now_private_song_disappears(alice: Page, player: Player, tracks: list[int]) -> None:
    alice.play(tracks[:3])
    start(alice)
    player.hub.track_deleted(tracks[1])
    assert alice.track_ids() == [tracks[0], tracks[2]]
    player.hub.track_deleted(tracks[0], keep_user=alice.user_id)
    assert (alice.party["track_id"], alice.party["is_playing"]) == (tracks[2], True)
    player.hub.track_deleted(tracks[2])
    assert (alice.party["track_id"], alice.party["is_playing"]) == (None, False)


# --- timeline -----------------------------------------------------------------------------------------------


def test_tracks_follow_each_other_exactly(player: Player, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:2])
    party = start(alice)
    assert party["start_at_ms"] == pytest.approx(player.clock() * 1000)
    advance(player, 200.4)
    following = alice.party
    assert following["track_id"] == tracks[1]
    # Not when the server noticed it, but where the first track ended.
    assert following["start_at_ms"] == pytest.approx(party["start_at_ms"] + 200_000)
    assert following["position_ms"] == pytest.approx(400, abs=1)


def test_the_measured_length_counts(player: Player, alice: Page, tracks: list[int]) -> None:
    player.hub.party.measure = lambda _track: 199_640
    alice.play(tracks[:2])
    party = start(alice)
    assert party["duration_ms"] == 199_640
    advance(player, 199.7)
    assert alice.party["track_id"] == tracks[1]


def test_an_empty_queue_pauses_and_the_next_song_starts_at_once(
    player: Player, alice: Page, tracks: list[int]
) -> None:
    alice.play(tracks[:1])
    start(alice)
    advance(player, 201)
    assert alice.party["is_playing"] is False
    alice.do("add", track_ids=[tracks[2]])
    party = alice.party
    assert (party["track_id"], party["is_playing"]) == (tracks[2], True)
    assert party["start_at_ms"] == pytest.approx((player.clock() + START_LEAD_S) * 1000)


def test_pause_seek_and_previous(player: Player, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:3], index=1)
    start(alice)
    advance(player, 10)
    alice.do("pause")
    advance(player, 5)
    assert (alice.party["position_ms"], alice.party["start_at_ms"]) == (10_000, None)
    alice.do("seek", position_ms=50_000)
    alice.do("play")
    advance(player, START_LEAD_S + 1)
    assert alice.party["position_ms"] == pytest.approx(51_000, abs=1)
    alice.do("previous")
    assert (alice.party["track_id"], alice.party["position_ms"]) == (tracks[1], 0)
    # What the host heard before the party.
    alice.do("previous")
    assert alice.party["track_id"] == tracks[0]
    # A command that names an entry which no longer plays does nothing.
    alice.do("seek", position_ms=90_000, entry_id=999)
    assert alice.party["position_ms"] == 0


def test_repeat_plays_the_queue_of_the_host_again(player: Player, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:3], index=2)
    start(alice)
    alice.do("add", track_ids=[tracks[4]])
    assert alice.party["repeat"] == "off"
    alice.do("repeat", mode="all")
    advance(player, 201)
    assert alice.party["track_id"] == tracks[4]
    first = alice.queue()[0]["id"]
    assert alice.party["next_entry_id"] == first
    advance(player, 200)
    # What was added has played and does not come again.
    assert (alice.party["entry_id"], alice.track_ids()) == (first, tracks[:3])


def test_repeat_when_everything_was_added(player: Player, alice: Page, tracks: list[int]) -> None:
    start(alice)
    alice.speaker()
    alice.do("add", track_ids=tracks[:2])
    alice.do("repeat", mode="all")
    advance(player, 401)
    assert (alice.party["track_id"], alice.track_ids()) == (tracks[0], tracks[:2])
    alice.do("next")
    alice.do("next")
    assert alice.party["track_id"] == tracks[0]


def test_repeat_one_ends_with_a_skip(player: Player, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:2])
    party = start(alice)
    alice.do("repeat", mode="one")
    assert alice.party["next_entry_id"] == party["entry_id"]
    advance(player, 201)
    assert alice.party["entry_id"] == party["entry_id"]
    assert alice.party["start_at_ms"] == pytest.approx(party["start_at_ms"] + 200_000)
    alice.do("next")
    assert alice.party["track_id"] == tracks[1]


def test_repeat_all_begins_again_after_the_end(player: Player, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:2], index=1)
    start(alice)
    advance(player, 201)
    assert (alice.party["is_playing"], alice.party["next_entry_id"]) == (False, None)
    alice.do("repeat", mode="all")
    alice.do("play")
    assert (alice.party["is_playing"], alice.party["track_id"]) == (True, tracks[0])


def test_shuffle_mixes_the_queue_of_the_host_and_brings_it_back(
    monkeypatch: pytest.MonkeyPatch, alice: Page, bob: Page, tracks: list[int]
) -> None:
    monkeypatch.setattr("homejam.party.random.shuffle", lambda entries: entries.reverse())
    alice.play(tracks[:5])
    start(alice, bob)
    bob.do("add", track_ids=[tracks[5], tracks[0]])
    bob.do("shuffle", on=True)
    assert alice.party["shuffle"] is True
    added = [tracks[5], tracks[0]]
    assert alice.track_ids() == [tracks[0], *added, *reversed(tracks[1:5])]
    # Twice is once: two people may press it at the same time.
    alice.do("shuffle", on=True)
    assert alice.track_ids() == [tracks[0], *added, *reversed(tracks[1:5])]
    alice.do("shuffle", on=False)
    assert alice.track_ids() == [tracks[0], *added, *tracks[1:5]]


def test_the_order_comes_back_around_the_song_that_plays(
    monkeypatch: pytest.MonkeyPatch, alice: Page, tracks: list[int]
) -> None:
    monkeypatch.setattr("homejam.party.random.shuffle", lambda entries: entries.reverse())
    alice.play(tracks[:5])
    start(alice)
    alice.do("shuffle", on=True)
    alice.do("next")
    alice.do("next")
    assert alice.party["track_id"] == tracks[3]
    alice.do("add", track_ids=[tracks[5]])
    # A song that somebody added becomes one of the host, by its new place.
    entries = alice.queue()
    alice.do("move", entry_id=entries[3]["id"], to_entry_id=entries[4]["id"])
    alice.do("shuffle", on=False)
    assert alice.track_ids() == [*tracks[:4], tracks[5], tracks[4]]
    assert alice.party["track_id"] == tracks[3]


def test_shuffle_mixes_what_was_added_when_nothing_else_is_left(
    monkeypatch: pytest.MonkeyPatch, alice: Page, tracks: list[int]
) -> None:
    monkeypatch.setattr("homejam.party.random.shuffle", lambda entries: entries.reverse())
    start(alice)
    alice.do("add", track_ids=tracks[:4])
    alice.do("shuffle", on=True)
    assert alice.track_ids() == [tracks[0], tracks[3], tracks[2], tracks[1]]
    alice.do("next")
    alice.do("add", track_ids=[tracks[4]])
    alice.do("shuffle", on=False)
    assert alice.track_ids() == [tracks[0], tracks[3], tracks[1], tracks[2], tracks[4]]


def test_the_party_takes_over_the_modes_of_the_host(alice: Page, tracks: list[int]) -> None:
    alice.http.patch("/api/me", json={"crossfade_s": 8})
    alice.player.hub.random = lambda: 0.0
    alice.play([tracks[2], tracks[0], tracks[1]])
    alice.patch(shuffle=True, repeat="all", original_queue=tracks[:3])
    party = start(alice)
    assert (party["shuffle"], party["repeat"], party["crossfade_s"]) == (True, "all", 8)
    assert alice.track_ids() == [tracks[2], tracks[0], tracks[1]]
    alice.do("shuffle", on=False)
    assert alice.track_ids() == tracks[:3]
    assert alice.party["track_id"] == tracks[2]


def test_a_crossfade_lets_the_next_track_begin_earlier(
    player: Player, alice: Page, bob: Page, tracks: list[int]
) -> None:
    alice.play(tracks[:3])
    party = start(alice, bob)
    assert party["overlap_ms"] == 0
    bob.do("crossfade", seconds=10)
    assert (alice.party["crossfade_s"], alice.party["overlap_ms"]) == (10, 10_000)
    advance(player, 189)
    assert alice.party["track_id"] == tracks[0]
    advance(player, 2)
    following = alice.party
    assert following["track_id"] == tracks[1]
    assert following["start_at_ms"] == pytest.approx(party["start_at_ms"] + 190_000)
    assert following["overlap_ms"] == 10_000
    # A seek into the fade begins it at once, with what is left.
    alice.do("seek", position_ms=196_000)
    assert alice.party["overlap_ms"] == pytest.approx(4000)
    advance(player, START_LEAD_S + 0.1)
    assert (alice.party["track_id"], alice.party["overlap_ms"]) == (tracks[2], 0)
    assert alice.party["position_ms"] == pytest.approx(100, abs=1)


def test_no_crossfade_into_the_same_track(alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:2])
    start(alice)
    alice.do("crossfade", seconds=5)
    assert alice.party["overlap_ms"] == 5000
    alice.do("repeat", mode="one")
    assert alice.party["overlap_ms"] == 0


def test_a_crossfade_is_at_most_a_third_of_the_shorter_track(
    client: TestClient, alice: Page, tracks: list[int]
) -> None:
    with db_session(client) as db:
        track = db.get(Track, tracks[1])
        assert track is not None
        track.duration_s = 9
        db.commit()
    alice.play(tracks[:2])
    start(alice)
    alice.do("crossfade", seconds=12)
    assert alice.party["overlap_ms"] == 3000


def test_a_play_counts_for_everybody(
    client: TestClient, player: Player, alice: Page, bob: Page, tracks: list[int]
) -> None:
    alice.play(tracks[:1])
    start(alice, bob)
    advance(player, 29)
    assert history(client) == []
    advance(player, 3)
    advance(player, 60)
    assert sorted(history(client)) == sorted([(alice.user_id, tracks[0]), (bob.user_id, tracks[0])])


def test_an_abandoned_party_ends(player: Player, alice: Page) -> None:
    start(alice)
    player.advance(12 * 3600 - 10)
    player.hub.party.tick()
    assert alice.view["party"] is not None
    player.advance(20)
    player.hub.party.tick()
    assert alice.view["party"] is None


@pytest.mark.parametrize("away_s,playing", [(20, True), (3600, False)])
def test_a_party_survives_a_restart(
    client: TestClient, player: Player, alice: Page, bob: Page, tracks: list[int], away_s: int, playing: bool
) -> None:
    alice.play(tracks[:3])
    start(alice, bob, public=True)
    alice.do("crossfade", seconds=6)
    alice.do("repeat", mode="all")
    alice.do("shuffle", on=True)
    advance(player, 30)
    token = guest(client, alice).cookies.get("bs_party")
    with db_session(client) as db:
        row = db.scalars(select(Party)).one()
        row.updated_at -= timedelta(seconds=away_s)
        db.commit()
    hub = PlayerHub(player.hub.session_factory, player.bus, player.bridge_bus)
    hub.clock = player.clock
    hub.start()
    party = hub.party.view(bob.user_id)["party"]
    assert party["host"]["username"] == "alice"
    assert [member["username"] for member in party["members"]] == ["alice", "bob"]
    assert party["is_playing"] is playing
    assert (party["shuffle"], party["repeat"], party["overlap_ms"]) == (True, "all", 6000)
    assert party["position_ms"] == pytest.approx(50_000 if playing else 30_000, abs=2000)
    assert hub.party.guest_view(str(token))["name"] == "Gast"


# --- speakers -----------------------------------------------------------------------------------------------


def test_speakers_are_switched_on_by_their_owner(alice: Page, bob: Page, tracks: list[int]) -> None:
    alice.play(tracks)
    start(alice, bob)
    assert bob.speaker().status_code == 200
    assert [speaker["id"] for speaker in alice.party["speakers"]] == ["a", "b"]
    assert code(bob.speaker(on=False, id="a")) == (403, "forbidden")
    assert code(bob.speaker(id="nobody")) == (404, "device_not_found")
    alice.speaker(on=False)
    assert bob.party["is_playing"] is True
    # The host may silence every speaker; without one the music pauses.
    alice.speaker(on=False, id="b")
    assert (bob.party["speakers"], bob.party["is_playing"]) == ([], False)
    response = alice.http.post("/api/party/command", json={"command": {"type": "play"}})
    assert code(response) == (409, "no_party_speaker")


def test_two_devices_of_one_user_play_together(player: Player, alice: Page, tracks: list[int]) -> None:
    phone = Page(player, alice.http, "alice", "phone")
    alice.play(tracks)
    start(alice)
    assert alice.speaker(id="phone").status_code == 200
    advance(player, 5)
    assert [speaker["id"] for speaker in phone.party["speakers"]] == ["a", "phone"]
    alice.speaker(on=False)
    assert [speaker["id"] for speaker in phone.party["speakers"]] == ["phone"]
    assert phone.party["is_playing"] is True


def test_devices_that_cannot_take_part(player: Player, alice: Page) -> None:
    old = Browser(player, alice.http, "alice", "old")
    start(alice)
    assert code(alice.speaker(id=old.id)) == (409, "device_not_supported")
    assert code(alice.speaker(id="nobody")) == (404, "device_not_found")
    known = {device["id"]: device["party"] for device in alice.http.get("/api/devices").json()}
    assert known == {"a": True, "old": False}


def test_a_closed_or_silent_page_is_no_speaker_any_more(
    player: Player, alice: Page, bob: Page, tracks: list[int]
) -> None:
    alice.play(tracks)
    start(alice, bob)
    bob.speaker()
    alice.answers = False
    alice.http.post("/api/player/leave", json={"client_id": "a"})
    assert [speaker["id"] for speaker in bob.party["speakers"]] == ["b"]
    assert bob.party["is_playing"] is True
    bob.answers = False
    advance(player, 120)
    assert (bob.party["speakers"], bob.party["is_playing"]) == ([], False)


def test_the_volume_belongs_to_the_speaker(alice: Page, bob: Page, tracks: list[int]) -> None:
    alice.play(tracks)
    start(alice, bob)
    body = {"kind": "client", "id": "a", "volume": 0.3}
    assert code(bob.http.put("/api/party/speakers/volume", json=body)) == (404, "device_not_found")
    drain(bob.events)
    assert alice.http.put("/api/party/speakers/volume", json=body).status_code == 204
    [event] = [event for event in drain(bob.events) if event.type == "party"]
    assert event.data["party"]["speakers"][0]["volume"] == 0.3


def test_the_answer_to_a_ping_tells_what_is_missing(alice: Page) -> None:
    before = alice.alive()["party_seq"]
    start(alice)
    assert alice.alive()["party_seq"] == alice.view["seq"] > before
    assert alice.http.get("/api/time").json()["epoch"] == alice.view["epoch"]


def test_calibration_ticks_and_the_music_goes_on_afterwards(
    player: Player, alice: Page, bob: Page, tracks: list[int]
) -> None:
    alice.play(tracks)
    start(alice, bob)
    bob.speaker()
    advance(player, 30)
    bob.do("calibrate", on=True)
    party = alice.party
    assert party["calibration_at_ms"] == pytest.approx((player.clock() + START_LEAD_S) * 1000)
    assert (party["is_playing"], party["position_ms"]) == (False, 30_000)
    advance(player, 20)
    alice.do("calibrate", on=True)  # Already ticking: nobody loses the beat.
    assert alice.party["calibration_at_ms"] == party["calibration_at_ms"]
    alice.do("calibrate", on=False)
    advance(player, START_LEAD_S + 1)
    party = bob.party
    assert (party["calibration_at_ms"], party["is_playing"]) == (None, True)
    assert party["position_ms"] == pytest.approx(31_000, abs=1)


def test_calibration_ends_by_itself(player: Player, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks)
    start(alice)
    alice.do("pause")
    alice.do("calibrate", on=True)
    advance(player, CALIBRATION_S + 1)
    # It was paused before, so it stays paused.
    assert (alice.party["calibration_at_ms"], alice.party["is_playing"]) == (None, False)
    alice.do("calibrate", on=True)
    alice.do("play")
    assert (alice.party["calibration_at_ms"], alice.party["is_playing"]) == (None, True)
    alice.do("calibrate", on=True)
    alice.speaker(on=False)
    assert (alice.party["calibration_at_ms"], alice.party["is_playing"]) == (None, False)
    response = alice.http.post("/api/party/command", json={"command": {"type": "calibrate", "on": True}})
    assert code(response) == (409, "no_party_speaker")


def kitchen_party(player: Player, page: Page, queue: list[int], **values: Any) -> tuple[FakeBridge, str]:
    """A party that plays only on the speaker of the bridge."""
    bridge = FakeBridge(player, page.http)
    bridge.connect()
    bridge.outputs(output(**values))
    kitchen = add_kitchen(page.http)
    page.play(queue)
    start(page)
    assert page.speaker(kind="output", id=kitchen).status_code == 200
    page.speaker(on=False)
    return bridge, kitchen


def test_a_bridge_speaker_follows_the_timeline(player: Player, alice: Page, tracks: list[int]) -> None:
    bridge, _kitchen = kitchen_party(player, alice, tracks[:2])
    [load] = bridge.commands()
    assert (load["action"], load["track"]["id"], load["position_ms"]) == ("load", tracks[0], 0)

    # It is 2 s behind: it gets a jump, and the next jump of this speaker aims further ahead.
    advance(player, 5)
    bridge.report(load["play_id"], "playing", 3000)
    [seek] = bridge.commands()
    assert (seek["action"], seek["position_ms"]) == ("seek", 5000)
    advance(player, 5)
    bridge.report(load["play_id"], "playing", 9000)
    [seek] = bridge.commands()
    assert seek["position_ms"] == 11_000
    advance(player, 5)
    bridge.report(load["play_id"], "playing", 15_100)
    assert bridge.commands() == []

    alice.do("pause")
    assert [command["action"] for command in bridge.commands()] == ["pause"]
    alice.do("play")
    assert [command["action"] for command in bridge.commands()] == ["seek", "play"]

    # The end comes from the server, not from the speaker.
    bridge.report(load["play_id"], "ended", 200_000)
    assert bridge.commands() == []
    # It cannot fade, so the track plays to its end.
    alice.do("crossfade", seconds=12)
    alice.do("repeat", mode="one")
    advance(player, 190)
    [load] = bridge.commands()
    assert (load["action"], load["track"]["id"]) == ("load", tracks[0])
    assert alice.party["overlap_ms"] == 0
    alice.do("repeat", mode="off")
    bridge.report(load["play_id"], "ended", 200_000)
    advance(player, 200)
    [load] = bridge.commands()
    assert (load["action"], load["track"]["id"]) == ("load", tracks[1])


def test_a_bridge_speaker_that_fades_goes_on_by_itself(
    player: Player, alice: Page, tracks: list[int]
) -> None:
    bridge, _kitchen = kitchen_party(player, alice, tracks[:3], follows=True, fades=True)
    alice.do("crossfade", seconds=10)
    assert alice.party["overlap_ms"] == 10_000
    commands = bridge.commands()
    load, following = commands[0], commands[-1]
    assert (following["action"], following["play_id"], following["fade_ms"]) == (
        "next",
        load["play_id"],
        10_000,
    )
    assert following["following"]["track"]["id"] == tracks[1]
    second = following["following"]["play_id"]

    # A little early, on time, and the report of the old track arrives late: nothing is loaded or corrected.
    advance(player, 189)
    bridge.report(second, "playing", 0)
    assert bridge.commands() == []
    advance(player, 1)
    [following] = bridge.commands()
    assert (following["action"], following["play_id"]) == ("next", second)
    assert following["following"]["track"]["id"] == tracks[2]
    bridge.report(load["play_id"], "playing", 190_000)
    advance(player, 5)
    bridge.report(second, "playing", 5000)
    assert bridge.commands() == []

    # It did not go on by itself: it gets the track of the timeline.
    advance(player, 185)
    assert bridge.commands() == []
    bridge.report(second, "ended", 200_000)
    [load] = bridge.commands()
    assert (load["action"], load["track"]["id"]) == ("load", tracks[2])


def test_a_party_paused_between_two_tracks_of_a_speaker(
    player: Player, alice: Page, tracks: list[int]
) -> None:
    bridge, _kitchen = kitchen_party(player, alice, tracks[:2], follows=True)
    second = bridge.commands()[-1]["following"]["play_id"]
    advance(player, 199)
    alice.do("pause")
    assert [command["action"] for command in bridge.commands()] == ["pause"]
    bridge.report(second, "playing", 0)
    [stop] = bridge.commands()
    assert (stop["action"], stop["play_id"]) == ("stop", second)
    alice.do("play")
    [load, _following] = bridge.commands()
    assert (load["action"], load["track"]["id"]) == ("load", tracks[0])
    assert load["position_ms"] == pytest.approx(199_000, abs=1000)


def test_a_bridge_speaker_that_somebody_else_takes(
    client: TestClient, player: Player, alice: Page, bob: Page, tracks: list[int]
) -> None:
    bridge, kitchen = kitchen_party(player, alice, tracks)
    add_kitchen(bob.http)
    bridge.commands()
    bob.play(tracks[3:])
    assert bob.transfer("output", kitchen).status_code == 200
    assert (alice.party["speakers"], alice.party["is_playing"]) == ([], False)
    assert bridge.commands()[-1]["track"]["id"] == tracks[3]
    # And the other way round.
    alice.speaker(kind="output", id=kitchen)
    alice.do("play")
    assert (bob.session()["is_playing"], bob.session()["notice"]) == (False, "taken_over")
    with db_session(client) as db:
        assert len(db.scalars(select(UserOutput)).all()) == 2


def test_a_bridge_that_comes_back_gets_the_track_again(
    player: Player, alice: Page, tracks: list[int]
) -> None:
    bridge, _kitchen = kitchen_party(player, alice, tracks)
    bridge.commands()
    bridge.disconnect()
    advance(player, 10)
    bridge.connect()
    bridge.outputs(output())
    [load] = bridge.commands()
    assert (load["action"], load["position_ms"]) == ("load", 10_000)


# --- guests -------------------------------------------------------------------------------------------------


def guest(client: TestClient, host: Page, name: str | None = "Gast") -> TestClient:
    http = TestClient(client.app, headers=ORIGIN)
    joined = http.post("/api/party-guest/join", json={"link": host.party["link"], "name": name})
    assert joined.status_code == 200, joined.text
    return http


def test_guests_join_by_link_and_add_songs(
    client: TestClient, player: Player, alice: Page, tracks: list[int]
) -> None:
    alice.play(tracks[:2])
    party = start(alice, public=True)
    http = TestClient(client.app, headers=ORIGIN)
    assert code(http.get("/api/party-guest")) == (401, "not_a_guest")
    info = http.get("/api/party-guest/link", params={"link": party["link"]}).json()
    assert info["host_name"] == "alice"
    assert code(http.get("/api/party-guest/link?link=wrong")) == (404, "party_not_found")
    assert code(http.get("/api/party-guest/link", params={"link": "ü"})) == (404, "party_not_found")

    http = guest(client, alice, "  Gast   Nummer  1 ")
    view = http.post("/api/party-guest/queue", json={"track_id": tracks[4]}).json()
    assert (view["name"], view["songs_left"]) == ("Gast Nummer 1", 4)
    assert view["current"]["track"]["title"] == "Song 0"
    [mine, other] = view["upcoming"]
    assert (mine["track"]["id"], mine["mine"], other["mine"]) == (tracks[4], True, False)
    assert alice.queue()[1]["added_by"]["name"] == "Gast Nummer 1"
    # Only the own songs can be taken back.
    assert code(http.delete(f"/api/party-guest/queue/{other['id']}")) == (403, "forbidden")
    assert len(http.delete(f"/api/party-guest/queue/{mine['id']}").json()["upcoming"]) == 1


def test_anonymous_guests_and_their_limit(client: TestClient, alice: Page, tracks: list[int]) -> None:
    alice.play(tracks[:1])
    start(alice, public=True)
    http = guest(client, alice, None)
    assert alice.party["guests"][0]["name"] is None
    for track_id in tracks[1:6]:
        assert http.post("/api/party-guest/queue", json={"track_id": track_id}).status_code == 200
    response = http.post("/api/party-guest/queue", json={"track_id": tracks[1]})
    assert code(response) == (409, "guest_limit")
    assert code(guest(client, alice, " ").post("/api/party-guest/queue", json={"track_id": 999})) == (
        404,
        "track_not_found",
    )


def test_guests_see_only_the_shared_library_and_nothing_else(
    client: TestClient, alice: Page, tracks: list[int]
) -> None:
    app = alice.player.http.app
    with db_session(client) as db:
        create_track(db, app.state.settings, "shared00001", title="Summer rain")  # type: ignore[attr-defined]
        secret = create_track(
            db,
            app.state.settings,  # type: ignore[attr-defined]
            "private0001",
            title="Summer secret",
            private_to=alice.user_id,
        )
        secret_id = secret.id
    start(alice, public=True)
    http = guest(client, alice)
    found = http.get("/api/party-guest/search", params={"q": "summer"}).json()
    assert [track["title"] for track in found] == ["Summer rain"]
    assert [t["title"] for t in http.get("/api/party-guest/search?q=sumer").json()] == ["Summer rain"]
    assert http.get("/api/party-guest/covers/shared00001").status_code == 200
    assert http.get("/api/party-guest/covers/private0001").status_code == 404
    assert http.post("/api/party-guest/queue", json={"track_id": secret_id}).status_code == 404
    for path in (
        "/api/party",
        f"/api/tracks/{tracks[0]}/stream",
        "/api/search?q=a",
        "/api/covers/shared00001",
    ):
        assert http.get(path).status_code == 401


def test_link_renewed_guest_removed_party_internal(client: TestClient, alice: Page) -> None:
    link = start(alice, public=True)["link"]
    first, second = guest(client, alice), guest(client, alice)
    renewed = alice.http.put("/api/party/privacy", json={"public": True, "renew": True}).json()["party"][
        "link"
    ]
    assert renewed != link
    assert first.get(f"/api/party-guest/link?link={link}").status_code == 404
    alice.http.delete(f"/api/party/guests/{alice.party['guests'][0]['id']}")
    assert first.get("/api/party-guest").status_code == 401
    assert second.get("/api/party-guest").status_code == 200
    party = alice.http.put("/api/party/privacy", json={"public": False}).json()["party"]
    assert (party["link"], party["guests"]) == (None, [])
    assert second.get("/api/party-guest").status_code == 401


def test_a_user_joins_by_link(alice: Page, bob: Page) -> None:
    link = start(alice, public=True)["link"]
    joined = bob.http.post("/api/party/join-link", json={"link": link}).json()
    assert [member["username"] for member in joined["party"]["members"]] == ["alice", "bob"]


def test_joining_is_limited_per_address(client: TestClient, alice: Page) -> None:
    start(alice, public=True)
    http = TestClient(client.app, headers=ORIGIN)
    codes = [http.get("/api/party-guest/link?link=guess").status_code for _ in range(301)]
    assert codes == [404] * 300 + [429]


def test_deleting_a_user_removes_them_from_the_party(
    admin_client: TestClient, player: Player, alice: Page, bob: Page
) -> None:
    start(alice, bob)
    assert admin_client.delete(f"/api/users/{alice.user_id}").status_code == 204
    assert bob.party["host"]["username"] == "bob"


def test_the_length_is_measured_from_the_file(client: TestClient, player: Player, alice: Page) -> None:
    party_hub: PartyHub = player.hub.party
    with db_session(client) as db:
        track = create_track(db, player.http.app.state.settings, "tone0000001")  # type: ignore[attr-defined]
        track_id = track.id
    alice.play([track_id])
    assert start(alice)["duration_ms"] == pytest.approx(3000, abs=60)
    assert party_hub._durations
