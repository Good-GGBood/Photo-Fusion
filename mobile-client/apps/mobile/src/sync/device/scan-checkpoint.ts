import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDatabase } from "@/db/types";

const KEY = "media_scan_checkpoint";
const GENERATION_KEY = "media_scan_generation";
const schema = z.object({
  version: z.literal(1),
  signature: z.string(),
  albumIndex: z.number().int().nonnegative(),
  albumId: z.string().optional(),
  phase: z.enum(["additions", "full"]),
  after: z.string().optional(),
  exhausted: z.boolean(),
  createdAfter: z.number().optional(),
  maxCreated: z.number(),
  generation: z.string().regex(/^\d+$/),
});
export type ScanCheckpoint = z.infer<typeof schema>;

function value(db: AppDatabase, key: string): string | null {
  return (db.get(sql`SELECT value FROM app_meta WHERE key = ${key}`) as
    { value: string | null } | undefined)?.value ?? null;
}
function put(db: AppDatabase, key: string, text: string, now: number): void {
  db.run(sql`INSERT INTO app_meta (key, value, updated_at) VALUES (${key}, ${text}, ${now})
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
}

/** A changed permission/album snapshot restarts safely, without deleting assets. */
export function readScanCheckpoint(db: AppDatabase, signature: string): ScanCheckpoint | null {
  const text = value(db, KEY);
  if (text == null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success && parsed.data.signature === signature ? parsed.data : null;
  } catch { return null; }
}

export function createScanCheckpoint(db: AppDatabase, signature: string, now: number): ScanCheckpoint {
  const previous = Number(value(db, GENERATION_KEY));
  const generation = String(Math.max(Date.now(), Number.isSafeInteger(previous) ? previous : 0) + 1);
  put(db, GENERATION_KEY, generation, now);
  return { version: 1, signature, albumIndex: 0, phase: "additions", exhausted: false,
    maxCreated: 0, generation };
}

export function saveScanCheckpoint(db: AppDatabase, state: ScanCheckpoint, now: number): void {
  put(db, KEY, JSON.stringify(state), now);
}

export function clearScanCheckpoint(db: AppDatabase): void {
  db.run(sql`DELETE FROM app_meta WHERE key = ${KEY}`);
}
