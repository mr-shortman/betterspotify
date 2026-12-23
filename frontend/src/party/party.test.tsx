/** The party in the player store and the panels, against a server in memory. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { clientId } from "../lib/clientId";
import type { GuestEntry, GuestView, Party, PartyAddedBy, PartyCommand, PartyView } from "../lib/types";
import { TransportControls } from "../player/Controls";
import { PlayActions } from "../player/PlayActions";
import { QueuePanel } from "../player/QueuePanel";
import { playerSync } from "../player/session";
import { currentTrack, makesSound, resetPlayer, setActionRecorder, usePlayer } from "../player/store";
import { FakePlayerServer, fakeTrack } from "../test/fakePlayerServer";
import { mockFetch, renderWithProviders } from "../test/render";
import { useToast } from "../ui/Toast";
import { CalibrationDialog } from "./CalibrationDialog";
import { GuestPage } from "./GuestPage";
import { PartyInvitations } from "./PartyInvitations";
import { PartyPanel } from "./PartyPanel";
import { StartParty } from "./StartParty";
import { partySync, useParty } from "./sync";

const ada = { id: 1, username: "ada" };
const bob = { id: 2, username: "bob" };
const byBob: PartyAddedBy = { kind: "user", id: 2, name: "bob" };

let seq = 0;
let party: Party | null;
let entries: { id: number; track: number; by: PartyAddedBy | null }[];
let requests: { path: string; body: unknown }[];

function view(overrides: Partial<PartyView> = {}): PartyView {
  seq += 1;
  return { epoch: "e", seq, party: party && { ...party }, invitations: [], ...overrides };
}

function answer(path: string, change: (body: never) => void = () => {}) {
  return (init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "null")) as never;
    requests.push({ path, body });
    change(body);
    return view();
  };
}

function install(extra: Record<string, (init?: RequestInit) => unknown> = {}) {
  mockFetch({
    "GET /api/auth/me": () => ({ ...ada, role: "user" }),
    "GET /api/devices": () => [],
    "GET /api/player": () => ({ ...new FakePlayerServer().session, epoch: "p" }),
    "GET /api/player/queue": () => ({ queue_revision: 0, queue: [], original_queue: null, queued: [] }),
    "GET /api/time": () => ({ epoch: "e", now_ms: performance.now() }),
    "GET /api/party": () => view(),
    "GET /api/party/queue": () => ({
      queue_revision: party?.queue_revision,
      entries: entries.map(({ id, track, by }) => ({ id, track: fakeTrack(track), added_by: by })),
    }),
    "GET /api/party/users": () => [bob, { id: 3, username: "cleo" }],
    "POST /api/party": answer("start"),
    "POST /api/party/command": (init) => ({ ...answer("command")(init), added: 1 }),
    "PUT /api/party/speakers": answer("speakers", ({ on }: { on: boolean }) => {
      party!.speakers = on
        ? [{ kind: "client", id: clientId, user_id: 1, name: "Here", type: "desktop", volume: 1 }]
        : [];
    }),
    "PUT /api/party/speakers/volume": answer("volume"),
    "PUT /api/party/privacy": answer("privacy", ({ public: open }: { public: boolean }) => {
      party!.link = open ? "secret" : null;
    }),
    "POST /api/party/invitations": answer("invite"),
    "POST /api/party/leave": answer("leave", () => {
      party = null;
    }),
    "DELETE /api/party": answer("end", () => {
      party = null;
    }),
    "DELETE /api/party/members/2": answer("remove"),
    ...extra,
  });
}

const commands = () =>
  requests.filter(({ path }) => path === "command").map(({ body }) => (body as { command: PartyCommand }).command);

async function join(): Promise<void> {
  act(() => partySync.receive(view()));
  await waitFor(() => expect(usePlayer.getState().queue).toHaveLength(entries.length));
}

const toasts = () => useToast.getState().messages.map(({ message }) => message);

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  localStorage.clear();
  resetPlayer();
  useToast.setState({ messages: [] });
  useLocale.setState({ locale: "en" });
  requests = [];
  entries = [
    { id: 10, track: 1, by: null },
    { id: 11, track: 2, by: byBob },
    { id: 12, track: 3, by: null },
  ];
  party = {
    id: "p1",
    host: ada,
    link: null,
    members: [ada, bob],
    invited: [],
    guests: [],
    queue_revision: 1,
    entry_id: 10,
    track_id: 1,
    next_entry_id: 11,
    is_playing: true,
    position_ms: 30_000,
    start_at_ms: 0,
    now_ms: 30_000,
    calibration_at_ms: null,
    duration_ms: 180_000,
    overlap_ms: 0,
    shuffle: false,
    repeat: "off",
    crossfade_s: 0,
    speakers: [],
  };
  install();
  playerSync.start(1);
  partySync.start();
});

afterEach(() => {
  cleanup();
  partySync.stop();
  playerSync.stop();
  setActionRecorder(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("party in the player", () => {
  it("shows the queue of the party and gives the own one back afterwards", async () => {
    await waitFor(() => expect(playerSync.synced).toBe(true));
    await join();
    const state = usePlayer.getState();
    expect([state.role, state.isPlaying, state.durationMs]).toEqual(["party", true, 180_000]);
    expect(state.positionMs).toBeGreaterThanOrEqual(30_000);
    expect(currentTrack(state)?.id).toBe(1);
    expect(state.queue.map((track) => track.queued)).toEqual([false, true, false]);
    expect(makesSound(state)).toBe(false);

    party = null;
    act(() => partySync.receive(view()));
    expect(toasts()).toEqual(["The party is over"]);
    expect([usePlayer.getState().role, usePlayer.getState().queue]).toEqual(["local", []]);
    await waitFor(() => expect(playerSync.synced).toBe(true));
  });

  it("ignores states that something newer has overtaken", async () => {
    const old = view();
    await join();
    party = { ...party!, is_playing: false };
    act(() => partySync.receive(view()));
    act(() => partySync.receive(old));
    expect(usePlayer.getState().isPlaying).toBe(false);
    expect(partySync.isCurrent({ epoch: "e", party_seq: seq })).toBe(true);
    expect(partySync.isCurrent({ epoch: "e", party_seq: seq + 1 })).toBe(false);
  });

  it("adds a tapped song instead of replacing the queue, and says so", async () => {
    await join();
    const { playContext, playNext, next, seek, playFromQueue, removeFromQueue, moveInQueue } = usePlayer.getState();
    playContext([fakeTrack(7), fakeTrack(8)], 1, { type: "album", id: 1 });
    await waitFor(() => expect(toasts()).toEqual(["“Song 8” is in the party queue"]));
    playNext([fakeTrack(9)]);
    next();
    seek(5000);
    playFromQueue(2);
    moveInQueue(2, 1);
    removeFromQueue(1);
    await waitFor(() => expect(commands()).toHaveLength(7));
    expect(commands()).toEqual([
      { type: "add", track_ids: [8], at_front: false },
      { type: "add", track_ids: [9], at_front: true },
      { type: "next", entry_id: 10 },
      { type: "seek", entry_id: 10, position_ms: 5000 },
      { type: "jump", entry_id: 12 },
      { type: "move", entry_id: 12, to_entry_id: 11 },
      { type: "remove", entry_id: 12 },
    ]);
  });

  it("shuffles and repeats for everybody", async () => {
    await join();
    render(<TransportControls />);
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    fireEvent.click(screen.getByRole("button", { name: "Repeat" }));
    await waitFor(() => expect(commands()).toHaveLength(2));
    expect(commands()).toEqual([
      { type: "shuffle", on: true },
      { type: "repeat", mode: "all" },
    ]);
    // Somebody else switches on.
    party = { ...party!, shuffle: true, repeat: "one" };
    act(() => partySync.receive(view()));
    expect(screen.getByRole("button", { name: "Repeat one" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Shuffle" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("sets the crossfade of the party in its panel", async () => {
    await join();
    renderWithProviders(<PartyPanel />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Crossfade songs/ }));
    await waitFor(() => expect(commands()).toEqual([{ type: "crossfade", seconds: 5 }]));
  });

  it("explains why a private song is not added", async () => {
    install({ "POST /api/party/command": () => ({ ...view(), added: 0 }) });
    await join();
    usePlayer.getState().addToQueue([fakeTrack(5, { private: true })]);
    await waitFor(() => expect(toasts()).toEqual(["Private songs cannot be played in a party"]));
  });

  it("play makes this device a speaker when there is none", async () => {
    party = { ...party!, is_playing: false, start_at_ms: null };
    await join();
    usePlayer.getState().play();
    await waitFor(() => expect(commands()).toEqual([{ type: "play" }]));
    expect(requests[0]).toEqual({ path: "speakers", body: { kind: "client", id: clientId, on: true } });
    expect(makesSound(usePlayer.getState())).toBe(true);
  });

  it("does not store the queue of the party as the own one", async () => {
    await join();
    window.dispatchEvent(new Event("pagehide"));
    expect(Object.keys(localStorage).filter((key) => key.startsWith("bs.player."))).toEqual([]);
  });
});

describe("party panels", () => {
  it("shows who added a song, and playlists are added as a whole", async () => {
    await join();
    renderWithProviders(
      <>
        <QueuePanel />
        <PlayActions tracks={[fakeTrack(4), fakeTrack(5)]} context={{ type: "album", id: 1 }} />
      </>,
    );
    expect(screen.getByText(/added by bob/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add to party" }));
    await waitFor(() => expect(commands()).toEqual([{ type: "add", track_ids: [4, 5], at_front: false }]));
  });

  it("starts a party for guests", async () => {
    renderWithProviders(<StartParty />);
    fireEvent.click(screen.getByRole("button", { name: "Start a party" }));
    fireEvent.click(screen.getByRole("radio", { name: /Also guests/ }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(requests).toEqual([{ path: "start", body: { public: true } }]));
  });

  it("invites, opens the party for guests, removes people and ends it", async () => {
    await join();
    renderWithProviders(<PartyPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
    const dialog = screen.getByRole("dialog");
    expect((await within(dialog).findByRole<HTMLInputElement>("checkbox", { name: /bob/ })).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "cleo" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(requests).toEqual([{ path: "invite", body: { user_ids: [3] } }]));

    fireEvent.click(screen.getByRole("switch", { name: "Guests with a link" }));
    expect(await screen.findByRole("img", { name: "QR code of the link" })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Link" }).value).toBe(
      `${window.location.origin}/party/secret`,
    );
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "Remove bob" }));
    await waitFor(() => expect(requests.at(-1)?.path).toBe("remove"));
    fireEvent.click(await screen.findByRole("button", { name: "End the party" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "End the party" }));
    await waitFor(() => expect(useParty.getState().view?.party).toBeNull());
    expect(toasts()).toEqual([]);
  });

  it("switches this device on as a speaker and shows its offset", async () => {
    await join();
    renderWithProviders(<PartyPanel />);
    expect(await screen.findByText("Switch on a speaker to hear the music.")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Play on This device" }));
    const offset = await screen.findByRole("slider", { name: /Sound delay/ });
    fireEvent.change(offset, { target: { value: "120" } });
    expect(useParty.getState().offsetMs).toBe(120);
  });

  it("offers the other devices of the account, and says which need a newer app", async () => {
    const device = (id: string, supported: boolean) => ({
      kind: "client",
      id,
      device_id: `device-${id}`,
      name: id,
      type: "phone",
      volume: 1,
      online: true,
      active: false,
      is_group: false,
      last_seen_at: null,
      party: supported,
    });
    install({ "GET /api/devices": () => [device("new", true), device("old", false)] });
    await join();
    renderWithProviders(<PartyPanel />);
    const old = await screen.findByRole<HTMLInputElement>("switch", { name: "Play on old" });
    expect(old.disabled).toBe(true);
    expect(screen.getAllByText("Update the app first")).toHaveLength(1);
    fireEvent.click(screen.getByRole("switch", { name: "Play on new" }));
    await waitFor(() =>
      expect(requests).toContainEqual({ path: "speakers", body: { kind: "client", id: "new", on: true } }),
    );
  });

  it("matches the devices by ear", async () => {
    const speaker = (id: string) =>
      ({ kind: "client", id, user_id: 1, name: id, type: "phone", volume: 1 }) as const;
    party = { ...party!, speakers: [speaker(clientId)] };
    await join();
    renderWithProviders(
      <>
        <PartyPanel />
        <CalibrationDialog />
      </>,
    );
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Match by ear" });
    expect(button.disabled).toBe(true);
    party = { ...party, speakers: [speaker(clientId), speaker("other")] };
    act(() => partySync.receive(view()));
    fireEvent.click(button);
    await waitFor(() => expect(commands()).toEqual([{ type: "calibrate", on: true }]));

    party = { ...party, is_playing: false, start_at_ms: null, calibration_at_ms: 40_000 };
    act(() => partySync.receive(view()));
    const dialog = screen.getByRole("dialog", { name: "Match by ear" });
    fireEvent.change(within(dialog).getByRole("slider"), { target: { value: "180" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "5 ms more" }));
    expect(useParty.getState().offsetMs).toBe(185);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop ticking" }));
    await waitFor(() => expect(commands().at(-1)).toEqual({ type: "calibrate", on: false }));
  });

  it("only the host sees what only the host may do", async () => {
    party = { ...party!, host: bob, guests: [{ id: 5, name: null }] };
    await join();
    renderWithProviders(<PartyPanel />);
    expect(await screen.findByText("Party of bob")).toBeTruthy();
    expect(screen.getByText("Anonymous guest")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Remove|End/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave the party" }));
    await waitFor(() => expect(requests).toEqual([{ path: "leave", body: null }]));
  });

  it("joins by an invitation", async () => {
    install({ "POST /api/party/invitations/p2/accept": answer("accept") });
    const invited = party;
    party = null;
    act(() => partySync.receive(view({ invitations: [{ party_id: "p2", host: bob, member_count: 1 }] })));
    renderWithProviders(<PartyInvitations />);
    expect(screen.getByText("bob invites you to a party")).toBeTruthy();
    party = invited;
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(usePlayer.getState().role).toBe("party"));
    expect(screen.queryByText("bob invites you to a party")).toBeNull();
  });
});

describe("guest page", () => {
  const track = (id: number, title: string) => ({
    id,
    youtube_id: `v${id}`,
    title,
    artist: "Artist",
    has_cover: false,
    duration_s: 100,
  });
  const entry = (id: number, title: string, mine: boolean): GuestEntry => ({
    id,
    track: track(id, title),
    added_by: mine ? { kind: "guest", id: 9, name: null } : byBob,
    mine,
  });
  let guest: GuestView | null;

  function open(extra: Record<string, (init?: RequestInit) => unknown> = {}) {
    const unauthorized = () => new Response(JSON.stringify({ error: { code: "not_a_guest" } }), { status: 401 });
    install({
      "GET /api/auth/me": unauthorized,
      "GET /api/party-guest": () => guest ?? unauthorized(),
      "GET /api/party-guest/link": () => ({ party_id: "p1", host_name: "ada" }),
      "GET /api/party-guest/search": () => [track(1, "Playing"), track(7, "Wish")],
      "POST /api/party-guest/join": (init) => {
        requests.push({ path: "join", body: JSON.parse(String(init?.body)) });
        guest = { ...joined };
        return guest;
      },
      "POST /api/party-guest/queue": () => {
        guest = { ...guest!, songs_left: 0, upcoming: [entry(7, "Wish", true), ...guest!.upcoming] };
        return guest;
      },
      "DELETE /api/party-guest/queue/7": () => {
        guest = { ...joined };
        return guest;
      },
      ...extra,
    });
    return renderWithProviders(<GuestPage />, { route: "/party/secret", path: "/party/:link" });
  }

  const joined: GuestView = {
    party_id: "p1",
    host_name: "ada",
    name: null,
    is_playing: true,
    position_ms: 0,
    duration_ms: 100_000,
    songs_left: 1,
    current: entry(1, "Playing", false),
    upcoming: [entry(2, "Later", false)],
  };

  beforeEach(() => {
    guest = null;
  });

  it("joins without a name, adds a song and takes it back", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Join anonymously" }));
    expect(await screen.findByText("Later")).toBeTruthy();
    expect(requests).toEqual([{ path: "join", body: { link: "secret", name: null } }]);
    expect(screen.getByText("You can add one more song")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Later" })).toBeNull();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "wi" } });
    fireEvent.click(await screen.findByRole("button", { name: "Add Wish" }));
    expect(await screen.findByRole("img", { name: "In the queue" })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add Playing" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove Wish" }));
    await waitFor(() => expect(screen.queryByText("Wish")).toBeNull());
  });

  it("joins with a name", async () => {
    open();
    fireEvent.change(await screen.findByLabelText("Your name (optional)"), { target: { value: " Mia " } });
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(requests).toEqual([{ path: "join", body: { link: "secret", name: "Mia" } }]));
  });

  it("says that the party is over", async () => {
    open({
      "GET /api/party-guest/link": () =>
        new Response(JSON.stringify({ error: { code: "party_not_found" } }), { status: 404 }),
    });
    expect(await screen.findByText(/This party is over/)).toBeTruthy();
  });

  it("notices that the host has ended the party", async () => {
    let ended = false;
    const { queryClient } = open({
      "GET /api/party-guest/link": () =>
        ended
          ? new Response(JSON.stringify({ error: { code: "party_not_found" } }), { status: 404 })
          : { party_id: "p1", host_name: "ada" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Join anonymously" }));
    await screen.findByText("Later");
    ended = true;
    guest = null;
    await act(() => queryClient.refetchQueries({ queryKey: ["party-guest"], exact: true }));
    expect(await screen.findByText(/This party is over/)).toBeTruthy();
  });

  it("offers users of the server their account", async () => {
    open({ "GET /api/auth/me": () => ({ ...ada, role: "user" }), "POST /api/party/join-link": answer("join-link") });
    fireEvent.click(await screen.findByRole("button", { name: "Join as ada" }));
    await waitFor(() => expect(requests).toEqual([{ path: "join-link", body: { link: "secret" } }]));
  });
});
