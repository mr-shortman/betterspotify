import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import { fakeTrack } from "../test/fakePlayerServer";
import { mockFetch, renderWithProviders } from "../test/render";
import { CoverDialog } from "./CoverDialog";

const track = fakeTrack(1, { album: { id: 4, title: "Album A" }, has_cover: true, cover_id: "original001" });
const online = "https://lh3.googleusercontent.com/a=w226-h226";
let sent: { path: string; body: unknown }[];

function serve() {
  const record = (path: string) => (init?: RequestInit) => {
    sent.push({ path, body: init?.body instanceof FormData ? init.body.get("file") : JSON.parse(String(init?.body)) });
    return track;
  };
  mockFetch({
    "GET /api/tracks/1/covers": () => [
      { cover_id: "original001", kind: "original", title: "Song 1" },
      { cover_id: "albumcover1", kind: "album", title: "Song 2" },
    ],
    "GET /api/tracks/1/covers/search": () => [
      { url: online, kind: "single", title: "Song 1", artist: "Artist", year: 2020 },
    ],
    "PUT /api/tracks/1/cover": record("PUT"),
    "POST /api/tracks/1/cover": record("POST"),
  });
}

beforeEach(() => {
  sent = [];
  useLocale.setState({ locale: "en" });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
  serve();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });

describe("CoverDialog", () => {
  it("shows the current cover as chosen and saves another one", async () => {
    const onClose = vi.fn();
    renderWithProviders(<CoverDialog open onClose={onClose} track={track} />);
    const original = await screen.findByRole("button", { name: "Original" });
    expect(original.getAttribute("aria-pressed")).toBe("true");
    expect(save().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Song 2" }));
    fireEvent.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent).toEqual([{ path: "PUT", body: { cover_id: "albumcover1", whole_album: false } }]);
  });

  it("takes one of YouTube Music for the whole album", async () => {
    renderWithProviders(<CoverDialog open onClose={() => undefined} track={track} />);
    fireEvent.click(await screen.findByRole("button", { name: /Single · 2020/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "For all songs of “Album A”" }));
    fireEvent.click(save());
    await waitFor(() => expect(sent).toEqual([{ path: "PUT", body: { url: online, whole_album: true } }]));
  });

  it("removes the cover", async () => {
    renderWithProviders(<CoverDialog open onClose={() => undefined} track={track} />);
    fireEvent.click(await screen.findByRole("button", { name: "No cover" }));
    fireEvent.click(save());
    await waitFor(() => expect(sent).toEqual([{ path: "PUT", body: { cover_id: null, whole_album: false } }]));
  });

  it("uploads a picture", async () => {
    renderWithProviders(<CoverDialog open onClose={() => undefined} track={track} />);
    await screen.findByRole("button", { name: "Original" });
    const file = new File(["x"], "a.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Upload image"), { target: { files: [file] } });
    expect(screen.getByRole("button", { name: "Your image" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.path).toBe("POST");
    expect(sent[0]?.body).toBeInstanceOf(File);
  });

  it("belongs to all songs when it is opened for an album", async () => {
    const album = { title: "Album A", cover_youtube_id: "albumcover1" };
    renderWithProviders(<CoverDialog open onClose={() => undefined} track={track} album={album} />);
    expect((await screen.findByRole("button", { name: "Song 2" })).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Original" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(save());
    await waitFor(() => expect(sent).toEqual([{ path: "PUT", body: { cover_id: "albumcover1", whole_album: true } }]));
  });
});
