/** Filter text and sort order above a library list; every tab has the same row. */
import type { ReactNode } from "react";
import { ChevronDown, ListFilter } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import { Menu } from "../ui/Menu";

const messages = defineMessages({
  en: { filter: "Filter", sortBy: "Sort by" },
  de: { filter: "Filtern", sortBy: "Sortieren nach" },
});

interface ListToolsProps<T extends string> {
  filter?: string;
  onFilter?: (value: string) => void;
  sort?: T;
  sorts?: ReadonlyArray<{ value: T; label: string }>;
  onSort?: (value: T) => void;
  children?: ReactNode;
}

export function ListTools<T extends string>({ filter, onFilter, sort, sorts, onSort, children }: ListToolsProps<T>) {
  const t = useT(messages);
  const current = sorts?.find((option) => option.value === sort)?.label ?? "";
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {onFilter && (
        <label className="flex h-11 min-w-36 flex-1 items-center gap-2 rounded-full bg-surface-raised px-4 focus-within:outline-2 focus-within:outline-accent sm:max-w-64">
          <ListFilter size={16} aria-hidden="true" className="shrink-0" />
          <input
            type="search"
            aria-label={t("filter")}
            placeholder={t("filter")}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-muted"
            value={filter}
            onChange={(event) => onFilter(event.target.value)}
          />
        </label>
      )}
      {sorts && onSort && (
        <Menu
          align="start"
          header={<span className="font-semibold">{t("sortBy")}</span>}
          trigger={(props) => (
            <button type="button" className="chip" aria-label={`${t("sortBy")}: ${current}`} {...props}>
              {current}
              <ChevronDown size={18} aria-hidden="true" />
            </button>
          )}
          items={sorts.map(({ value, label }) => ({
            label,
            checked: value === sort,
            onSelect: () => onSort(value),
          }))}
        />
      )}
      {children}
    </div>
  );
}
