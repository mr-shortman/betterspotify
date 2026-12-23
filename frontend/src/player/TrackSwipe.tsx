/**
 * Swiping sideways over the player changes the track: to the left the next one, to the right the one before. What shows
 * the track follows the finger, and its neighbor comes in from the side. Both players use it, only with a finger.
 */
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { Track } from "../lib/types";
import { nextPlayable, previousPlayable } from "../offline/playable";
import { usePlayer, type PlayerStoreState } from "./store";
import { isSideways } from "./swipe";

/** The share of the way after which letting go changes the track. */
const ENOUGH = 0.3;
/** Faster than this a short swipe is enough as well, in px per ms. */
const QUICK = 0.5;
const QUICK_MIN_PX = 24;
const MOVE_MS = 200;
/** In a party the server changes the track. */
const ANSWER_MS = 1500;
/** Without a neighbor on that side the finger only pulls a little. */
const RESISTANCE = 0.3;

interface Gesture {
  pointerId: number;
  x: number;
  y: number;
  /** Null until the finger has moved far enough to tell a swipe from a tap. */
  sideways: boolean | null;
  offset: number;
  speed: number;
  lastX: number;
  lastAt: number;
}

export interface TrackSwipe {
  strip: RefObject<HTMLDivElement | null>;
  /** The neighbors are only there while something moves. */
  moving: boolean;
  handlers: {
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
    onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  };
}

/** Positions in the queue. */
function neighborsOf(state: Pick<PlayerStoreState, "queue" | "index" | "repeat">) {
  const after = nextPlayable(state);
  return { before: previousPlayable(state), after: after === state.index ? null : after };
}

/** `onSideways`: the finger does not swipe up or down any more. */
export function useTrackSwipe(onSideways: () => void): TrackSwipe {
  const strip = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const swiped = useRef(false);
  /** A swipe that is over still moves to its end. */
  const busy = useRef(false);
  const cleanup = useRef<(() => void) | null>(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => () => cleanup.current?.(), []);

  function show(offset: number, animated: boolean) {
    const element = strip.current;
    if (element === null) return;
    element.style.transition = animated ? `transform ${MOVE_MS}ms ease-out` : "none";
    element.style.transform = offset === 0 ? "" : `translateX(${offset}px)`;
  }

  function later(run: () => void, ms: number) {
    const timer = setTimeout(run, ms);
    cleanup.current = () => clearTimeout(timer);
  }

  function rest() {
    cleanup.current = null;
    busy.current = false;
    show(0, false);
    setMoving(false);
  }

  function goBack() {
    show(0, true);
    later(rest, MOVE_MS);
  }

  function change(direction: 1 | -1) {
    const { index, queue, next, previousTrack } = usePlayer.getState();
    const id = queue[index]?.id;
    const changed = (state: PlayerStoreState) => state.index !== index || state.queue[state.index]?.id !== id;
    if (direction === 1) next();
    else previousTrack();
    if (changed(usePlayer.getState())) {
      rest();
      return;
    }
    const unsubscribe = usePlayer.subscribe((state) => {
      if (!changed(state)) return;
      cleanup.current?.();
      rest();
    });
    const timer = setTimeout(() => {
      unsubscribe();
      goBack();
    }, ANSWER_MS);
    cleanup.current = () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }

  function end(event: PointerEvent<HTMLElement>, released: boolean) {
    const current = gesture.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (!current.sideways) return;
    busy.current = true;
    const { offset } = current;
    const direction = offset < 0 ? 1 : -1;
    const { before, after } = neighborsOf(usePlayer.getState());
    const span = strip.current === null ? 0 : spanOf(strip.current);
    // A finger that rested before it let go did not throw.
    const speed = event.timeStamp - current.lastAt < 100 ? current.speed * -direction : 0;
    const enough = Math.abs(offset) > span * ENOUGH ? speed > -QUICK : Math.abs(offset) > QUICK_MIN_PX && speed > QUICK;
    if (!released || !enough || (direction === 1 ? after : before) === null) {
      goBack();
      return;
    }
    show(-direction * span, true);
    later(() => change(direction), MOVE_MS);
  }

  return {
    strip,
    moving,
    handlers: {
      onPointerDown: (event) => {
        swiped.current = false;
        if (busy.current || event.pointerType !== "touch" || !event.isPrimary) return;
        const { pointerId, clientX: x, clientY: y, timeStamp: lastAt } = event;
        gesture.current = { pointerId, x, y, sideways: null, offset: 0, speed: 0, lastX: x, lastAt };
      },
      onPointerMove: (event) => {
        const current = gesture.current;
        if (current === null || current.pointerId !== event.pointerId || current.sideways === false) return;
        const x = event.clientX - current.x;
        if (current.sideways === null) {
          current.sideways = isSideways(x, event.clientY - current.y);
          if (!current.sideways) return;
          swiped.current = true;
          setMoving(true);
          onSideways();
        }
        const passed = event.timeStamp - current.lastAt;
        if (passed > 0) current.speed = (event.clientX - current.lastX) / passed;
        current.lastX = event.clientX;
        current.lastAt = event.timeStamp;
        const { before, after } = neighborsOf(usePlayer.getState());
        current.offset = (x < 0 ? after : before) === null ? x * RESISTANCE : x;
        show(current.offset, false);
      },
      onPointerUp: (event) => end(event, true),
      onPointerCancel: (event) => end(event, false),
      /** Letting go is not a tap on what lies under the finger. */
      onClickCapture: (event) => {
        if (!swiped.current) return;
        swiped.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}

/** From one track to the next; the strip says in `data-full-width` whether that is the whole window. */
function spanOf(strip: HTMLElement): number {
  const wide = window.matchMedia?.("(min-width: 48rem)").matches ?? false;
  return strip.dataset.fullWidth === "true" && !wide ? window.innerWidth : strip.offsetWidth + 24;
}

interface TrackStripProps {
  swipe: TrackSwipe;
  className: string;
  /** On phones the neighbors wait outside of the window and not right next to the track. */
  fullWidth?: boolean;
  neighbor: (track: Track) => ReactNode;
  children: ReactNode;
}

export function TrackStrip({ swipe, className, fullWidth = false, neighbor, children }: TrackStripProps) {
  return (
    <div className={className}>
      <div ref={swipe.strip} data-full-width={fullWidth} className="relative h-full w-full">
        {children}
        {swipe.moving && <Neighbors strip={swipe.strip} neighbor={neighbor} />}
      </div>
    </div>
  );
}

function Neighbors({ strip, neighbor }: Pick<TrackSwipe, "strip"> & Pick<TrackStripProps, "neighbor">) {
  const queue = usePlayer((state) => state.queue);
  const index = usePlayer((state) => state.index);
  const repeat = usePlayer((state) => state.repeat);
  const span = strip.current === null ? 0 : spanOf(strip.current);
  const { before, after } = neighborsOf({ queue, index, repeat });
  return [before, after].map((position, side) => {
    const track = position === null ? undefined : queue[position];
    if (!track) return null;
    return (
      <div
        key={side}
        aria-hidden="true"
        className="absolute inset-0"
        style={{ transform: `translateX(${side === 0 ? -span : span}px)` }}
      >
        {neighbor(track)}
      </div>
    );
  });
}
