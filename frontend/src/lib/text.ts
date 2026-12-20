/** Text helpers for client-side filters: case- and accent-insensitive matching (task 032). */

/** Normalizes a string for comparison: NFKD, without combining marks, lowercased. */
export function foldText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** True when the filter is empty or any field contains the folded filter as a substring. */
export function matchesFilter(filter: string, ...fields: (string | null | undefined)[]): boolean {
  const needle = foldText(filter.trim());
  if (needle === "") return true;
  return fields.some((field) => {
    if (field === null || field === undefined) return false;
    return foldText(field).includes(needle);
  });
}