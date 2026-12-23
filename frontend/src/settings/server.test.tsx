import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopShell } from "../desktop/shell";
import { useLocale } from "../i18n";
import { useConnection } from "../lib/connection";
import { openServer, originOf } from "../lib/serverAddress";
import { renderWithProviders } from "../test/render";
import { ServerSection } from "./ServerSection";

vi.mock("../lib/serverAddress", async (original) => ({
  ...(await original<typeof import("../lib/serverAddress")>()),
  openServer: vi.fn(),
}));
beforeEach(() => {
  useLocale.setState({ locale: "en" });
  vi.mocked(openServer).mockClear();
});

afterEach(() => {
  cleanup();
  delete window.betterspotifyDesktop;
});

function openDialog() {
  renderWithProviders(<ServerSection />);
  fireEvent.click(screen.getByRole("button", { name: "Change server" }));
}

function submit(address: string) {
  fireEvent.change(screen.getByLabelText("Server address"), { target: { value: address } });
  fireEvent.submit(screen.getByLabelText("Server address"));
}

describe("originOf", () => {
  it("keeps only the origin and takes a missing scheme from the page", () => {
    expect(originOf(" music.example.com ", "https:")).toBe("https://music.example.com");
    expect(originOf("192.168.1.5:8000", "http:")).toBe("http://192.168.1.5:8000");
    expect(originOf("http://ada:secret@host:8000/login?x=1#y", "https:")).toBe("http://host:8000");
  });

  it("refuses what is no web address", () => {
    for (const text of ["", "two words", "ftp://host", "javascript:alert(1)", "javascript://host/%0aalert(1)"]) {
      expect(originOf(text, "https:")).toBeNull();
    }
  });
});

describe("ServerSection", () => {
  it("cannot change the server in the offline mode", () => {
    useConnection.setState({ offlineMode: true });
    renderWithProviders(<ServerSection />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Change server" }).disabled).toBe(true);
    useConnection.setState({ offlineMode: false });
  });

  it("opens the other server in a browser", () => {
    openDialog();
    submit("https://other.example.com/library");
    expect(openServer).toHaveBeenCalledWith("https://other.example.com");
  });

  it("says why an address does not work", () => {
    openDialog();
    submit("no address");
    expect(screen.getByRole("alert").textContent).toBe("This is not a valid address.");
    submit(window.location.origin);
    expect(screen.getByRole("alert").textContent).toBe("You are already on this server.");
    expect(openServer).not.toHaveBeenCalled();
  });

  it("lets the desktop app ask for the address", () => {
    const changeServer = vi.fn();
    window.betterspotifyDesktop = { changeServer } as unknown as DesktopShell;
    openDialog();
    expect(changeServer).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
