/** Shows where the music plays and opens the devices (SPEC §6.1); in the accent color while another device plays. */
import { defineMessages, useT } from "../i18n";
import { deviceType } from "../lib/device";
import { DEVICE_ICONS } from "./deviceIcons";
import { usePanels } from "./panelStore";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: { playingOn: "Playing on {name}", connecting: "Connecting to {name}…", thisDevice: "This device", choose: "Play on another device" },
  de: { playingOn: "Wiedergabe auf {name}", connecting: "Verbinde mit {name} …", thisDevice: "Dieses Gerät", choose: "Auf anderem Gerät abspielen" },
});

export function DeviceButton({ className = "", compact = false }: { className?: string; compact?: boolean }) {
  const t = useT(messages);
  // While the music moves, the device that was asked; until it answers the old one goes on playing.
  const pending = usePlayer((state) => state.pendingTarget);
  const remote = usePlayer((state) => (state.role === "remote" ? state.target : null));
  const shown = pending ?? remote;
  const name = shown?.name ?? null;
  const open = usePanels((state) => state.panel === "devices");
  const togglePanel = usePanels((state) => state.togglePanel);
  const Icon = DEVICE_ICONS[shown?.type ?? deviceType()];
  // In narrow bars only another device is worth its name.
  const compactClass = compact ? "max-lg:sr-only" : "";
  const label = name === null ? t("choose") : t(pending ? "connecting" : "playingOn", { name });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={open}
      className={`tonal inline-flex h-11 min-w-0 items-center gap-2 rounded-full px-4 text-sm font-medium transition-colors ${
        name === null && !open ? "" : "text-accent"
      } ${className}`}
      onClick={() => togglePanel("devices")}
    >
      <Icon size={18} aria-hidden="true" className={`shrink-0 ${pending ? "animate-pulse" : ""}`} />
      <span className={`truncate ${name === null ? compactClass : ""}`}>{name ?? t("thisDevice")}</span>
    </button>
  );
}
