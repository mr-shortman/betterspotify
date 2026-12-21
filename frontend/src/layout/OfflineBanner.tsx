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
      className="flex h-8 shrink-0 items-center justify-center gap-2 bg-surface-hover px-4 text-xs text-text-muted"
    >
      <WifiOff size={14} aria-hidden="true" />
      <span>{t("offline")}</span>
    </div>
  );
}
