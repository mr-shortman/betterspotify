/** Queueing by hand, from a menu or with a swipe: the queue is out of sight there, so a message says that it worked. */
import { defineMessages, translator, useLocale } from "../i18n";
import type { Track } from "../lib/types";
import { useToast } from "../ui/Toast";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: {
    addToQueue: "Added “{title}” to the queue",
    playNext: "“{title}” plays next",
  },
  de: {
    addToQueue: "„{title}“ zur Warteschlange hinzugefügt",
    playNext: "„{title}“ kommt als Nächstes",
  },
});

export function queueTrack(track: Track, action: "addToQueue" | "playNext"): void {
  const player = usePlayer.getState();
  player[action]([track]);
  // A party answers itself, when the server has the song (`party/sync.ts`).
  if (player.role === "party") return;
  useToast.getState().show(translator(messages, useLocale.getState().locale)(action, { title: track.title }));
}
