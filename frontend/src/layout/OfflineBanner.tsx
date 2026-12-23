import { CloudOff, WifiOff } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { errorMessages } from "../i18n/errors";
import { useConnection } from "../lib/connection";
import { switchOfflineMode } from "../offline/mode";

const messages = defineMessages({
  en: { offlineMode: "Offline mode is on.", switchOff: "Switch off" },
  de: { offlineMode: "Der Offlinemodus ist an.", switchOff: "Ausschalten" },
});

export function OfflineBanner() {
  const t = useT(messages);
  const tError = useT(errorMessages);
  const online = useConnection((state) => state.online);
  const offlineMode = useConnection((state) => state.offlineMode);
  if (online) return null;
  const Icon = offlineMode ? CloudOff : WifiOff;
  return (
    <div
      role="status"
      className="mx-4 mb-2 flex min-h-11 shrink-0 items-center gap-3 rounded-2xl bg-surface-hover pl-4 text-sm md:mx-6"
    >
      <Icon size={18} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 py-2">{offlineMode ? t("offlineMode") : tError("offline")}</span>
      {offlineMode && (
        <button
          type="button"
          className="min-h-11 shrink-0 rounded-2xl px-4 font-semibold text-accent hover:underline"
          onClick={() => void switchOfflineMode(false)}
        >
          {t("switchOff")}
        </button>
      )}
    </div>
  );
}
