import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLocale } from "../i18n";
import type { AlbumDetail } from "../lib/types";
import { mockFetch, renderWithProviders } from "../test/render";
import { ToastViewport, useToast } from "../ui/Toast";
import { AlbumPage } from "./AlbumPage";

const album: AlbumDetail = {
  id: 4,
  title: "The Wall",
  year: 1979,
  artist: { id: 3, name: "Pink Floyd" },
  track_count: 0,
  cover_youtube_id: null,
  favorite: false,
  tracks: [],
  duration_s: 0,
};

function renderPage() {
  renderWithProviders(
    <>
      <AlbumPage />
      <ToastViewport />
    </>,
    { route: "/albums/4", path: "/albums/:id" },
  );
}

beforeEach(() => {
  useLocale.setState({ locale: "en" });
  useToast.setState({ messages: [] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("makes an album a favorite and takes it back", async () => {
  let favorite = false;
  mockFetch({
    "GET /api/albums/4": () => ({ ...album, favorite }),
    "PUT /api/albums/4/favorite": () => {
      favorite = true;
      return new Response(null, { status: 204 });
    },
    "DELETE /api/albums/4/favorite": () => {
      favorite = false;
      return new Response(null, { status: 204 });
    },
  });
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Add to favorites" }));
  const star = await screen.findByRole<HTMLButtonElement>("button", { name: "Remove from favorites" });
  expect(star.getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(star.disabled).toBe(false));
  expect(favorite).toBe(true);
  fireEvent.click(star);
  await screen.findByRole("button", { name: "Add to favorites" });
  await waitFor(() => expect(favorite).toBe(false));
});

it("takes the star back when the server refuses it", async () => {
  mockFetch({ "GET /api/albums/4": () => album });
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Add to favorites" }));
  await screen.findByText("Not found.");
  expect(screen.getByRole("button", { name: "Add to favorites" })).toBeTruthy();
});
