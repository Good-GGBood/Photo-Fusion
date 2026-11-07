import { sql } from "drizzle-orm";
import type { FusionCaptureTime, FusionCaptureTimeChange } from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { captureTimeSnapshot } from "@/db/captureTime";
import { parseJson } from "@/lib/guards";
import { nextAlbumOperation } from "./albums";
import { enqueueOutbox } from "./outbox";
import { CaptureTimePayload, type FileScope, type OutboxRow } from "./types";
import { sameFileScope } from "./files";

export function pendingCaptureTime(db: AppDatabase, photoId: string) {
  for (const row of db.all<OutboxRow>(sql`SELECT * FROM outbox WHERE kind='capture_time' ORDER BY id`)) {
    try {
      const payload = CaptureTimePayload.parse(parseJson(row.payload ?? "null"));
      if (payload.photoId === photoId) return { row, payload };
    } catch { /* Invalid saved changes remain reviewable. */ }
  }
  return null;
}
type Intent = { action: "reset" } | { action: "set"; wall_clock: string; utc_offset?: string };
export function queueCaptureTime(db: AppDatabase, scope: FileScope, photoId: string, imageHash: string, base: FusionCaptureTime, intent: Intent, reviewId?: number): number {
  return db.transaction(tx => {
    if (captureTimeSnapshot(tx, photoId)?.revision !== base.revision)
      throw new Error("fusion.time.refreshRequired");
    if (!tx.get(sql`SELECT id FROM remote_photo WHERE id=${photoId} AND image_hash=${imageHash} AND removed=0`))
      throw new Error("fusion.tags.photoGone");
    const pending = pendingCaptureTime(tx, photoId);
    const replacing = !!pending && pending.row.id === reviewId && ["conflict", "failed"].includes(pending.row.state);
    if (pending && (!sameFileScope(scope, pending.payload.scope) || !replacing))
      throw new Error("fusion.time.pending");
    const request: FusionCaptureTimeChange = { ...intent, operation_id: `time:${nextAlbumOperation(tx)}`, base_revision: base.revision };
    const payload = CaptureTimePayload.parse({ scope, photoId, imageHash, request });
    if (pending) {
      tx.run(sql`UPDATE outbox SET state='pending',attempts=0,inflight_at=NULL,last_error=NULL,next_attempt_at=NULL,payload=${JSON.stringify(payload)} WHERE id=${pending.row.id}`);
      return pending.row.id;
    }
    return enqueueOutbox(tx, "capture_time", payload);
  });
}
