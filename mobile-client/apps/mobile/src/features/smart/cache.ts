import { z } from "zod";
import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/db/types";
import { getMeta, setMeta } from "@/db/queries/app-meta";
import { parseJson } from "@/lib/guards";
import type { FileScope } from "@/mutations/types";

export function smartCacheKey(scope: FileScope | null, albumId?: number): string {
  return `fusion_smart:${JSON.stringify([scope?.apiRoot ?? null, scope?.ownerId ?? null, albumId ?? "list"])}`;
}
export function readSmartCache<P>(db: AppDatabase, key: string, schema: z.ZodType<P>, maxPages: number): { at: number; pages: P[] } | null {
  try {
    const raw = getMeta(db, key);
    const value = z.object({ at: z.number().int().nonnegative(), pages: z.array(schema).max(maxPages) }).safeParse(raw ? parseJson(raw) : null);
    return value.success ? value.data : null;
  } catch { return null; }
}
export function writeSmartCache<P extends { next_cursor: string | null }>(db: AppDatabase, key: string, pages: P[], maxPages: number): number {
  const at = Date.now();
  setMeta(db, key, JSON.stringify({ at, pages: pages.slice(0, maxPages).map(page => ({ ...page, next_cursor: null })) }));
  return at;
}
export function forgetSmartCache(db: AppDatabase, key: string): void {
  db.run(sql`DELETE FROM app_meta WHERE key=${key}`);
}
