import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { AppDatabase } from "./types";
import { getMeta, setMeta } from "./queries/app-meta";
import { clearMirror } from "./reset";
import { forgetThumbPaths } from "@/sync/thumbs";
import { clearJobs } from "@/sync/jobs/queue";
import { sql } from "drizzle-orm";

/** Paths are shared by the OS and expo-image, even when SQL mirrors differ. */
export function bindThumbnailScope(db: AppDatabase, key: string): string {
  const scope = bytesToHex(sha256(utf8ToBytes(key)));
  if (getMeta(db, "fusion_thumb_scope") !== scope) {
    db.transaction(tx => {
      // Old files may have been overwritten by another connection. Discard
      // their pointers once; never delete a file still referenced by another DB.
      tx.run(sql`DELETE FROM thumb_cache`);
      setMeta(tx, "fusion_thumb_scope", scope);
    });
    forgetThumbPaths(db);
  }
  return scope;
}

export function connectionKey(server: string | null, owner: number | null): string {
  if (!server || !Number.isSafeInteger(owner) || !owner || owner < 1) throw new Error("请先连接电脑图库");
  const url = new URL(server);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("电脑地址无效");
  return JSON.stringify([url.toString().replace(/\/+$/, ""), owner]);
}
/** Preserve the legacy DB and its durable queues for its original connection.
 * Every other connection gets its own DB, including separate backup state.
 */
export function databaseForConnection(legacy: AppDatabase, key: string): string {
  let primary = getMeta(legacy, "fusion_primary_connection");
  if (!primary) {
    legacy.transaction(tx => {
      // Pre-scope mirrors may contain mixed cursor snapshots. Re-seed once;
      // original outbox/upload/device rows are deliberately retained.
      clearMirror(tx); clearJobs(tx); setMeta(tx, "fusion_primary_connection", key);
    });
    primary = key;
  }
  return primary === key ? "librephotos.db" : `fusion-${bytesToHex(sha256(utf8ToBytes(key)))}.db`;
}
