import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Route, Routes, useLocation } from "react-router";
import { renderWithProviders } from "../test/render";
import { usePasteImport } from "./usePasteImport";

function PasteProbe() {
  usePasteImport();
  const location = useLocation();
  return (
    <div>
      <div data-testid="location">{`${location.pathname}${location.search}`}</div>
      <input data-testid="field" />
    </div>
  );
}

function pasteOn(target: EventTarget, text: string) {
  const event = new Event("paste", { bubbles: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  target.dispatchEvent(event);
}

function renderProbe() {
  return renderWithProviders(
    <Routes>
      <Route path="/" element={<PasteProbe />} />
      <Route path="/import" element={<PasteProbe />} />
    </Routes>,
    { route: "/" },
  );
}

beforeEach(() => {
  cleanup();
});

afterEach(() => {
  cleanup();
});

describe("usePasteImport", () => {
  it("navigates to the import page when a YouTube link is pasted on the body", async () => {
    renderProbe();
    pasteOn(document.body, "https://youtu.be/dQw4w9WgXcQ");
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        "/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ",
      );
    });
  });

  it("ignores a paste into an input", async () => {
    renderProbe();
    pasteOn(screen.getByTestId("field"), "https://youtu.be/dQw4w9WgXcQ");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByTestId("location").textContent).toBe("/");
  });


  it("navigates to the import page when a Spotify playlist link is pasted", async () => {
    renderProbe();
    pasteOn(document.body, "https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe");
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        "/import?url=https%3A%2F%2Fopen.spotify.com%2Fplaylist%2F37i9dQZF1DX4UtSsGT1Sbe",
      );
    });
  });

  it("navigates to the import page when a SoundCloud link is pasted", async () => {
    renderProbe();
    pasteOn(document.body, "https://on.soundcloud.com/1tHgY");
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe("/import?url=https%3A%2F%2Fon.soundcloud.com%2F1tHgY");
    });
  });

  it("ignores plain text", async () => {
    renderProbe();
    pasteOn(document.body, "hello world");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByTestId("location").textContent).toBe("/");
  });
});