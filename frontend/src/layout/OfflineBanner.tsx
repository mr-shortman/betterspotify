import { WifiOff } from "lucide-react";
import { useT } from "../i18n";
import { errorMessages } from "../i18n/errors";
import { useConnection } from "../lib/connection";

export function OfflineBanner() {
  const t = useT(errorMessages);
  const online = useConnection((state) => state.online);
  if (online) return null;
  return (
    <div
      role="status"
      className="mx-4 mb-2 flex min-h-11 shrink-0 items-center gap-3 rounded-2xl bg-surface-hover px-4 py-2 text-sm md:mx-6"
    >
      <WifiOff size={18} className="shrink-0" aria-hidden="true" />
      <span>{t("offline")}</span>
    </div>
  );
}
