/** The back gesture of Android: close what lies on top, then go back, then leave the app. */
import { usePanels } from "../player/panelStore";
import { overlayOpen } from "../ui/overlay";
import type { NativeApp } from "./app";

export function handleBack(app: NativeApp): void {
  const { panel, fullOpen } = usePanels.getState();
  if (overlayOpen() || panel !== null || fullOpen) {
    // Everything that opens already closes with Escape, in the right order.
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return;
  }
  // The router counts its entries; 0 is where the app was opened.
  const { idx } = (window.history.state ?? {}) as { idx?: number };
  if (idx !== undefined && idx > 0) window.history.back();
  else app.send({ type: "leave" });
}
