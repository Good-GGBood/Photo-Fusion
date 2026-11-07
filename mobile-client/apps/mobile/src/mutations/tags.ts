/** Observed native tags and durable selections, scoped to the account/connection. */
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  FusionPhotoTags,
  FusionTagChoices,
  FusionTagSelection,
} from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { getMeta, setMeta } from "@/db/queries/app-meta";
import { isRecord, parseJson } from "@/lib/guards";
import { nextAlbumOperation } from "./albums";
import { sameFileScope } from "./files";
import { enqueueOutbox } from "./outbox";
import { TagSetPayload, type FileScope, type OutboxRow } from "./types";

type Choice = FusionTagChoices["results"][number];
const CachedChoices = z.array(FusionTagChoices.shape.results.element).max(5000);
function key(scope: FileScope, photoId: string, kind: string): string {
  return `fusion_tags:${JSON.stringify([scope.apiRoot, scope.ownerId, photoId, kind])}`;
}
export function tagSyncMarker(
  db: AppDatabase,
  scope: FileScope,
): string | null {
  return getMeta(db, key(scope, "", "applied"));
}
export function noteTagSync(
  db: AppDatabase,
  scope: FileScope,
  operationId: string,
): void {
  setMeta(db, key(scope, "", "applied"), operationId);
}
function cached<T>(
  db: AppDatabase,
  name: string,
  schema: z.ZodType<T>,
): T | null {
  try {
    const raw = getMeta(db, name);
    const parsed = schema.safeParse(raw ? parseJson(raw) : null);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export function photoTagSnapshot(
  db: AppDatabase,
  scope: FileScope,
  photoId: string,
): FusionPhotoTags | null {
  const value = cached(db, key(scope, photoId, "snapshot"), FusionPhotoTags);
  return value?.photo_id === photoId ? value : null;
}
export function rememberPhotoTags(
  db: AppDatabase,
  scope: FileScope,
  value: FusionPhotoTags,
): void {
  const snapshot = FusionPhotoTags.parse(value);
  const existing = photoTagSnapshot(db, scope, snapshot.photo_id);
  if (
    existing &&
    (existing.revision.length > snapshot.revision.length ||
      (existing.revision.length === snapshot.revision.length &&
        existing.revision > snapshot.revision))
  )
    return;
  setMeta(
    db,
    key(scope, snapshot.photo_id, "snapshot"),
    JSON.stringify(snapshot),
  );
  const row = db.get<{ payload: string }>(
    sql`SELECT payload FROM remote_photo_detail WHERE photo_id=${snapshot.photo_id}`,
  );
  if (!row) return;
  try {
    const detail = parseJson(row.payload);
    if (!isRecord(detail)) return;
    const captions = isRecord(detail.captions_json) ? detail.captions_json : {};
    const fusion = isRecord(captions.photo_fusion) ? captions.photo_fusion : {};
    db.run(
      sql`UPDATE remote_photo_detail SET payload=${JSON.stringify({ ...detail, captions_json: { ...captions, photo_fusion: { ...fusion, tags: snapshot.tags.map((t) => t.name) } } })} WHERE photo_id=${snapshot.photo_id}`,
    );
  } catch {
    /* Preserve unrelated details and pending edits if a legacy cache is malformed. */
  }
}
export function cachedTagChoices(
  db: AppDatabase,
  scope: FileScope,
  photoId: string,
): Choice[] {
  return cached(db, key(scope, photoId, "choices"), CachedChoices) ?? [];
}
export function rememberTagChoices(
  db: AppDatabase,
  scope: FileScope,
  photoId: string,
  page: FusionTagChoices,
): void {
  const parsed = FusionTagChoices.parse(page),
    byId = new Map(cachedTagChoices(db, scope, photoId).map((t) => [t.id, t]));
  for (const tag of parsed.results) byId.set(tag.id, tag);
  setMeta(
    db,
    key(scope, photoId, "choices"),
    JSON.stringify([...byId.values()].slice(-5000)),
  );
}
export function pendingTagSet(
  db: AppDatabase,
  photoId: string,
): { row: OutboxRow; payload: z.infer<typeof TagSetPayload> } | null {
  const rows = db.all<OutboxRow>(
    sql`SELECT * FROM outbox WHERE kind='tag_set' ORDER BY id`,
  );
  for (const row of rows) {
    try {
      const payload = TagSetPayload.parse(parseJson(row.payload ?? "null"));
      if (payload.request.photo_id === photoId) return { row, payload };
    } catch {
      /* Invalid rows remain available for explicit review. */
    }
  }
  return null;
}
export function canEditQueuedTags(
  pending: ReturnType<typeof pendingTagSet>,
): boolean {
  return (
    !!pending &&
    pending.row.state === "pending" &&
    pending.row.attempts === 0 &&
    !pending.payload.sent
  );
}
export function queuePhotoTags(
  db: AppDatabase,
  scope: FileScope,
  imageHash: string,
  base: FusionPhotoTags,
  selection: FusionTagSelection[],
  replaceRowId?: number,
): number {
  return db.transaction((tx) => {
    const source = FusionPhotoTags.parse(base),
      tags = z.array(FusionTagSelection).max(1000).parse(selection);
    const observed = photoTagSnapshot(tx, scope, source.photo_id);
    if (!observed || observed.incarnation !== source.incarnation)
      throw new Error("fusion.tags.refreshRequired");
    const mirror = tx.get<{ id: string }>(
      sql`SELECT id FROM remote_photo WHERE id=${source.photo_id} AND image_hash=${imageHash} AND removed=0`,
    );
    if (!mirror) throw new Error("fusion.tags.photoGone");
    const pending = pendingTagSet(tx, source.photo_id);
    if (pending && !sameFileScope(scope, pending.payload.scope))
      throw new Error("fusion.files.connectionChanged");
    if (pending && pending.payload.request.incarnation !== source.incarnation)
      throw new Error("fusion.tags.photoChanged");
    const replacing =
      !!pending &&
      pending.row.id === replaceRowId &&
      ["conflict", "failed"].includes(pending.row.state);
    if (pending && !canEditQueuedTags(pending) && !replacing)
      throw new Error("fusion.tags.alreadyPending");
    if (
      pending &&
      !replacing &&
      JSON.stringify(pending.payload.request.tags) === JSON.stringify(tags)
    )
      return pending.row.id;
    const request = {
      operation_id: `tags:${nextAlbumOperation(tx)}`,
      photo_id: source.photo_id,
      incarnation: source.incarnation,
      base_revision: replacing
        ? source.revision
        : (pending?.payload.request.base_revision ?? source.revision),
      base: replacing
        ? source.tags
        : (pending?.payload.request.base ?? source.tags),
      tags,
    };
    const payload = TagSetPayload.parse({ scope, imageHash, request });
    if (pending) {
      tx.run(
        sql`UPDATE outbox SET state='pending',attempts=0,inflight_at=NULL,payload=${JSON.stringify(payload)},last_error=NULL,next_attempt_at=NULL WHERE id=${pending.row.id}`,
      );
      return pending.row.id;
    }
    return enqueueOutbox(tx, "tag_set", payload);
  });
}
