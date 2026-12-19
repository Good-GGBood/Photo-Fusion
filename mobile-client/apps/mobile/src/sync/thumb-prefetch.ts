/**
 * Explicit thumbnail prefetch to on-device storage (doc 01). Grid-size
 * thumbnails are downloaded to a cache directory, recorded in thumb_cache, and
 * kept under an LRU byte cap (default 2 GB, configurable in the settings store).
 * Grid cells read the local file when present and fall back to network
 * expo-image otherwise. App-only (expo-file-system); the LRU policy itself is
 * unit-tested in ./thumbs.
 */
import * as FileSystem from "expo-file-system/legacy";
import { sql } from "drizzle-orm";
import { mediaHeaders, squareThumbnailUrl } from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { getMeta } from "@/db/queries/app-meta";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { networkRequests, NetworkTransportError } from "./network-requests";
import {
  DEFAULT_THUMB_CAP_BYTES,
  getThumb,
  lruCandidates,
  recordThumb,
  removeThumb,
  selectEvictions,
  thumbCacheTotalBytes,
  touchThumb,
} from "./thumbs";

const THUMB_DIR = `${FileSystem.cacheDirectory ?? ""}thumbs/`;
const THUMB_WAIT_MS = 12_000;
class ThumbUnauthorized extends Error {}
export type ThumbCursor = { timestamp: number; id: string };

async function ensureDir(directory: string): Promise<void> {
  const info = await FileSystem.getInfoAsync(directory);
  if (!info.exists)
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
}

function directoryFor(db: AppDatabase): string {
  const scope = getMeta(db, "fusion_thumb_scope");
  if (!scope || !/^[a-f0-9]{64}$/.test(scope)) throw new Error("Thumbnail connection is not bound");
  return `${THUMB_DIR}${scope}/`;
}

/** Local file uri for a prefetched thumb, or null if not cached. Touches LRU. */
export function cachedThumbUri(
  db: AppDatabase,
  photoId: string,
  now = Date.now(),
): string | null {
  const row = getThumb(db, photoId);
  if (!row) return null;
  touchThumb(db, photoId, now);
  return row.file_path;
}

/**
 * Prefetch one grid thumbnail. No-op if already cached. Enforces the LRU cap
 * (evicting oldest entries + their files) before recording the new entry.
 */
