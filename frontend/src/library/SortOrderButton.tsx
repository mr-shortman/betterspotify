/** Turns the sort order of a list around and says which one it is; stands next to the criterion in `ListTools`. */
import { ArrowDown, ArrowUp } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import type { SortOrder } from "../lib/sortChoice";

const messages = defineMessages({
  en: {
    order: "Reverse the order",
    date_asc: "Oldest first",
    date_desc: "Newest first",
    text_asc: "A to Z",
    text_desc: "Z to A",
    duration_asc: "Shortest first",
    duration_desc: "Longest first",
  },
  de: {
    order: "Reihenfolge umkehren",
    date_asc: "Älteste zuerst",
    date_desc: "Neueste zuerst",
    text_asc: "A bis Z",
    text_desc: "Z bis A",
    duration_asc: "Kürzeste zuerst",
    duration_desc: "Längste zuerst",
  },
});

interface SortOrderButtonProps {
  kind: "date" | "text" | "duration";
  order: SortOrder;
  onFlip: () => void;
}

export function SortOrderButton({ kind, order, onFlip }: SortOrderButtonProps) {
  const t = useT(messages);
  const Icon = order === "asc" ? ArrowUp : ArrowDown;
  return (
    <button type="button" className="chip" title={t("order")} onClick={onFlip}>
      <Icon size={18} aria-hidden="true" />
      {t(`${kind}_${order}`)}
    </button>
  );
}
