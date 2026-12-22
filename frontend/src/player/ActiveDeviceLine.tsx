/** "Playing on {name}" on every page that is not the active device, "Connecting to …" while music moves. */
import { defineMessages, useT } from "../i18n";
import { useDeviceMenu } from "./deviceMenuStore";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: { playingOn: "Playing on {name}", connecting: "Connecting to {name}…" },
  de: { playingOn: "Wiedergabe auf {name}", connecting: "Verbinde mit {name} …" },
});

export function ActiveDeviceLine() {
  const t = useT(messages);
  const name = usePlayer((state) => (state.role === "remote" ? (state.target?.name ?? null) : null));
  const pending = usePlayer((state) => state.pendingTarget?.name ?? null);
  const setOpen = useDeviceMenu((state) => state.setOpen);
  if (name === null && pending === null) return null;
  return (
    <button
      type="button"
      className="block max-w-full truncate text-left text-xs text-accent hover:underline"
      onClick={(event) => {
        event.stopPropagation();
        setOpen(true);
      }}
    >
      {pending !== null ? t("connecting", { name: pending }) : t("playingOn", { name: name ?? "" })}
    </button>
  );
}
