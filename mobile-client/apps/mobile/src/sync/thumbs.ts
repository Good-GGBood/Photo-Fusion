/**
 * Thumb-cache bookkeeping + LRU eviction (doc 01 / doc 02 thumb_cache table).
 *
 * This module is pure DB + arithmetic — no expo-file-system — so the eviction
 * policy is unit-tested under Node. The actual byte download/delete against
 * expo-file-system lives in ./thumb-prefetch (app-only), which drives these.
 */
import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/db/types";

/** Default LRU cap: 2 GB (configurable in the settings store). */
export const DEFAULT_THUMB_CAP_BYTES = 2 * 1024 * 1024 * 1024;

export type ThumbRow = {
  photo_id: string;
  file_path: string;
  size_bytes: number;
  last_used: number;
};

export function thumbCacheTotalBytes(db: AppDatabase): number {
  const row = db.get(sql`SELECT COALESCE(SUM(size_bytes), 0) AS total FROM thumb_cache`) as {
    total: number;
  };
  return row.total;
}

/**
 * Wipe the whole thumb cache (the settings "Clear cache" action). Returns the
 * file paths that were tracked so the caller (app-only) can delete the files
 * from expo-file-system; the DB rows are removed here in one statement.
 */
export function clearThumbCache(db: AppDatabase): string[] {
  const paths = (db.all(sql`SELECT file_path FROM thumb_cache`) as { file_path: string }[]).map(
    (r) => r.file_path
  );
  db.run(sql`DELETE FROM thumb_cache`);
  forgetThumbPaths(db);
  return paths;
}

export function getThumb(db: AppDatabase, photoId: string): ThumbRow | null {
  const row = db.get(
    sql`SELECT photo_id, file_path, size_bytes, last_used FROM thumb_cache WHERE photo_id = ${photoId}`
  ) as ThumbRow | undefined;
  return row ?? null;
}

/** Record (or update) a cached thumbnail and mark it freshly used. */
export function recordThumb(
  db: AppDatabase,
  args: { photoId: string; filePath: string; sizeBytes: number; now: number }
): void {
  db.run(
    sql`INSERT INTO thumb_cache (photo_id, file_path, size_bytes, last_used)
        VALUES (${args.photoId}, ${args.filePath}, ${args.sizeBytes}, ${args.now})
        ON CONFLICT(photo_id) DO UPDATE SET
          file_path = excluded.file_path, size_bytes = excluded.size_bytes, last_used = excluded.last_used`
  );
  pathCache.get(db)?.delete(args.photoId);
}

/** Bump last_used on cache hit (keeps the LRU ordering meaningful). */
export function touchThumb(db: AppDatabase, photoId: string, now: number): void {
  db.run(sql`UPDATE thumb_cache SET last_used = ${now} WHERE photo_id = ${photoId}`);
}

export function removeThumb(db: AppDatabase, photoId: string): void {
  db.run(sql`DELETE FROM thumb_cache WHERE photo_id = ${photoId}`);
  pathCache.get(db)?.delete(photoId);
}

/** Least-recently-used cache rows first (eviction order). */
export function lruCandidates(db: AppDatabase): ThumbRow[] {
  return db.all(
    sql`SELECT photo_id, file_path, size_bytes, last_used FROM thumb_cache ORDER BY last_used ASC, photo_id ASC`
  ) as ThumbRow[];
}

/**
 * Pure LRU policy: given the current cache rows (any order), the cap, and the
 * size about to be added, return the rows to evict (oldest first) so that
 * currentTotal - evicted + incoming <= cap. Never evicts a row whose id is in
 * `keep` (e.g. the item being fetched). Returns [] if it already fits.
 */
export function selectEvictions(
  rows: ThumbRow[],
  capBytes: number,
  incomingBytes: number,
  keep: ReadonlySet<string> = new Set()
): ThumbRow[] {
  const currentTotal = rows.reduce((acc, r) => acc + r.size_bytes, 0);
  let projected = currentTotal + incomingBytes;
  if (projected <= capBytes) return [];

  const ordered = [...rows].sort(
    (a, b) => a.last_used - b.last_used || (a.photo_id < b.photo_id ? -1 : 1)
  );
  const victims: ThumbRow[] = [];
  for (const r of ordered) {
    if (projected <= capBytes) break;
    if (keep.has(r.photo_id)) continue;
    victims.push(r);
    projected -= r.size_bytes;
  }
  return victims;
}

// Only keep file paths, never image data or authorization headers. Negative
// hits are valid until recordThumb writes a file for that account.
const pathCache = new WeakMap<AppDatabase, Map<string, string | null>>();
const pathLimit = 600;

export function forgetThumbPaths(db: AppDatabase) {
  pathCache.delete(db);
}

function pathsFor(db: AppDatabase) {
  let paths = pathCache.get(db);
  if (!paths) {
    paths = new Map();
    pathCache.set(db, paths);
  }
  return paths;
}

function remember(paths: Map<string, string | null>, id: string, path: string | null) {
  paths.set(id, path);
  if (paths.size > pathLimit) {
    const oldest = paths.keys().next();
    if (!oldest.done) paths.delete(oldest.value);
  }
}

export function thumbPath(db: AppDatabase, id: string) {
  const paths = pathsFor(db);
  const cached = paths.get(id);
  if (cached !== undefined) return cached;
  const path = getThumb(db, id)?.file_path ?? null;
  remember(paths, id, path);
  return path;
}

export function warmThumbPaths(db: AppDatabase, ids: readonly string[]) {
  const paths = pathsFor(db);
  const missing = ids.slice(-pathLimit).filter(id => !paths.has(id));
  if (!missing.length) return;
  const rows = db.all(sql`SELECT photo_id, file_path FROM thumb_cache WHERE photo_id IN (
    ${sql.join(missing.map(id => sql`${id}`), sql`,`)})`) as Pick<ThumbRow, "photo_id" | "file_path">[];
  const found = new Map(rows.map(row => [row.photo_id, row.file_path]));
  for (const id of missing) remember(paths, id, found.get(id) ?? null);
}
