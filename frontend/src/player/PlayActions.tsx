/** "Play" of a playlist, album, artist or the liked songs, and the same shuffle switch as in the player. */
import { ListEnd, Play, Shuffle } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { useConnection } from "../lib/connection";
import type { PlayerContext, Track } from "../lib/types";
import { useOffline } from "../offline/store";
import { Button, IconButton } from "../ui/Button";
import { ButtonBadge, SmartMark, useShuffle } from "./ShuffleButton";
import { playAll, usePlayer } from "./store";

const messages = defineMessages({
  en: { play: "Play", addToParty: "Add to party" },
  de: { play: "Abspielen", addToParty: "Zur Party hinzufügen" },
});

export function PlayActions({ tracks, context }: { tracks: Track[]; context: PlayerContext }) {
  const t = useT(messages);
  const shuffle = useShuffle(context.type);
  const online = useConnection((state) => state.online);
  const available = useOffline((state) => state.available);
  const playable = tracks.filter((track) => track.status === "ready" && (online || available.has(track.youtube_id)));
  const party = usePlayer((state) => state.role === "party");
  const addToQueue = usePlayer((state) => state.addToQueue);

  if (party) {
    return (
      <Button variant="primary" size="lg" disabled={playable.length === 0} onClick={() => addToQueue(playable)}>
        <ListEnd size={20} aria-hidden="true" />
        {t("addToParty")}
      </Button>
    );
  }

  return (
    <>
      <Button
        variant="primary"
        size="lg"
        disabled={playable.length === 0}
        onClick={() => playAll(tracks, context)}
      >
        <Play size={20} fill="currentColor" aria-hidden="true" />
        {t("play")}
      </Button>
      <span className="relative">
        <IconButton
          label={shuffle.label}
          variant={shuffle.mode === "off" ? "tonal" : "primary"}
          aria-pressed={shuffle.mode !== "off"}
          onClick={shuffle.press}
        >
          <Shuffle size={20} aria-hidden="true" />
        </IconButton>
        {shuffle.mode === "smart" && (
          <ButtonBadge>
            <SmartMark />
          </ButtonBadge>
        )}
      </span>
    </>
  );
}
