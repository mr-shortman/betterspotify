/** Preview cards of links with the import button below. */
import { useQuery } from "@tanstack/react-query";
import { ArrowDownToLine } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Playlist } from "../lib/types";
import { readCut } from "../tracks/CutFields";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { PreviewCard, durationMs } from "./PreviewCard";
import { PrivateSwitch } from "./PrivateSwitch";
import type { useLinkImport } from "./useLinkImport";

const messages = defineMessages({
  en: { import: "Add to library", previewing: "Reading the link" },
  de: { import: "In Bibliothek laden", previewing: "Link wird gelesen" },
});

export function LinkCards({ links }: { links: ReturnType<typeof useLinkImport> }) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const { cards } = links;
  const playlists = useQuery({
    queryKey: ["playlists", "library"],
    queryFn: () => api.get<Playlist[]>("/api/playlists?scope=library"),
    enabled: cards.length > 0,
  });
  const checked = cards.filter((card) => "checked" in card && card.checked);
  const importable =
    checked.length > 0 &&
    checked.every((card) => card.kind !== "video" || readCut(card.cut, durationMs(card.preview)) !== null);

  return (
    <div className="space-y-3">
      {links.previewing && (
        <p className="flex items-center gap-3 text-text-muted">
          <Spinner />
          {t("previewing")}
        </p>
      )}
      {cards.map((card) => (
        <PreviewCard
          key={card.id}
          card={card}
          onChange={links.updateCard}
          onRemove={links.removeCard}
          onChoose={(target, mode) => void links.chooseMode(target, mode)}
          playlists={playlists.data}
        />
      ))}
      {links.error !== null && (
        <p className="text-sm text-danger" role="alert">
          {errorMessage(links.error, locale)}
        </p>
      )}
      {cards.some((card) => "checked" in card) && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="lg"
            disabled={links.importing || !importable}
            onClick={() => void links.importChecked()}
          >
            <ArrowDownToLine size={20} aria-hidden="true" />
            {t("import")}
          </Button>
          <PrivateSwitch />
        </div>
      )}
    </div>
  );
}
