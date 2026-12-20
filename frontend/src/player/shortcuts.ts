import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { usePlayer } from "./store";

export type ShortcutAction = "toggle" | "back10" | "forward10" | "previous" | "next" | "search";

export function shortcutAction(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey"> & {
    targetIsEditable: boolean;
  },
): ShortcutAction | null {
  if (event.targetIsEditable || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === " " || event.key === "Spacebar") return "toggle";
  if (event.key === "ArrowLeft") return event.shiftKey ? "previous" : "back10";
  if (event.key === "ArrowRight") return event.shiftKey ? "next" : "forward10";
  if (event.key === "/") return "search";
  return null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function clampSeek(target: number, durationMs: number): number {
  const lower = Math.max(0, target);
  return durationMs > 0 ? Math.min(durationMs, lower) : lower;
}

export function useKeyboardShortcuts(): void {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const action = shortcutAction({
        key: event.key,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        targetIsEditable: isEditableTarget(event.target),
      });
      if (!action) return;
      const state = usePlayer.getState();
      if (action === "toggle") {
        event.preventDefault();
        state.toggle();
      } else if (action === "back10") {
        event.preventDefault();
        state.seek(clampSeek(state.positionMs - 10000, state.durationMs));
      } else if (action === "forward10") {
        event.preventDefault();
        state.seek(clampSeek(state.positionMs + 10000, state.durationMs));
      } else if (action === "previous") {
        event.preventDefault();
        state.previous();
      } else if (action === "next") {
        event.preventDefault();
        state.next();
      } else if (action === "search") {
        event.preventDefault();
        navigateRef.current("/search");
        const focus = () => document.getElementById("search-input")?.focus();
        focus();
        window.setTimeout(focus, 0);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
