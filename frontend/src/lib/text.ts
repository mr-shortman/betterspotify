/** Text helpers for client-side filters: case- and accent-insensitive matching (task 032), typos (SPEC §6.6). */
import { fuzzyFilter } from "./fuzzy";

/** Normalizes a string for comparison: NFKD, without combining marks, lowercased. */
export function foldText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** True when every word of the filter is a part of any field, so an empty filter matches everything. */
export function matchesFilter(filter: string, ...fields: (string | null | undefined)[]): boolean {
  const folded = fields.map((field) => foldText(field ?? ""));
  return foldText(filter)
    .split(/\s+/)
    .every((word) => folded.some((field) => field.includes(word)));
}

/** The items that match the filter, in their order; typos are allowed only when nothing matches exactly. */
export function filterByText<T>(
  items: readonly T[],
  filter: string,
  fields: (item: T) => (string | null | undefined)[],
): T[] {
  const exact = items.filter((item) => matchesFilter(filter, ...fields(item)));
  return exact.length > 0 ? exact : fuzzyFilter(items, filter, fields);
}
