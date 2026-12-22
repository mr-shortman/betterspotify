/** Opens the device menu; green while another device plays (SPEC §6.1). */
import { MonitorSpeaker } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { IconButton } from "../ui/Button";
import { useDeviceMenu } from "./deviceMenuStore";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: { devices: "Play on another device" },
  de: { devices: "Auf anderem Gerät abspielen" },
});

export function DeviceButton({ size = "sm" }: { size?: "sm" | "md" }) {
  const t = useT(messages);
  const remote = usePlayer((state) => state.role === "remote");
  const open = useDeviceMenu((state) => state.open);
  const setOpen = useDeviceMenu((state) => state.setOpen);
  return (
    <IconButton
      label={t("devices")}
      size={size}
      aria-haspopup="dialog"
      aria-expanded={open}
      className={remote ? "text-accent!" : ""}
      onClick={() => setOpen(!open)}
    >
      <MonitorSpeaker size={size === "sm" ? 18 : 20} aria-hidden="true" />
    </IconButton>
  );
}
