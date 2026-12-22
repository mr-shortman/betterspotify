import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQuery } from "@tanstack/react-query";
import { useLocale } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { JobDetail, Playlist, PlaylistDetail, PlaylistEntry, Track, VideoPreview } from "../lib/types";
import { ImportPage } from "../import/ImportPage";
import { resetPlayer, usePlayer } from "../player/store";
import { mockFetch, renderWithProviders } from "../test/render";
import { PlaylistPage } from "./PlaylistPage";
import { SortableTrackTable, usePlaylistReorder } from "./SortableTrackTable";

function track(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id,
    youtube_id: `vid0000000${id}`,
    soundcloud_url: null,
    uploaded: false,
    private: false,
    title: `Song ${id}`,
    artist: { id: 1, name: "Artist" },
    album: null,
    year: null,
    duration_s: 180,
    status: "ready",
    error_code: null,
    error: null,
    has_cover: false,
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

function playlist(id: number, overrides: Partial<Playlist> = {}): Playlist {
  return {
    id,
    name: "My playlist",
    description: "",
    visibility: "private",
    owner: { id: 1, username: "ada" },
    track_count: 0,
    duration_s: 0,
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

function entry(track: Track, position = 0, overrides: Partial<PlaylistEntry> = {}): PlaylistEntry {
  return { track, position, added_by: null, added_at: "2026-01-01T00:00:00Z", can_remove: true, ...overrides };
}

function detail(id: number, entries: PlaylistEntry[], overrides: Partial<Playlist> = {}): PlaylistDetail {
  return { ...playlist(id, overrides), entries };
}

function videoPreview(overrides: Partial<VideoPreview> = {}): VideoPreview {
  return {
    youtube_id: "vid00000001",
    title: "Song A",
    artist: "Artist A",
    album: null,
    year: null,
    duration_s: 185,
    thumbnail_url: null,
    source_title: "Song A",
    source_channel: "Channel A",
    existing_track_id: null,
    ...overrides,
  };
}

function job(id: number): JobDetail {
  return {
    id,
    url: `https://youtu.be/${id}`,
    type: "video",
    title: "Song A",
    status: "queued",
    total: 1,
    done: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    unresolved: 0,
    archived_at: null,
    private: false,
    playlist_id: null,
    created_at: "2026-01-01T10:00:00Z",
    finished_at: null,
    user: { id: 1, username: "ada" },
    items: [],
  };
}

function bodyOf(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
}

function renderPage() {
  return renderWithProviders(<PlaylistPage />, { route: "/playlists/1", path: "/playlists/:id" });
}

let reorderHandler: ((from: number, to: number) => void) | null = null;

/** Mirrors PlaylistPage's reorder wiring: query the detail, expose the drop handler, show reorder errors. */
function ReorderHarness() {
  const locale = useLocale((state) => state.locale);
  const detailQuery = useQuery({
    queryKey: ["playlist", 1],
    queryFn: () => api.get<PlaylistDetail>("/api/playlists/1"),
  });
  const reorder = usePlaylistReorder(1);
  reorderHandler = reorder.reorder;
  return (
    <div>
      <SortableTrackTable entries={detailQuery.data?.entries ?? []} onReorder={reorder.reorder} onPlay={() => {}} />
      {reorder.error && <p role="alert">{errorMessage(reorder.error, locale)}</p>}
    </div>
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  resetPlayer();
  reorderHandler = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PlaylistPage header", () => {
  it("shows Edit and Delete for the owner and no Follow", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, [entry(track(1))]) });
    renderPage();
    await screen.findByRole("heading", { name: "My playlist" });
    expect(screen.getByText("Playlist · Private")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });

  it("opens the visibility directly with Share", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, [entry(track(1))]) });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Share" }));
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: /Private/ }));
  });

  it("shows Follow instead of Edit and Delete for a non-owner and sends PUT on click", async () => {
    let putCalls = 0;
    mockFetch({
      "GET /api/playlists/1": () =>
        detail(1, [entry(track(1), 0, { can_remove: false })], {
          is_owner: false,
          followed: false,
          visibility: "shared",
          can_add: false,
          can_reorder: false,
        }),
      "PUT /api/playlists/1/follow": () => {
        putCalls += 1;
        return null;
      },
    });
    renderPage();
    await screen.findByRole("button", { name: "Follow" });
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByText("Playlist · Shared")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Follow" }));
    await waitFor(() => expect(putCalls).toBe(1));
  });

  it("removes the playlist detail cache when the playlist is deleted", async () => {
    let deleteCalls = 0;
    mockFetch({
      "GET /api/playlists/1": () => detail(1, [entry(track(1))]),
      "DELETE /api/playlists/1": () => {
        deleteCalls += 1;
        return null;
      },
    });
    const { queryClient } = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(queryClient.getQueryData(["playlist", 1])).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete playlist" });
    expect(deleteCalls).toBe(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(deleteCalls).toBe(1);
      expect(queryClient.getQueryData(["playlist", 1])).toBeUndefined();
    });
  });

  it("shows the empty-playlist hint without a track table", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, []) });
    renderPage();
    await screen.findByText("Find tracks in Search or the Library and add them with the … menu.");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("starts playback with the playlist context on Play", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, [entry(track(1)), entry(track(2))]) });
    renderPage();
    const playButtons = await screen.findAllByRole("button", { name: "Play" });
    fireEvent.click(playButtons[0]!);
    const state = usePlayer.getState();
    expect(state.context).toEqual({ type: "playlist", id: 1 });
    expect(state.queue.map((item) => item.id)).toEqual([1, 2]);
    expect(state.isPlaying).toBe(true);
  });

  it("toggles shuffle when the queue belongs to this playlist and keeps the current track", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, [entry(track(1)), entry(track(2)), entry(track(3))]) });
    usePlayer
      .getState()
      .playContext([track(1), track(2), track(3)], 1, { type: "playlist", id: 1 });
    renderPage();
    await screen.findByText("Song 1");
    const shuffleButton = screen.getByRole("button", { name: "Shuffle" });
    expect(shuffleButton.getAttribute("aria-pressed")).toBe("false");
    expect(shuffleButton.className).not.toContain("text-accent");

    fireEvent.click(shuffleButton);
    let state = usePlayer.getState();
    expect(state.shuffle).toBe(true);
    expect(state.index).toBe(1);
    expect(state.queue[state.index]?.id).toBe(2);
    expect(shuffleButton.getAttribute("aria-pressed")).toBe("true");
    expect(shuffleButton.className).toContain("bg-accent");

    fireEvent.click(shuffleButton);
    state = usePlayer.getState();
    expect(state.shuffle).toBe(false);
    expect(state.index).toBe(1);
    expect(state.queue[state.index]?.id).toBe(2);
    expect(shuffleButton.getAttribute("aria-pressed")).toBe("false");
  });

  it("shuffle-plays the playlist with shuffle on when the queue has a different context", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, [entry(track(1)), entry(track(2)), entry(track(3))]) });
    usePlayer
      .getState()
      .playContext([track(9)], 0, { type: "playlist", id: 2 });
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    renderPage();
    await screen.findByText("Song 1");
    fireEvent.click(screen.getByRole("button", { name: "Shuffle" }));
    random.mockRestore();
    const state = usePlayer.getState();
    expect(state.context).toEqual({ type: "playlist", id: 1 });
    expect(state.shuffle).toBe(true);
    expect(state.index).toBe(2);
    expect(state.queue[state.index]?.id).toBe(3);
    expect(screen.getByRole("button", { name: "Shuffle" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the owner actions and visibility hints in German", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, [entry(track(1))]) });
    useLocale.setState({ locale: "de" });
    renderPage();
    await screen.findByRole("button", { name: "Bearbeiten" });
    expect(screen.queryByRole("button", { name: "Folgen" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bearbeiten" }));
    expect(screen.getByRole("button", { name: "Löschen" })).toBeTruthy();
    expect(screen.getByText("Nur du")).toBeTruthy();
    expect(screen.getByText("Andere können zusätzlich Titel hinzufügen")).toBeTruthy();
  });
});

describe("EditPlaylistDialog", () => {
  it("sends a PATCH with only the changed fields", async () => {
    const patchBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/playlists/1": () => detail(1, [entry(track(1))]),
      "PATCH /api/playlists/1": (init) => {
        patchBodies.push(bodyOf(init));
        return detail(1, [entry(track(1))], { name: "Renamed" });
      },
    });
    renderPage();
    await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({ name: "Renamed" });
  });

  it("shows no stale error after a failed save and reopening the dialog", async () => {
    mockFetch({
      "GET /api/playlists/1": () => detail(1, [entry(track(1))]),
      "PATCH /api/playlists/1": () =>
        new Response(JSON.stringify({ error: { code: "validation_error", message: "bad" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderPage();
    await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Please check your input.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByText("Please check your input.")).toBeNull();
  });

  it("keeps unsaved name edits when the playlist refetches while the dialog stays open", async () => {
    let getCalls = 0;
    mockFetch({
      "GET /api/playlists/1": () => {
        getCalls += 1;
        return detail(1, [entry(track(1))], { has_custom_cover: getCalls > 1 });
      },
      "PUT /api/playlists/1/cover": () => detail(1, [entry(track(1))], { has_custom_cover: true }),
    });
    renderPage();
    await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Unsaved name" } });
    const cover = new File(["bytes"], "cover.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Cover"), { target: { files: [cover] } });
    await waitFor(() => expect(getCalls).toBeGreaterThanOrEqual(2));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Unsaved name");
  });

  it("choosing Collaborative sends visibility collaborative", async () => {
    const patchBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/playlists/1": () => detail(1, [entry(track(1))]),
      "PATCH /api/playlists/1": (init) => {
        patchBodies.push(bodyOf(init));
        return detail(1, [entry(track(1))], { visibility: "collaborative" });
      },
    });
    renderPage();
    await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("radio", { name: /Collaborative/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({ visibility: "collaborative" });
  });
});

describe("playlist entries", () => {
  it("offers Remove from this playlist only for removable entries and sends the track id", async () => {
    const deleteBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/playlists/1": () =>
        detail(1, [entry(track(1), 0, { can_remove: true }), entry(track(2), 1, { can_remove: false })]),
      "DELETE /api/playlists/1/tracks": (init) => {
        deleteBodies.push(bodyOf(init));
        return null;
      },
    });
    renderPage();
    await screen.findByText("Song 1");
    const triggers = screen.getAllByRole("button", { name: "Track options" });

    fireEvent.click(triggers[1]!);
    expect(screen.queryByRole("menuitem", { name: "Remove from this playlist" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.click(triggers[0]!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove from this playlist" }));
    await waitFor(() => expect(deleteBodies).toHaveLength(1));
    expect(deleteBodies[0]).toEqual({ track_ids: [1] });
  });
});

describe("reorder", () => {
  it("sends the complete new order of track ids", async () => {
    const orderBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/playlists/1": () => detail(1, [entry(track(1)), entry(track(2)), entry(track(3))]),
      "PATCH /api/playlists/1/tracks/order": (init) => {
        orderBodies.push(bodyOf(init));
        return null;
      },
    });
    renderWithProviders(<ReorderHarness />, { route: "/" });
    await screen.findByText("Song 1");
    await act(async () => {
      reorderHandler!(0, 2);
    });
    await waitFor(() => expect(orderBodies).toHaveLength(1));
    expect(orderBodies[0]).toEqual({ track_ids: [2, 3, 1] });
  });

  it("updates the cached order immediately while the request is in flight", async () => {
    let resolvePatch: (() => void) | undefined;
    mockFetch({
      "GET /api/playlists/1": () => detail(1, [entry(track(1)), entry(track(2)), entry(track(3))]),
      "PATCH /api/playlists/1/tracks/order": () =>
        new Promise<void>((resolve) => {
          resolvePatch = resolve;
        }),
    });
    const { queryClient } = renderWithProviders(<ReorderHarness />, { route: "/" });
    await screen.findByText("Song 1");
    act(() => {
      reorderHandler!(0, 2);
    });
    await waitFor(() => expect(resolvePatch).toBeTruthy());
    const cached = queryClient.getQueryData<PlaylistDetail>(["playlist", 1]);
    expect(cached?.entries.map((item) => item.track.id)).toEqual([2, 3, 1]);
    await act(async () => {
      resolvePatch?.();
    });
  });

  it("shows the translated order_mismatch message and refetches on 400", async () => {
    let getCalls = 0;
    mockFetch({
      "GET /api/playlists/1": () => {
        getCalls += 1;
        return detail(1, [entry(track(1)), entry(track(2)), entry(track(3))]);
      },
      "PATCH /api/playlists/1/tracks/order": () =>
        new Response(JSON.stringify({ error: { code: "order_mismatch", message: "stale" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
    });
    renderWithProviders(<ReorderHarness />, { route: "/" });
    await screen.findByText("Song 1");
    await waitFor(() => expect(getCalls).toBe(1));
    await act(async () => {
      reorderHandler!(0, 2);
    });
    await screen.findByText("The playlist changed meanwhile. Please reload.");
    await waitFor(() => expect(getCalls).toBeGreaterThanOrEqual(2));
  });

  it("shows drag handles for every row of a sortable playlist", async () => {
    mockFetch({ "GET /api/playlists/1": () => detail(1, [entry(track(1)), entry(track(2))]) });
    renderPage();
    await screen.findByText("Song 1");
    expect(screen.getAllByRole("button", { name: "Reorder" })).toHaveLength(2);
  });
});

describe("import target playlist", () => {
  it("sends playlist_id when a playlist is selected for a video card", async () => {
    const importBodies: Record<string, unknown>[] = [];
    mockFetch({
      "GET /api/import/jobs": () => [],
      "GET /api/playlists": () => [
        playlist(1, { name: "Road trip", can_add: true }),
        playlist(2, { name: "Read only", can_add: false }),
      ],
      "POST /api/import/preview": () => ({ kind: "video", video: videoPreview() }),
      "POST /api/import": (init) => {
        importBodies.push(bodyOf(init));
        return job(1);
      },
    });
    renderWithProviders(<ImportPage />, { route: "/import?add=1" });
    fireEvent.change(screen.getByLabelText("Links"), { target: { value: "https://youtu.be/a" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const select = (await screen.findByLabelText("Add to playlist")) as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => option.textContent);
    expect(options).toEqual(["None", "Road trip"]);
    fireEvent.change(select, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to library" }));
    await waitFor(() => expect(importBodies).toHaveLength(1));
    expect(importBodies[0]).toEqual({ url: "https://youtu.be/a", mode: "video", playlist_id: 1 });
  });
});