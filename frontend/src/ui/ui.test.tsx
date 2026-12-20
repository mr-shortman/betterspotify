import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, IconButton } from "./Button";
import { ConfirmDialog, Dialog } from "./Dialog";
import { Menu } from "./Menu";
import { Spinner } from "./Spinner";
import { renderWithProviders } from "../test/render";

afterEach(cleanup);

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Test dialog">
        <p>Dialog body</p>
      </Dialog>
    </>
  );
}

describe("UI primitives", () => {
  it("renders button variants and icon button labels", () => {
    renderWithProviders(
      <>
        <Button variant="primary" size="sm">
          Save
        </Button>
        <IconButton label="Delete track">x</IconButton>
        <Spinner />
      </>,
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    const icon = screen.getByRole("button", { name: "Delete track" });
    expect(icon.getAttribute("title")).toBe("Delete track");
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
  });

  it("Dialog closes on Escape and backdrop click but not inside, and restores focus", async () => {
    renderWithProviders(<DialogHarness />);
    const trigger = screen.getByRole("button", { name: "Open dialog" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Test dialog" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.click(screen.getByText("Dialog body"));
    expect(screen.queryByRole("dialog")).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const reopened = await screen.findByRole("dialog");
    fireEvent.click(reopened.parentElement!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ConfirmDialog calls onConfirm once and closes", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    renderWithProviders(
      <ConfirmDialog
        open
        title="Delete?"
        message="Really delete?"
        confirmLabel="Delete"
        danger
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Menu opens on click, selects an item, closes and supports keyboard navigation", async () => {
    const onSelect = vi.fn();
    renderWithProviders(
      <Menu
        trigger={(props) => (
          <button type="button" {...props}>
            Actions
          </button>
        )}
        items={[
          { label: "First", onSelect: () => onSelect("first") },
          { separator: true },
          { label: "Disabled", onSelect: vi.fn(), disabled: true },
          { label: "Second", onSelect: () => onSelect("second") },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    const first = screen.getByRole("menuitem", { name: "First" });
    const second = screen.getByRole("menuitem", { name: "Second" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);

    fireEvent.click(first);
    expect(onSelect).toHaveBeenCalledWith("first");
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});
