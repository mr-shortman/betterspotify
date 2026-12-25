/** Full-screen player: large cover next to the controls, on phones above them. A swipe to the side on the cover changes
 * the track. Closes by swipe down,
 * the close button, Escape or when a link leads to another page. */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { BookmarkPlus, ChevronDown, Heart, ListMusic, Radio } from "lucide-react";
import { Link, useLocation } from "react-router";
import { defineMessages, useT } from "../i18n";
import type { Track } from "../lib/types";
import { AudioQuality } from "../tracks/AudioQuality";
import { Cover } from "../tracks/Cover";
import { coverId } from "../tracks/coverId";
import { useCanStartRadio, useKeepTrack, useStartRadio } from "../radio/actions";
import { useLikeTrack } from "../tracks/mutations";
import { TrackMenu } from "../tracks/TrackMenu";
import { Button, IconButton } from "../ui/Button";
import { overlayOpen } from "../ui/overlay";
import { StatusBarInset } from "../ui/StatusBarInset";
import { useContextLabel } from "./contextLabel";
import { SeekLine, TransportControls } from "./Controls";
import { DeviceButton } from "./DeviceButton";
import { usePanels } from "./panelStore";
import { suggestedIds } from "./queue";
import { currentTrack, usePlayer } from "./store";
import { KeepSuggestionButton, SuggestionMark } from "./suggestions";
import { swipeDirection } from "./swipe";
import { TrackStrip, useTrackSwipe } from "./TrackSwipe";
import { WaitingHint } from "./WaitingHint";

const SWIPE_THRESHOLD = 80;

const messages = defineMessages({
  en: {
    player: "Player",
    close: "Close player",
    from: "From",
    queue: "Queue",
    nextUp: "Next up",
    like: "Like",
    unlike: "Remove from liked songs",
    keep: "Keep",
    radio: "Go to radio",
  },
  de: {
    player: "Player",
    close: "Player schließen",
    from: "Aus",
    queue: "Warteschlange",
    nextUp: "Als Nächstes",
    like: "Gefällt mir",
    unlike: "Aus den Lieblingssongs entfernen",
    keep: "Behalten",
    radio: "Zum Radio",
  },
});

interface FullscreenPlayerProps {
  open: boolean;
  onClose: () => void;
}

export function FullscreenPlayer({ open, onClose }: FullscreenPlayerProps) {
  const track = usePlayer(currentTrack);
  return open && track ? <OpenPlayer track={track} onClose={onClose} /> : null;
}

function LikeButton({ track }: { track: Track }) {
  const t = useT(messages);
  const like = useLikeTrack();
  return (
    <IconButton
      label={track.liked ? t("unlike") : t("like")}
      aria-pressed={track.liked}
      className={track.liked ? "text-accent" : ""}
      disabled={like.isPending}
      onClick={() => like.mutate(track)}
    >
      <Heart size={24} fill={track.liked ? "currentColor" : "none"} aria-hidden="true" />
    </IconButton>
  );
}

/** A song of the radio that is not in the library yet. */
function KeepButton({ track }: { track: Track }) {
  const t = useT(messages);
  const keep = useKeepTrack();
  return (
    <IconButton label={t("keep")} disabled={keep.isPending} onClick={() => keep.mutate(track)}>
      <BookmarkPlus size={24} aria-hidden="true" />
    </IconButton>
  );
}

function LargeCover({ track }: { track: Track }) {
  return (
    <Cover
      id={coverId(track)}
      size={600}
      className="h-full w-full rounded-3xl shadow-float"
    />
  );
}

