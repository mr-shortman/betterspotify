/** Filter text and sort order above a library list (SPEC §6.2); every tab has the same row. */
import type { ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { defineMessages, useT } from "../i18n";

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
        <select
          aria-label={t("sortBy")}
          className="chip"
          value={sort}
          onChange={(event) => onSort(event.target.value as T)}
        >
          {sorts.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
      {children}
    </div>
  );
}
