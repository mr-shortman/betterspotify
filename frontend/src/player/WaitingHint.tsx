import { defineMessages, useT } from "../i18n";
import { usePlayer } from "./store";

const messages = defineMessages({
  en: {
    waiting: "Waiting for connection…",
  },
  de: {
    waiting: "Warte auf Verbindung…",
  },
});

export function WaitingHint() {
  const t = useT(messages);
  const waitingForNetwork = usePlayer((state) => state.waitingForNetwork);
  if (!waitingForNetwork) return null;
  return <div className="truncate text-sm text-accent">{t("waiting")}</div>;
}
