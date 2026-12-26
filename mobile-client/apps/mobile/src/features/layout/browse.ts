export type SortField = "taken" | "added";
export type MediaFilter = "all" | "image" | "video" | "favorite";
export type Browse = { field: SortField; ascending: boolean; filter: MediaFilter };
export const initialBrowse: Browse = { field: "taken", ascending: false, filter: "all" };

export function browseKey({ field, ascending, filter }: Browse) {
  return [field, ascending ? "asc" : "desc", filter].join(".");
}

// Navigation and persisted preferences are untrusted. Only these named
// choices reach a query, never column names or SQL from the URL.
export function parseBrowse(value?: string | null): Browse {
  if (!value) return initialBrowse;
  const [field, order, filter, extra] = value.split(".");
  if (extra !== undefined || (field !== "taken" && field !== "added") ||
      (order !== "asc" && order !== "desc") ||
      (filter !== "all" && filter !== "image" && filter !== "video" && filter !== "favorite")) {
    return initialBrowse;
  }
  return { field, ascending: order === "asc", filter };
}

/** Complete, already-loaded album and flag lists. Preserve original order on ties. */
export function browseRows<T extends {
  timestamp: number | null; added_on: number; is_favorite: number; type: string;
}>(rows: T[], browse: Browse, original = false): T[] {
  const { filter, ascending, field } = browse;
  const results = rows.filter(row => {
    if (filter === "favorite") return row.is_favorite === 1;
    if (filter === "video") return row.type === "video";
    if (filter === "image") return row.type !== "video";
    return true;
  });
  if (original) return results;
  const key = field === "added" ? "added_on" : "timestamp";
  return results.sort((a, b) => {
    const x = a[key], y = b[key];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return ascending ? x - y : y - x;
  });
}
