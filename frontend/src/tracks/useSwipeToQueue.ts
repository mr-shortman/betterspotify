/** Swiping a row to the right with a finger adds its track to the queue. The row follows the finger without rendering. */
import { useRef, type MouseEvent, type PointerEvent } from "react";
import { rowSwipe } from "../player/swipe";

/** From here on letting go queues the track. */
export const SWIPE_DISTANCE = 72;
const MAX_OFFSET = 112;
const BACK_MS = 200;

interface Swipe {
  pointerId: number;
  x: number;
  y: number;
  /** Null until the finger has moved far enough to tell a swipe from a tap. */
  isSwipe: boolean | null;
  offset: number;
}

export function useSwipeToQueue(enabled: boolean, onSwipe: () => void) {
  const swipe = useRef<Swipe | null>(null);
  const swiped = useRef(false);

  function move(row: HTMLElement, offset: number) {
    row.style.transition = "none";
    row.style.transform = `translateX(${offset}px)`;
    row.dataset.swipe = offset >= SWIPE_DISTANCE ? "ready" : "moving";
  }

  function back(row: HTMLElement) {
    row.style.transition = `transform ${BACK_MS}ms ease-out`;
    row.style.transform = "";
    setTimeout(() => {
      if (swipe.current?.isSwipe) return;
      row.style.transition = "";
      delete row.dataset.swipe;
    }, BACK_MS);
  }

  function end(event: PointerEvent<HTMLElement>, queue: boolean) {
    const current = swipe.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    swipe.current = null;
    if (!current.isSwipe) return;
    back(event.currentTarget);
    if (queue && current.offset >= SWIPE_DISTANCE) onSwipe();
  }

  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      swiped.current = false;
      // A second finger ends the swipe of the first one.
      if (swipe.current?.isSwipe) back(event.currentTarget);
      swipe.current = null;
      if (!enabled || event.pointerType !== "touch" || !event.isPrimary) return;
      // Menus and dialogs of the row are its children for React; the drag handle has its own gesture.
      const target = event.target as Element;
      if (!event.currentTarget.contains(target) || target.closest("[data-drag-handle]") !== null) return;
      swipe.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, isSwipe: null, offset: 0 };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const current = swipe.current;
      if (current === null || current.pointerId !== event.pointerId || current.isSwipe === false) return;
      const x = event.clientX - current.x;
      current.isSwipe ??= rowSwipe(x, event.clientY - current.y);
      if (!current.isSwipe) return;
      swiped.current = true;
      current.offset = Math.min(Math.max(x, 0), MAX_OFFSET);
      move(event.currentTarget, current.offset);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => end(event, true),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => end(event, false),
    /** Letting go is not a tap on what lies under the finger. */
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      if (!swiped.current) return;
      swiped.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
