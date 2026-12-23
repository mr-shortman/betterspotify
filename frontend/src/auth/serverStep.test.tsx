import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopShell } from "../desktop/shell";
import { useLocale } from "../i18n";
import * as native from "../native/app";
import { renderWithProviders } from "../test/render";
import { LoginPage } from "./LoginPage";

vi.mock("../native/app", () => ({ nativeApp: null, appMismatch: false }));

const app = native as { nativeApp: unknown; appMismatch: boolean };

beforeEach(() => {
  useLocale.setState({ locale: "en" });
});

afterEach(() => {
  cleanup();
  delete window.betterspotifyDesktop;
  app.nativeApp = null;
  app.appMismatch = false;
});

describe("the login as the second step of an app", () => {
  it("is the only step in a browser", () => {
    renderWithProviders(<LoginPage />);
    expect(screen.getByRole("heading", { name: "Log in" })).toBeDefined();
    expect(screen.queryByText("Step 2 of 2")).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("leads back to the server in the desktop app", () => {
    const changeServer = vi.fn();
    window.betterspotifyDesktop = { changeServer } as unknown as DesktopShell;
    renderWithProviders(<LoginPage />);
    expect(screen.getByText("Step 2 of 2")).toBeDefined();
    expect(screen.getByText(window.location.host)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(changeServer).toHaveBeenCalled();
  });

  it("leads back to the server in the Android app", () => {
    const send = vi.fn();
    app.nativeApp = { send };
    renderWithProviders(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(send).toHaveBeenCalledWith({ type: "change_server" });
  });

  it("offers no way back in an Android app that does not understand this page", () => {
    app.appMismatch = true;
    renderWithProviders(<LoginPage />);
    expect(screen.getByText("Step 2 of 2")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
  });
});
