import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { AppLayout } from "../layout/AppLayout";
import type { Me, Playlist, Track } from "../lib/types";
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
  it("adds the track and shows a toast", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "GET /api/playlists": () => [playlist()],
      "POST /api/playlists/7/tracks": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { added: 1, skipped: 0 };
      },
    });
    renderWithProviders(
      <>
        <TrackMenu track={track()} />
        <ToastViewport />
      </>,
    );
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist" }));
    fireEvent.click(await screen.findByRole("button", { name: /Mix 1/ }));
    await screen.findByText("Added to Mix 1");
    expect(bodies).toEqual([{ track_ids: [1] }]);
  });

  it("shows the already-in message when the track is skipped", async () => {
    mockFetch({
      "GET /api/playlists": () => [playlist()],
      "POST /api/playlists/7/tracks": () => ({ added: 0, skipped: 1 }),
    });
    renderWithProviders(
      <>
        <TrackMenu track={track()} />
        <ToastViewport />
      </>,
    );
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist" }));
    fireEvent.click(await screen.findByRole("button", { name: /Mix 1/ }));
    await screen.findByText("Already in Mix 1");
  });

  it("creates a new playlist and adds the track to it", async () => {
    const bodies: unknown[] = [];
    mockFetch({
      "GET /api/playlists": () => [],
      "POST /api/playlists": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return playlist({ id: 9, name: "Fresh" });
      },
      "POST /api/playlists/9/tracks": () => ({ added: 1, skipped: 0 }),
    });
    renderWithProviders(
      <>
        <TrackMenu track={track()} />
        <ToastViewport />
      </>,
    );
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist" }));
    fireEvent.change(await screen.findByLabelText("New playlist"), { target: { value: "Fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText("Added to Fresh");
    expect(bodies).toEqual([{ name: "Fresh" }]);
  });

  it("sends only one create request when Enter is pressed twice while pending", async () => {
    let creates = 0;
    mockFetch({
      "GET /api/playlists": () => [],
      "POST /api/playlists": () => {
        creates += 1;
        return new Promise<Response>(() => {});
      },
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist" }));
    const input = await screen.findByLabelText("New playlist");
    fireEvent.change(input, { target: { value: "Fresh" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(creates).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(creates).toBe(1);
  });

  it("clears a stale add error when reopened", async () => {
    mockFetch({
      "GET /api/playlists": () => [playlist()],
      "POST /api/playlists/7/tracks": () =>
        new Response(JSON.stringify({ error: { code: "forbidden", message: "no" } }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderWithProviders(<TrackMenu track={track()} />);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist" }));
    fireEvent.click(await screen.findByRole("button", { name: /Mix 1/ }));
    await screen.findByText("You are not allowed to do that.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to playlist" }));
    await screen.findByRole("button", { name: /Mix 1/ });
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
    await screen.findByRole("menu");
    expect(screen.getByRole("menuitem", { name: "Play next" })).toBeTruthy();
    const anchor = screen.getByTestId("track-context-menu");
    expect(anchor.style.left).toBe("400px");
    expect(anchor.style.top).toBe("100px");
  });

  it("keeps the context menu inside the viewport near the bottom-left edge", async () => {
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    const row = screen.getByText("Song A").closest("tr")!;
    fireEvent.contextMenu(row, { clientX: 10, clientY: window.innerHeight - 10 });
    await screen.findByRole("menu");
    const anchor = screen.getByTestId("track-context-menu");
    const left = parseFloat(anchor.style.left);
    const top = parseFloat(anchor.style.top);
    expect(left).toBeGreaterThanOrEqual(176);
    expect(left).toBeLessThanOrEqual(window.innerWidth);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThanOrEqual(window.innerHeight - 176);
  });

  it("measures the rendered menu and clamps a wide, tall context menu inside the viewport", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("role") === "menu") {
        return {
          x: 0,
          y: 0,
          width: 260,
          height: 400,
          top: 0,
          left: 0,
          right: 260,
          bottom: 400,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) } as DOMRect;
    });
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    const row = screen.getByText("Song A").closest("tr")!;
    fireEvent.contextMenu(row, { clientX: 10, clientY: window.innerHeight - 10 });
    await screen.findByRole("menu");
    const anchor = screen.getByTestId("track-context-menu");
    await waitFor(() => expect(parseFloat(anchor.style.left)).toBeGreaterThanOrEqual(260 + 8));
    const left = parseFloat(anchor.style.left);
    const top = parseFloat(anchor.style.top);
    expect(left).toBeLessThanOrEqual(window.innerWidth - 8);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top).toBeLessThanOrEqual(window.innerHeight - 400 - 8);
  });

  it("caps a context menu wider than the viewport to the viewport width", async () => {
    const wide = window.innerWidth + 200;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("role") === "menu") {
        return {
          x: 0,
          y: 0,
          width: wide,
          height: 200,
          top: 0,
          left: 0,
          right: wide,
          bottom: 200,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) } as DOMRect;
    });
    renderWithProviders(<TrackTable tracks={[track()]} onPlay={vi.fn()} />);
    const row = screen.getByText("Song A").closest("tr")!;
    fireEvent.contextMenu(row, { clientX: 10, clientY: 100 });
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(menu.style.maxWidth).toBe(`${window.innerWidth - 16}px`));
    const anchor = screen.getByTestId("track-context-menu");
    expect(parseFloat(anchor.style.left)).toBeGreaterThanOrEqual(window.innerWidth - 8);
    expect(parseFloat(anchor.style.left)).toBeLessThanOrEqual(window.innerWidth - 8);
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
