/** Player of wide windows: floats above the content (SPEC §6.1). The cover opens the full-screen player. */
import { useEffect, useRef } from "react";
import { ListMusic, Volume2, VolumeX } from "lucide-react";
import { Link } from "react-router";
import { defineMessages, useT } from "../i18n";
import { Cover } from "../tracks/Cover";
import { IconButton } from "../ui/Button";
import { SeekLine, TransportControls } from "./Controls";
import { DeviceButton } from "./DeviceButton";
import { usePanels } from "./panelStore";
import { playerSync } from "./session";
import { useTargetVolume, VolumeSlider } from "./sliders";
import { currentTrack, usePlayer } from "./store";
import { WaitingHint } from "./WaitingHint";

const messages = defineMessages({
  en: { open: "Open player", volume: "Volume", mute: "Mute", unmute: "Unmute", queue: "Queue" },
  de: {
    open: "Player öffnen",
    volume: "Lautstärke",
    mute: "Stummschalten",
    unmute: "Ton an",
    queue: "Warteschlange",
  },
});

export function PlayerBar() {
  const t = useT(messages);
  const track = usePlayer(currentTrack);
  const queueOpen = usePanels((state) => state.panel === "queue");
  const togglePanel = usePanels((state) => state.togglePanel);
  const setFullOpen = usePanels((state) => state.setFullOpen);

  return (
    <div className="flex h-19.5 items-center gap-1 px-2.75">
      <div className="flex w-40 shrink-0 items-center gap-3 lg:w-48 xl:w-56">
        {track && (
          <>
            <button
              type="button"
              aria-label={t("open")}
              title={t("open")}
              className="shrink-0 rounded-2xl"
              onClick={() => setFullOpen(true)}
            >
              <Cover
                youtubeId={track.youtube_id}
                hasCover={track.has_cover}
                size={120}
                className="size-14 rounded-2xl"
              />
            </button>
            <div className="min-w-0">
              <div className="truncate font-semibold">{track.title}</div>
              <Link
                to={`/artists/${track.artist.id}`}
                className="block truncate text-sm text-text-muted hover:underline"
              >
                {track.artist.name}
              </Link>
              <WaitingHint />
            </div>
          </>
        )}
      </div>

      <TransportControls />
      <div className="min-w-0 flex-1 px-2">
        <SeekLine />
      </div>

      <VolumeControl disabled={!track} />
      <DeviceButton compact className="max-w-32 lg:max-w-44" />
      <IconButton
        label={t("queue")}
        aria-pressed={queueOpen}
        className={queueOpen ? "text-accent" : ""}
        onClick={() => togglePanel("queue")}
      >
        <ListMusic size={20} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function VolumeControl({ disabled }: { disabled: boolean }) {
  const t = useT(messages);
  const targetVolume = useTargetVolume();
  const volume = targetVolume ?? 1;
  const lastNonZeroVolume = useRef(volume > 0 ? volume : 1);

  useEffect(() => {
    if (volume > 0) lastNonZeroVolume.current = volume;
  }, [volume]);

  function toggleMute() {
    if (volume > 0) {
      lastNonZeroVolume.current = volume;
      playerSync.setVolume(0);
    } else {
      playerSync.setVolume(lastNonZeroVolume.current || 1);
    }
  }

  const Icon = volume > 0 ? Volume2 : VolumeX;
  return (
    <div className="hidden items-center pr-2 min-[90rem]:flex">
      <IconButton
        label={volume > 0 ? t("mute") : t("unmute")}
        onClick={toggleMute}
        disabled={disabled || targetVolume === null}
      >
        <Icon size={20} aria-hidden="true" />
      </IconButton>
      <VolumeSlider label={t("volume")} disabled={disabled} className="w-24" />
    </div>
  );
}
