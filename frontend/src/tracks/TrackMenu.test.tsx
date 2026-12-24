import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { AppLayout } from "../layout/AppLayout";
import type { Me, Playlist, Track, TrackPlaylist } from "../lib/types";
import { resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { ToastViewport, useToast } from "../ui/Toast";
import { TrackTable } from "./TrackTable";
import { TrackMenu } from "./TrackMenu";

function track(overrides: Partial<Track> = {}): Track {
  return {
    id: 1,
    youtube_id: "vid00000001",
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: "Song A",
    artist: { id: 3, name: "Artist A" },
    album: { id: 4, title: "Album A" },
    year: null,
    duration_s: 185,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: true,
    cover_color: null,
    gain_db: null,
    added_by: null,
    added_at: "2026-01-01T00:00:00Z",
    liked: false,
    can_delete: false,
    can_make_private: false,
    ...overrides,
  };
}

function me(overrides: Partial<Me> = {}): Me {
  return {
    id: 1,
    username: "ada",
    role: "user",
    created_at: "2026-01-01T00:00:00Z",
    locale: null,
    theme: "dark",
    color: "cover",
    normalize_volume: true,
    crossfade_s: 0,
    import_private: false,
    analyze_private: false,
    show_radios: true,
    ...overrides,
  };
}

function playlist(overrides: Partial<Playlist> = {}): Playlist {
  return {
    id: 7,
    name: "Mix 1",
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: 2,
    duration_s: 300,
    cover_youtube_ids: [],
    has_custom_cover: false,
    followed: false,
    is_owner: true,
    can_add: true,
    can_reorder: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function openMenu() {
  fireEvent.click(screen.getByRole("button", { name: "Track options" }));
  return screen.getByRole("menu");
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  resetPlayer();
  useToast.setState({ messages: [] });
});

afterEach(() => {
  cleanup();
  resetPlayer();
  useToast.setState({ messages: [] });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TrackMenu", () => {
  it("shows all actions of a ready track", () => {
    renderWithProviders(<TrackMenu track={track({ can_delete: true })} />);
    openMenu();
    for (const name of [
      "Play next",
      "Add to queue",
      "Add to playlist",
      "Like",
      "Edit details",
      "Go to artist",
      "Go to album",
      "Open on YouTube",
      "Delete",
    ]) {
      expect(screen.getByRole("menuitem", { name })).toBeTruthy();
    }
  });

  it("makes an own track private and says so when others need it", async () => {
    const answers = [
      () => new Response(JSON.stringify({ error: { code: "track_used_by_others", message: "x" } }), { status: 409 }),
      () => track({ private: true }),
    ];
    const bodies: unknown[] = [];
    mockFetch({
      "PUT /api/tracks/1/visibility": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return answers.shift()!();
      },
    });
    renderWithProviders(<TrackMenu track={track({ can_make_private: true })} />);
    const lastToast = () => useToast.getState().messages.at(-1)?.message;
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Make private" }));
    await waitFor(() => expect(lastToast()).toMatch(/^Others already have this track/));
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Make private" }));
    await waitFor(() => expect(lastToast()).toBe("Only you see and hear “Song A” now."));
    expect(bodies).toEqual([{ private: true }, { private: true }]);
  });

  it("starts a radio: the song plays at once and the server looks for more", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "POST /api/radio": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return null;
      },
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Go to radio" }));
    expect(usePlayer.getState()).toMatchObject({ isPlaying: true, context: { type: "radio", id: 1 } });
    await waitFor(() => expect(bodies).toEqual([{ track_id: 1 }]));
  });

  it("offers no radio for private files and in a party", () => {
    renderWithProviders(<TrackMenu track={track({ uploaded: true, private: true })} />);
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Go to radio" }).hasAttribute("disabled")).toBe(true);
    cleanup();
    usePlayer.setState({ role: "party" });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Go to radio" }).hasAttribute("disabled")).toBe(true);
  });

  it("offers to keep a song of the radio before anything else can be done with it", async () => {
    const kept = vi.fn(() => track());
    mockFetch({ "POST /api/tracks/1/keep": kept });
    renderWithProviders(<TrackMenu track={track({ temporary: true, private: true })} />);
    openMenu();
    expect(screen.queryByRole("menuitem", { name: /Share|Go to album|^Download/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Keep" }));
    await waitFor(() => expect(kept).toHaveBeenCalledOnce());
  });

  it("asks before it shares a private track", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "PUT /api/tracks/1/visibility": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return track();
      },
    });
    renderWithProviders(<TrackMenu track={track({ private: true })} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Share with everyone" }));
    expect(bodies).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(bodies).toEqual([{ private: false }]));
  });

  it("does not offer to hide the tracks of others", () => {
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    expect(screen.queryByRole("menuitem", { name: /private|Share/ })).toBeNull();
  });

  it("offers no link for an uploaded file", () => {
    renderWithProviders(<TrackMenu track={track({ uploaded: true })} />);
    openMenu();
    expect(screen.queryByRole("menuitem", { name: /^Open on/ })).toBeNull();
  });

  it("hides Delete without can_delete and Go to album without an album", () => {
    renderWithProviders(<TrackMenu track={track({ can_delete: false, album: null })} />);
    openMenu();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Go to album" })).toBeNull();
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(screen.getByRole("menuitem", { name: "Go to artist" })).toBeTruthy();
  });

  it("disables Play next and Add to queue for non-ready tracks", () => {
    renderWithProviders(<TrackMenu track={track({ status: "pending" })} />);
    openMenu();
    expect((screen.getByRole("menuitem", { name: "Play next" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("menuitem", { name: "Add to queue" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("menuitem", { name: "Like" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("offers unlike instead of like for a liked track", () => {
    renderWithProviders(<TrackMenu track={track({ liked: true })} />);
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Remove from liked songs" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Like" })).toBeNull();
  });

  it("play next puts the track right after the current one", () => {
    const current = track({ id: 1, title: "Current" });
    const next = track({ id: 2, title: "Next" });
    usePlayer.setState({ queue: [current], index: 0 });
    renderWithProviders(<TrackMenu track={next} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Play next" }));
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([1, 2]);
    expect(state.index).toBe(0);
    expect(useToast.getState().messages.map((toast) => toast.message)).toEqual(["“Next” plays next"]);
  });

  it("add to queue appends at the end of the queue", () => {
    const current = track({ id: 1, title: "Current" });
    const queued = track({ id: 2, title: "Queued" });
    usePlayer.setState({ queue: [current], index: 0 });
    renderWithProviders(<TrackMenu track={queued} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to queue" }));
    const state = usePlayer.getState();
    expect(state.queue.map((item) => item.id)).toEqual([1, 2]);
    expect(state.index).toBe(0);
    expect(useToast.getState().messages.map((toast) => toast.message)).toEqual(["Added “Queued” to the queue"]);
  });

  it("leaves the message to the party", () => {
    const add = vi.fn();
    usePlayer.setState({ role: "party", addToQueue: add });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to queue" }));
    expect(add).toHaveBeenCalledTimes(1);
    expect(useToast.getState().messages).toEqual([]);
  });

  it("opens YouTube in a new tab with noopener", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open on YouTube" }));
    expect(openSpy).toHaveBeenCalledWith("https://www.youtube.com/watch?v=vid00000001", "_blank", "noopener,noreferrer");
  });

  it("opens SoundCloud instead of YouTube for SoundCloud tracks", () => {
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    renderWithProviders(
      <TrackMenu track={track({ soundcloud_url: "https://soundcloud.com/artist/slug" })} />,
    );
    openMenu();
    expect(screen.queryByRole("menuitem", { name: "Open on YouTube" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open on SoundCloud" }));
    expect(openSpy).toHaveBeenCalledWith("https://soundcloud.com/artist/slug", "_blank", "noopener,noreferrer");
  });

  it("shows the extra items before the separator", () => {
    renderWithProviders(
      <TrackMenu
        track={track({ can_delete: true })}
        extraItems={[{ label: "Remove from this playlist", onSelect: () => {} }]}
      />,
    );
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Remove from this playlist" })).toBeTruthy();
    expect(screen.getAllByRole("separator")).toHaveLength(3);
    const last = Array.from(screen.getByRole("menu").querySelectorAll('[role="menuitem"], [role="separator"]')).slice(-3);
    expect(last.map((element) => element.textContent)).toEqual(["Remove from this playlist", "", "Delete"]);
  });

  it("translates the menu to German", () => {
    useLocale.setState({ locale: "de" });
    renderWithProviders(<TrackMenu track={track({ can_delete: true })} />);
    fireEvent.click(screen.getByRole("button", { name: "Titel-Optionen" }));
    expect(screen.getByRole("menuitem", { name: "Als Nächstes spielen" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "An Warteschlange anhängen" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Zu Playlist hinzufügen" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Gefällt mir" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Angaben bearbeiten" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Zum Künstler" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Zum Album" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Auf YouTube öffnen" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Löschen" })).toBeTruthy();
  });
});

describe("Like button", () => {
  it("sends PUT /api/likes/{id} for an unliked track", async () => {
    let puts = 0;
    mockFetch({
      "PUT /api/likes/1": () => {
        puts += 1;
        return new Response(null, { status: 204 });
      },
    });
    renderWithProviders(<TrackTable tracks={[track({ liked: false })]} onPlay={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    await waitFor(() => expect(puts).toBe(1));
  });

  it("sends DELETE /api/likes/{id} for a liked track", async () => {
    let deletes = 0;
    mockFetch({
      "DELETE /api/likes/1": () => {
        deletes += 1;
        return new Response(null, { status: 204 });
      },
    });
    renderWithProviders(<TrackTable tracks={[track({ liked: true })]} onPlay={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove from liked songs" }));
    await waitFor(() => expect(deletes).toBe(1));
  });
});

describe("EditTrackDialog", () => {
  it("sends only the changed year", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "PATCH /api/tracks/1": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return track({ year: 1999 });
      },
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "1999" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies).toEqual([{ year: 1999 }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("sends album null when the album is cleared", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "PATCH /api/tracks/1": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return track({ album: null });
      },
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText("Album"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bodies).toEqual([{ album: null }]));
  });

  it("clears a stale save error when reopened", async () => {
    mockFetch({
      "PATCH /api/tracks/1": () =>
        new Response(JSON.stringify({ error: { code: "forbidden", message: "no" } }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details" }));
    fireEvent.change(screen.getByLabelText("Year"), { target: { value: "1999" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("You are not allowed to do that.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details" }));
    expect(screen.queryByText("You are not allowed to do that.")).toBeNull();
  });
});

describe("AddToPlaylistDialog", () => {
  /** A server with the playlists `lists`; `members` are those that have the track. */
  function stubServer(lists: Playlist[], members: TrackPlaylist[], extra: Parameters<typeof mockFetch>[0] = {}) {
    const calls: string[] = [];
    const handlers: Parameters<typeof mockFetch>[0] = {
      "GET /api/playlists": () => lists,
      "GET /api/tracks/1/playlists": () => members,
    };
    for (const { id } of lists) {
      handlers[`POST /api/playlists/${id}/tracks`] = (init) => {
        calls.push(`add ${id} ${String(init?.body)}`);
        members = [...members, { playlist_id: id, can_remove: true }];
        return { added: 1, skipped: 0 };
      };
      handlers[`DELETE /api/playlists/${id}/tracks`] = (init) => {
        calls.push(`remove ${id} ${String(init?.body)}`);
        members = members.filter((entry) => entry.playlist_id !== id);
        return new Response(null, { status: 204 });
      };
    }
    mockFetch({ ...handlers, ...extra });
    return calls;
  }

  function openDialog() {
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist" }));
  }

  const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
  const refused = () =>
    new Response(JSON.stringify({ error: { code: "forbidden", message: "no" } }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });

  it("adds to several playlists and removes from others without closing", async () => {
    const lists = [playlist({ id: 7 }), playlist({ id: 8, name: "Mix 2" }), playlist({ id: 9, name: "Mix 3" })];
    const calls = stubServer(lists, [{ playlist_id: 9, can_remove: true }]);
    renderWithProviders(<TrackMenu track={track()} />);
    openDialog();
    await screen.findByRole("checkbox", { name: /Mix 1/ });
    expect([/Mix 1/, /Mix 2/, /Mix 3/].map((name) => box(name).checked)).toEqual([false, false, true]);

    fireEvent.click(box(/Mix 1/));
    fireEvent.click(box(/Mix 2/));
    fireEvent.click(box(/Mix 3/));
    expect([/Mix 1/, /Mix 2/, /Mix 3/].map((name) => box(name).checked)).toEqual([true, true, false]);
    await waitFor(() => expect(calls).toHaveLength(3));
    const body = '{"track_ids":[1]}';
    expect([...calls].sort()).toEqual([`add 7 ${body}`, `add 8 ${body}`, `remove 9 ${body}`]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([/Mix 1/, /Mix 2/, /Mix 3/].map((name) => box(name).checked)).toEqual([true, true, false]);
    expect(useToast.getState().messages.map((toast) => toast.message).sort()).toEqual([
      "Added “Song A” to “Mix 1”",
      "Added “Song A” to “Mix 2”",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the order of the rows while the library sorts anew", async () => {
    const lists = [playlist({ id: 7 }), playlist({ id: 8, name: "Mix 2" })];
    stubServer(lists, []);
    renderWithProviders(<TrackMenu track={track()} />);
    openDialog();
    await screen.findByRole("checkbox", { name: /Mix 2/ });
    lists.reverse();
    fireEvent.click(box(/Mix 2/));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getAllByRole("checkbox").map((item) => item.closest("label")!.textContent)).toEqual([
      "Mix 12 tracks",
      "Mix 22 tracks",
    ]);
  });

  it("shows only playlists the user may change and locks tracks that others added", async () => {
    const shared = { visibility: "collaborative", is_owner: false, followed: true } as const;
    stubServer(
      [playlist({ id: 7, name: "Together", ...shared }), playlist({ id: 8, name: "Only listening", can_add: false })],
      [{ playlist_id: 7, can_remove: false }],
    );
    renderWithProviders(<TrackMenu track={track()} />);
    openDialog();
    await screen.findByText("Added by someone else");
    expect([box(/Together/).checked, box(/Together/).disabled]).toEqual([true, true]);
    expect(screen.queryByText("Only listening")).toBeNull();
  });

  it("creates a new playlist with the track and stays open", async () => {
    const lists: Playlist[] = [];
    const posted: string[] = [];
    stubServer(lists, [], {
      "POST /api/playlists": () => {
        lists.push(playlist({ id: 9, name: "Fresh" }));
        return lists[0];
      },
      "POST /api/playlists/9/tracks": (init) => {
        posted.push(String(init?.body));
        return { added: 1, skipped: 0 };
      },
      "GET /api/tracks/1/playlists": () => (posted.length > 0 ? [{ playlist_id: 9, can_remove: true }] : []),
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openDialog();
    await screen.findByText("No playlists yet.");
    fireEvent.change(screen.getByLabelText("New playlist"), { target: { value: "Fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(box(/Fresh/).checked).toBe(true));
    expect(posted).toEqual(['{"track_ids":[1]}']);
    expect((screen.getByLabelText("New playlist") as HTMLInputElement).value).toBe("");
  });

  it("sends only one create request when Enter is pressed twice while pending", async () => {
    let creates = 0;
    stubServer([], [], {
      "POST /api/playlists": () => {
        creates += 1;
        return new Promise<Response>(() => {});
      },
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openDialog();
    const input = await screen.findByLabelText("New playlist");
    fireEvent.change(input, { target: { value: "Fresh" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(creates).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(creates).toBe(1);
  });

  it("takes a refused change back and forgets the error when it opens again", async () => {
    stubServer([playlist()], [], { "POST /api/playlists/7/tracks": refused });
    renderWithProviders(<TrackMenu track={track()} />);
    openDialog();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Mix 1/ }));
    await screen.findByText("You are not allowed to do that.");
    expect(box(/Mix 1/).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    openDialog();
    await screen.findByRole("checkbox", { name: /Mix 1/ });
    expect(screen.queryByText("You are not allowed to do that.")).toBeNull();
  });
});

describe("Delete", () => {
  it("asks for confirmation, never window.confirm, and deletes on 204", async () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    let deletes = 0;
    mockFetch({
      "DELETE /api/tracks/1": () => {
        deletes += 1;
        return new Response(null, { status: 204 });
      },
    });
    renderWithProviders(<TrackMenu track={track({ can_delete: true })} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await screen.findByText("Really delete “Song A”?");
    expect(confirmSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletes).toBe(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("shows the translated track_busy error on 409", async () => {
    mockFetch({
      "DELETE /api/tracks/1": () =>
        new Response(JSON.stringify({ error: { code: "track_busy", message: "busy" } }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderWithProviders(<TrackMenu track={track({ can_delete: true })} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await screen.findByText("The track is being downloaded. Try again in a moment.");
    expect(screen.queryByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("context menu", () => {
  it("opens the menu of the row at the pointer on right-click", async () => {
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    const row = screen.getByText("Song A").closest("tr")!;
    const notDefault = fireEvent.contextMenu(row, { clientX: 400, clientY: 100 });
    expect(notDefault).toBe(false);
    const menu = await screen.findByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Play next" })).toBeTruthy();
    expect(menu.style.left).toBe("400px");
    expect(menu.style.top).toBe("100px");
  });

  function mockMenuSize(width: number, height: number) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "menu" ? new DOMRect(0, 0, width, height) : new DOMRect();
    });
  }

  async function openAt(x: number, y: number) {
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    fireEvent.contextMenu(screen.getByText("Song A").closest("tr")!, { clientX: x, clientY: y });
    const { style } = await screen.findByRole("menu");
    return { left: parseFloat(style.left), top: parseFloat(style.top) };
  }

  it("puts the corner of the measured menu at the pointer", async () => {
    mockMenuSize(260, 400);
    expect(await openAt(300, 100)).toEqual({ left: 300, top: 100 });
  });

  it("opens to the left of the pointer without room on the right", async () => {
    mockMenuSize(260, 400);
    const x = window.innerWidth - 50;
    expect(await openAt(x, 100)).toEqual({ left: x - 260, top: 100 });
  });

  it("moves a tall menu up near the bottom-left corner", async () => {
    mockMenuSize(260, 400);
    expect(await openAt(2, window.innerHeight - 10)).toEqual({ left: 8, top: window.innerHeight - 400 - 8 });
  });

  it("caps a context menu wider than the viewport to the viewport width", async () => {
    mockMenuSize(window.innerWidth + 200, 200);
    expect(await openAt(10, 100)).toEqual({ left: 8, top: 100 });
    expect(screen.getByRole("menu").className).toContain("max-w-[calc(100vw-1rem)]");
  });

  it("closes the context menu after choosing an item", async () => {
    await openAt(400, 100);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to queue" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("includes caller extra items in the context menu", async () => {
    renderWithProviders(
      <TrackTable
        tracks={[track()]}
        onPlay={vi.fn()}
        extraItems={() => [{ label: "Remove from this playlist", onSelect: vi.fn() }]}
      />,
    );
    const row = screen.getByText("Song A").closest("tr")!;
    fireEvent.contextMenu(row, { clientX: 400, clientY: 100 });
    await screen.findByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Remove from this playlist" })).toBeTruthy();
  });

  it("passes the context menu state to custom renderActions", async () => {
    renderWithProviders(
      <TrackTable
        tracks={[track()]}
        onPlay={vi.fn()}
        renderActions={(item, _index, context) => (
          <TrackMenu track={item} contextPoint={context.contextPoint} onContextClose={context.onContextClose} />
        )}
      />,
    );
    const row = screen.getByText("Song A").closest("tr")!;
    fireEvent.contextMenu(row, { clientX: 400, clientY: 100 });
    await screen.findByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Play next" })).toBeTruthy();
  });

  it("closes the context menu when clicking outside", async () => {
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    const row = screen.getByText("Song A").closest("tr")!;
    fireEvent.contextMenu(row, { clientX: 400, clientY: 100 });
    await screen.findByRole("menu");
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});

describe("AppLayout", () => {
  it("mounts the toast viewport", () => {
    mockFetch({
      "GET /api/auth/status": () => ({ setup_required: false }),
      "GET /api/auth/me": () => me(),
    });
    renderWithProviders(<AppLayout />, { route: "/" });
    act(() => {
      useToast.getState().show("Added to Mix 1");
    });
    expect(screen.getByText("Added to Mix 1")).toBeTruthy();
  });
});

describe("Toast", () => {
  it("shows messages and hides them after 3 seconds", async () => {
    vi.useFakeTimers();
    try {
      renderWithProviders(<ToastViewport />);
      act(() => {
        useToast.getState().show("Added to Mix 1");
      });
      expect(screen.getByText("Added to Mix 1")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.queryByText("Added to Mix 1")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
