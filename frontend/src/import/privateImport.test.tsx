/** The switch "Private" and what the imports send because of it. */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { Me } from "../lib/types";
import { SearchPage } from "../search/SearchPage";
import { PrivateImportSetting } from "../settings/PrivateImportSetting";
import { mockFetch, renderWithProviders } from "../test/render";
import { YtMusicAlbumPage } from "../ytmusic/YtMusicAlbumPage";
import { useMe } from "../auth/useMe";
import { PrivateSwitch, usePrivateImportStore } from "./PrivateSwitch";

const song = {
  youtube_id: "ytm00000001",
  title: "Song 1",
  artists: ["Daft Punk"],
  artist_ids: [null],
  album: "Discovery",
  duration_s: 200,
  thumbnail_url: null,
  existing_track_id: null,
};
const album = {
  browse_id: "MPREb_1",
  title: "Discovery",
  artists: ["Daft Punk"],
  artist_ids: [null],
  kind: "album",
  year: 2001,
  thumbnail_url: null,
};

let user: Partial<Me>;
let bodies: unknown[];

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  usePrivateImportStore.getState().reset();
  user = { id: 1, username: "ada", import_private: false };
  bodies = [];
  const post = (init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return { id: 1, items: [] };
  };
  mockFetch({
    "GET /api/auth/me": () => user,
    "PATCH /api/me": (init) => (user = { ...user, ...(JSON.parse(String(init?.body)) as Partial<Me>) }),
    "GET /api/search": () => ({ youtube: null, tracks: [], artists: [], albums: [], playlists: [] }),
    "GET /api/ytmusic/search": () => ({ songs: [song], albums: [album], artists: [] }),
    "GET /api/ytmusic/albums/MPREb_1": () => ({ ...album, tracks: [song] }),
    "POST /api/import": post,
    "POST /api/ytmusic/albums/MPREb_1/import": post,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const toggle = () => screen.findByRole<HTMLInputElement>("checkbox", { name: "Private" });

it("stays as chosen from the search to the album", async () => {
  renderWithProviders(
    <Routes>
      <Route path="/search" element={<SearchPage />} />
      <Route path="/ytmusic/albums/:id" element={<YtMusicAlbumPage />} />
    </Routes>,
    { route: "/search?q=daft" },
  );
  const add = await screen.findByRole("button", { name: "Download Song 1" });
  expect((await toggle()).checked).toBe(false);
  fireEvent.click(add);
  await waitFor(() => expect(bodies).toHaveLength(1));
  fireEvent.click(await toggle());
  fireEvent.click(await screen.findByRole("button", { name: "Download Song 1" }));
  await waitFor(() => expect(bodies).toHaveLength(2));

  fireEvent.click(screen.getByRole("link", { name: "Discovery" }));
  const download = await screen.findByRole("button", { name: "Download album" });
  expect((await toggle()).checked).toBe(true);
  fireEvent.click(download);
  await waitFor(() => expect(bodies).toHaveLength(3));
  expect(bodies).toEqual([
    expect.objectContaining({ private: false }),
    expect.objectContaining({ private: true }),
    { private: true },
  ]);
});

function Setting() {
  const me = useMe().data;
  return me ? <PrivateImportSetting user={me} /> : null;
}

it("starts with the default of the user, a new default replaces the choice", async () => {
  renderWithProviders(
    <>
      <Setting />
      <PrivateSwitch />
    </>,
  );
  expect((await toggle()).checked).toBe(false);
  fireEvent.click(await toggle());
  fireEvent.click(await toggle());
  expect(usePrivateImportStore.getState().choice?.value).toBe(false);
  fireEvent.click(screen.getByRole("checkbox", { name: /Import songs privately/ }));
  await waitFor(async () => expect((await toggle()).checked).toBe(true));
});
