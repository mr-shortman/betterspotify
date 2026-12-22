import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { SharePage } from "./SharePage";
import { extractLink } from "./extractLink";

afterEach(cleanup);

describe("extractLink", () => {
  it("takes the first YouTube URL from url, then text, then title", () => {
    expect(extractLink({ url: "", text: "Check this https://youtu.be/dQw4w9WgXcQ.", title: "" })).toBe(
      "https://youtu.be/dQw4w9WgXcQ",
    );
    expect(extractLink({ url: "https://www.youtube.com/watch?v=x", text: "some text", title: "" })).toBe(
      "https://www.youtube.com/watch?v=x",
    );
    expect(extractLink({ url: "", text: "", title: "Check (https://music.youtube.com/watch?v=y)" })).toBe(
      "https://music.youtube.com/watch?v=y",
    );
    expect(extractLink({ url: "", text: "", title: "" })).toBeNull();
    expect(extractLink({ url: "no link", text: "no link", title: "no link" })).toBeNull();
  });
});

function LocationProbe() {
  const location = useLocation();
  const navigationType = useNavigationType();
  return createElement(
    "div",
    null,
    createElement("div", { "data-testid": "location" }, location.pathname + location.search),
    createElement("div", { "data-testid": "navigation-type" }, navigationType),
  );
}

function renderShare(initialEntry: string) {
  return render(
    createElement(
      MemoryRouter,
      { initialEntries: [initialEntry] },
      createElement(
        Routes,
        null,
        createElement(Route, { path: "/share", element: createElement(SharePage) }),
        createElement(Route, { path: "/import", element: createElement(LocationProbe) }),
      ),
    ),
  );
}

describe("extractLink with Spotify and SoundCloud", () => {
  const only = (text: string) => extractLink({ url: "", text, title: "" });

  it("finds playlists, artists and tracks", () => {
    const playlist = "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe?si=abc123&pi=u-x";
    expect(only(playlist)).toBe(playlist);
    expect(only(`Hör dir „VicoList“ auf Spotify an: ${playlist}`)).toBe(playlist);
    expect(only("https://open.spotify.com/intl-de/artist/1lLgIp4jmzR5DYm03AjBBK")).toContain("/artist/");
    expect(only("spotify:playlist:37i9dQZF1DX4UtSsGT1Sbe")).toBe("spotify:playlist:37i9dQZF1DX4UtSsGT1Sbe");
    expect(only("Listen: https://soundcloud.com/artist/song.")).toBe("https://soundcloud.com/artist/song");
  });

  it("ignores links that only mention a service", () => {
    expect(only("https://example.org/?next=youtube.com/watch")).toBeNull();
    expect(only("https://notspotify.com/playlist/1")).toBeNull();
  });
});

describe("SharePage", () => {
  it("opens the import with a shared Spotify playlist", () => {
    renderShare("/share?title=VicoList&text=https%3A%2F%2Fopen.spotify.com%2Fplaylist%2F37i9dQZF1DX4UtSsGT1Sbe%3Fsi%3Dx");
    expect(screen.getByTestId("location").textContent).toBe(
      "/import?url=https%3A%2F%2Fopen.spotify.com%2Fplaylist%2F37i9dQZF1DX4UtSsGT1Sbe%3Fsi%3Dx",
    );
  });


  it("navigates to /import with the extracted url (replace)", () => {
    renderShare("/share?text=Check%20this%20https://youtu.be/dQw4w9WgXcQ.");
    expect(screen.getByTestId("location").textContent).toBe("/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ");
    expect(screen.getByTestId("navigation-type").textContent).toBe("REPLACE");
  });

  it("shows a message and a link to /import when no YouTube link is found", () => {
    renderShare("/share?text=hello");
    expect(screen.getByText("No YouTube, Spotify or SoundCloud link found in the shared content.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open import" }).getAttribute("href")).toBe("/import");
  });
});