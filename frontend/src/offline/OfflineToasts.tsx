/** Toast when the device runs full during downloads (SPEC §5.1). */
import { useEffect, useRef } from "react";
import { defineMessages, translator, useLocale } from "../i18n";
import { useToast } from "../ui/Toast";
import { useOffline } from "./store";

const messages = defineMessages({
  en: { full: "The device is full. Free some space or remove downloads." },
  de: { full: "Das Gerät ist voll. Schaffe Platz oder entferne Downloads." },
});

export function OfflineToasts() {
  const status = useOffline((state) => state.status);
  const previous = useRef(status);

  useEffect(() => {
    if (status === "full" && previous.current !== "full") {
      const t = translator(messages, useLocale.getState().locale);
      useToast.getState().show(t("full"));
    }
    previous.current = status;
  }, [status]);

  return null;
}