function OpenPlayer({ track, onClose }: { track: Track; onClose: () => void }) {
  const t = useT(messages);
  const contextLabel = useContextLabel();
  const party = usePlayer((state) => state.role === "party");
  const isSuggestion = usePlayer(({ queue, index, originalQueue, smartShuffle }) => {
    const current = queue[index];
    return current?.queued !== true && suggestedIds(queue, originalQueue, smartShuffle).has(track.id);
  });
  const radioId = usePlayer(({ role, context }) => (context.type === "radio" && role !== "party" ? context.id : null));
  const canStartRadio = useCanStartRadio(track);
  const startRadio = useStartRadio();
  const { pathname } = useLocation();
  const openedOn = useRef(pathname);
  const togglePanel = usePanels((state) => state.togglePanel);
  const [entered, setEntered] = useState(false);
  const [swiping, setSwiping] = useState(false);
  const swipeStartY = useRef<number | null>(null);
  const trackSwipe = useTrackSwipe(() => {
    swipeStartY.current = null;
    setSwiping(false);
  });

  useEffect(() => {
    if (!swiping) return;
    function onMove(event: PointerEvent) {
      if (swipeStartY.current === null) return;
      if (swipeDirection(swipeStartY.current, event.clientY, SWIPE_THRESHOLD) === "down") {
        swipeStartY.current = null;
        setSwiping(false);
        onClose();
      }
    }
    function onEnd() {
      swipeStartY.current = null;
      setSwiping(false);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
  }, [swiping, onClose]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true));
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !overlayOpen()) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  useEffect(() => {
    if (pathname !== openedOn.current) onClose();
  }, [pathname, onClose]);

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>) {
    swipeStartY.current = event.clientY;
    setSwiping(true);
  }

  return (
    <div
      className={`fixed inset-0 z-40 flex flex-col bg-canvas transition-transform duration-300 ${
        entered ? "translate-y-0" : "translate-y-full"
      }`}
      role="dialog"
      aria-label={t("player")}
    >
      <StatusBarInset />
      <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-linear-to-b from-hero to-canvas to-85% pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
        <div className="flex shrink-0 items-center gap-2 px-4 pt-3 md:px-6 md:pt-5">
          <IconButton label={t("close")} className="touch-none" onClick={onClose} onPointerDown={handlePointerDown}>
            <ChevronDown size={26} aria-hidden="true" />
          </IconButton>
          <p className="min-w-0 flex-1 truncate text-center text-sm">
            {contextLabel !== null && (
              <>
                {t("from")}{" "}
                {radioId !== null ? (
                  <Link to={`/radio/${radioId}`} onClick={onClose} className="font-semibold hover:underline">
                    {contextLabel}
                  </Link>
                ) : (
                  <span className="font-semibold">{contextLabel}</span>
                )}
              </>
            )}
          </p>
          <TrackMenu track={track} />
        </div>

        <div className="mx-auto flex w-full flex-1 flex-col justify-around gap-6 px-6 py-5 md:w-[min(100%,68rem)] md:flex-row md:items-center md:justify-center md:gap-[clamp(1.5rem,6vw,5.5rem)] md:px-10">
          <div
            className="mx-auto aspect-square w-full max-w-[min(100%,46dvh)] shrink-0 touch-none md:mx-0 md:max-w-[min(44%,66dvh)]"
            {...trackSwipe.handlers}
            onPointerDown={(event) => {
              handlePointerDown(event);
              trackSwipe.handlers.onPointerDown(event);
            }}
          >
            <TrackStrip
              swipe={trackSwipe}
              className={`h-full w-full ${trackSwipe.moving ? "md:overflow-hidden md:rounded-3xl" : ""}`}
              fullWidth
              neighbor={(other) => <LargeCover track={other} />}
            >
              <LargeCover track={track} />
            </TrackStrip>
          </div>
          <div className="min-w-0 md:flex-1">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="line-clamp-2 text-2xl leading-tight wrap-anywhere md:text-4xl">{track.title}</h2>
                <Link
                  to={`/artists/${track.artist.id}`}
                  onClick={() => {
                    // Closes by itself on a new page, but the artist page may already be the one below.
                    openedOn.current = `/artists/${track.artist.id}`;
                    onClose();
                  }}
                  className="mt-1 block truncate text-lg text-text/75 hover:underline"
                >
                  {track.artist.name}
                </Link>
                {isSuggestion && (
                  <div className="mt-1 text-sm">
                    <SuggestionMark />
                  </div>
                )}
                <AudioQuality audio={track} compact />
                <WaitingHint />
              </div>
              {track.temporary === true && <KeepButton track={track} />}
              {isSuggestion && <KeepSuggestionButton track={track} large />}
              <LikeButton track={track} />
            </div>
            <div className="mt-5">
              <SeekLine />
            </div>
            <div className={`mt-3 flex items-center ${party ? "justify-center gap-6" : "justify-between"}`}>
              <TransportControls large />
            </div>
            <div className="mt-6 flex items-center justify-between gap-3">
              <DeviceButton />
              <div className="flex shrink-0 gap-2">
                <IconButton
                  label={t("radio")}
                  variant="tonal"
                  disabled={!canStartRadio}
                  onClick={() => {
                    startRadio(track);
                    // The page of the radio may already be the one below.
                    onClose();
                  }}
                >
                  <Radio size={18} aria-hidden="true" />
                </IconButton>
                <Button variant="tonal" aria-label={t("queue")} onClick={() => togglePanel("queue")}>
                  <ListMusic size={18} aria-hidden="true" />
                  {t("nextUp")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
