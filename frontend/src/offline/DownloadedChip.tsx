import { CircleArrowDown } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { offlineSupported } from "./files";
import type { useDownloadedFilter } from "./useDownloadedFilter";

const messages = defineMessages({
  en: { downloaded: "On this device" },
  de: { downloaded: "Auf diesem Gerät" },
});

export function DownloadedChip({ filter }: { filter: ReturnType<typeof useDownloadedFilter> }) {
  const t = useT(messages);
  if (!offlineSupported()) return null;
  return (
    <button type="button" className="chip" aria-pressed={filter.only} disabled={filter.offline} onClick={filter.toggle}>
      <CircleArrowDown size={18} aria-hidden="true" />
      {t("downloaded")}
    </button>
  );
}