export async function prefetchThumb(
  db: AppDatabase,
  args: {
    photoId: string;
    imageHash: string;
    serverAddress: string;
    accessToken: string | null;
    capBytes?: number;
    signal?: AbortSignal;
  },
): Promise<string | null> {
  const now = Date.now();
  const existing = cachedThumbUri(db, args.photoId, now);
  if (existing) return existing;

  const directory = directoryFor(db);
  await ensureDir(directory);
  const dest = `${directory}${bytesToHex(sha256(utf8ToBytes(args.photoId)))}.jpg`;
  const url = squareThumbnailUrl(args.serverAddress, args.imageHash);
  const result = await networkRequests.run(
    async ({ signal }) => {
      const task = FileSystem.createDownloadResumable(url, dest, {
        headers: mediaHeaders(args.accessToken),
      });
      const cancel = () => {
        void task.cancelAsync().catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await task.downloadAsync();
      } catch (error) {
        // Native download errors bypass fetch. Only connectivity errors should
        // park the network queue. A disk error must keep its finite retry cap.
        if (!signal.aborted && error instanceof Error &&
          /network|socket|failed to connect|connectexception|unknownhost|timed? ?out|connection (?:reset|refused|abort)|unexpected end of stream|unable to resolve host/i.test(error.message))
          throw new NetworkTransportError();
        throw error;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    { signal: args.signal, timeoutMs: THUMB_WAIT_MS },
  );
  if (!result || result.status !== 200) {
    await FileSystem.deleteAsync(dest, { idempotent: true });
    if (!result) throw new NetworkTransportError();
    if (result.status === 401) throw new ThumbUnauthorized("Thumbnail authorization expired");
    if (result.status === 408 || result.status === 429 || result.status >= 500)
      throw new Error(`Thumbnail service HTTP ${result.status}`);
    return null;
  }
  const info = await FileSystem.getInfoAsync(dest);
  const size = info.exists && !info.isDirectory ? info.size : 0;

  await enforceCap(
    db,
    size,
    args.capBytes ?? DEFAULT_THUMB_CAP_BYTES,
    args.photoId,
  );
  recordThumb(db, {
    photoId: args.photoId,
    filePath: dest,
    sizeBytes: size,
    now,
  });
  return dest;
}

/**
 * Sync step 6 (doc 03 §1): best-effort prefetch of grid thumbnails for the most
 * recent visible remote photos that aren't cached yet, so a freshly-synced
 * timeline scrolls without network. A missing image must not hide the next
 * page. A failed connection must reach the durable worker on the first error.
 */
export async function prefetchNewThumbs(
  db: AppDatabase,
  args: {
    serverAddress: string;
    accessToken: string | null;
    capBytes?: number;
    limit?: number;
    signal?: AbortSignal;
    after?: ThumbCursor;
    refreshAccess?: () => Promise<string | null>;
  },
): Promise<{ fetched: number; next?: ThumbCursor }> {
  if (!args.serverAddress) return { fetched: 0 };
  const limit = args.limit ?? 60;
  const after = args.after;
  const rows = db.all(
    sql`SELECT rp.id AS id, rp.image_hash AS image_hash, rp.timestamp AS timestamp
        FROM remote_photo rp
        LEFT JOIN thumb_cache tc ON tc.photo_id = rp.id
        WHERE tc.photo_id IS NULL
          AND rp.hidden = 0 AND rp.in_trashcan = 0 AND rp.removed = 0
          AND rp.timestamp IS NOT NULL
          ${after ? sql`AND (rp.timestamp, rp.id) < (${after.timestamp}, ${after.id})` : sql``}
        ORDER BY rp.timestamp DESC, rp.id DESC
        LIMIT ${limit + 1}`,
  ) as (ThumbCursor & { image_hash: string })[];

  let fetched = 0;
  let token = args.accessToken;
  let refreshed = false;
  for (const row of rows.slice(0, limit)) {
    if (args.signal?.aborted) throw new Error("Thumbnail batch cancelled");
    const fetchOne = () => prefetchThumb(db, {
      photoId: row.id,
      imageHash: row.image_hash,
      serverAddress: args.serverAddress,
      accessToken: token,
      capBytes: args.capBytes,
      signal: args.signal,
    });
    try {
      if (await fetchOne()) fetched += 1;
    } catch (error) {
      if (!(error instanceof ThumbUnauthorized) || refreshed || !args.refreshAccess) throw error;
      refreshed = true;
      token = await args.refreshAccess();
      if (!token || args.signal?.aborted) throw error;
      if (await fetchOne()) fetched += 1;
    }
  }
  const last = rows[limit - 1];
  return rows.length > limit && last
    ? { fetched, next: { id: last.id, timestamp: last.timestamp } }
    : { fetched };
}

/** Evict least-recently-used thumbs (rows + files) to fit `incomingBytes`. */
export async function enforceCap(
  db: AppDatabase,
  incomingBytes: number,
  capBytes: number,
  keepPhotoId?: string,
): Promise<void> {
  const total = thumbCacheTotalBytes(db);
  if (total + incomingBytes <= capBytes) return;
  const victims = selectEvictions(
    lruCandidates(db),
    capBytes,
    incomingBytes,
    keepPhotoId ? new Set([keepPhotoId]) : new Set(),
  );
  for (const v of victims) {
    await FileSystem.deleteAsync(v.file_path, { idempotent: true });
    removeThumb(db, v.photo_id);
  }
}
