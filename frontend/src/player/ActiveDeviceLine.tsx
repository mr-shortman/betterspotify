/** "Playing on {name}" on every page that is not the active device (SPEC §6.1). */
import { defineMessages, useT } from "../i18n";
import { useDeviceMenu } from "./deviceMenuStore";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: { playingOn: "Playing on {name}" },
  de: { playingOn: "Wiedergabe auf {name}" },
});

export function ActiveDeviceLine() {
  const t = useT(messages);
  const name = usePlayer((state) => (state.role === "remote" ? (state.target?.name ?? null) : null));
  const setOpen = useDeviceMenu((state) => state.setOpen);
  if (name === null) return null;
  return (
    <button
      type="button"
      className="block max-w-full truncate text-left text-xs text-accent hover:underline"
      onClick={(event) => {
        event.stopPropagation();
        setOpen(true);
      }}
    >
      {t("playingOn", { name })}
    </button>
  );
}
