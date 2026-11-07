import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  ApiError,
  FusionFilePosition,
  FusionPhotoTagsConflict,
} from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { isRecord, parseJson } from "@/lib/guards";
import type { OutboxRow } from "./types";
import { applyPhotoField } from "./metadata";

const Value = z.union([z.boolean(), z.string()]);
const PhotoConflict = z.object({
  image_hash: z.string(),
  field: z.enum(["is_favorite", "comments", "hidden", "trashed"]),
  base: Value.nullable(),
  current: Value,
  requested: Value,
});
const AlbumConflict = z.object({
  album_id: z.number().int().positive(),
  field: z.literal("title"),
  base: z.string().nullable(),
  current: z.string(),
  requested: z.string(),
});
const PersonConflict = z.object({
  person_id: z.number().int().positive(),
  field: z.literal("person_name"),
  base: z.string().nullable(),
  current: z.string(),
  requested: z.string(),
});
const Conflict = z.discriminatedUnion("field", [PhotoConflict, AlbumConflict, PersonConflict]);
const ReviewRecordSchema = z.object({
  category: z.enum(["metadata", "rejected", "file", "tags"]),
  tags: FusionPhotoTagsConflict.optional(),
  status: z.number(),
  message: z.string(),
  conflicts: z.array(Conflict).max(500),
  file: z
    .object({
      base: FusionFilePosition,
      current: FusionFilePosition.nullable().optional(),
    })
    .optional(),
});
export type ReviewRecord = z.infer<typeof ReviewRecordSchema>;

export function reviewRecord(raw: string | null): ReviewRecord | null {
  try {
    const parsed = ReviewRecordSchema.safeParse(raw ? parseJson(raw) : null);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Resource/field keys prevent a later edit overtaking an unresolved edit. */
export function outboxTargets(
  row: Pick<OutboxRow, "kind" | "payload">,
): string[] {
  try {
    const p = row.payload ? parseJson(row.payload) : null;
    if (!isRecord(p)) return [];
    if (row.kind === "capture_time" && typeof p.photoId === "string") return [`time:${p.photoId}`];
    if (
      row.kind === "tag_set" &&
      isRecord(p.request) &&
      typeof p.request.photo_id === "string"
    )
      return [`tags:${p.request.photo_id}`];
    if (
      ["favorite", "hide", "trash"].includes(row.kind) &&
      Array.isArray(p.imageHashes)
    )
      return p.imageHashes
        .filter((x): x is string => typeof x === "string")
        .flatMap((x) =>
          row.kind === "trash"
            ? [`trash:${x}`, `file:${x}`]
            : [`${row.kind}:${x}`],
        );
    if (row.kind === "file_operation" && typeof p.imageHash === "string")
      return [`file:${p.imageHash}`];
    if (row.kind === "caption" && typeof p.imageHash === "string")
      return [`caption:${p.imageHash}`];
    if (row.kind === "rating" && typeof p.imageHash === "string")
      return [`favorite:${p.imageHash}`];
    if (row.kind === "album_create" && typeof p.tempId === "number")
      return [`album:${p.tempId}`];
    if (
      ["album_add", "album_remove", "album_rename"].includes(row.kind) &&
      typeof p.albumId === "number"
    )
      return [`album:${p.albumId}`];
    if (row.kind === "person_rename" && typeof p.personId === "number")
      return [`person:${p.personId}`];
  } catch {
    /* Invalid legacy rows stay visible and cannot invent a target. */
  }
  return [];
}

export function parkOutbox(
  db: AppDatabase,
  row: OutboxRow,
  error: ApiError,
): void {
  const parsed = isRecord(error.body)
    ? z.array(Conflict).max(500).safeParse(error.body.conflicts)
    : null;
  const metadata =
    error.serverCode === "fusion_metadata_conflict" && parsed?.success === true;
  const file = isRecord(error.body)
    ? z
        .object({
          base: FusionFilePosition,
          current: FusionFilePosition.nullable().optional(),
        })
        .safeParse(error.body.context)
    : null;
  const tagConflict = isRecord(error.body)
    ? FusionPhotoTagsConflict.safeParse(error.body.context)
    : null;
  const record: ReviewRecord = {
    category:
      row.kind === "tag_set"
        ? "tags"
        : row.kind === "file_operation"
          ? "file"
          : metadata
            ? "metadata"
            : "rejected",
    status: error.status,
    message: error.serverMessage ?? "",
    conflicts: metadata && parsed?.success ? parsed.data : [],
    ...(file?.success ? { file: file.data } : {}),
    ...(tagConflict?.success ? { tags: tagConflict.data } : {}),
  };
  db.run(
    sql`UPDATE outbox SET state='conflict',inflight_at=NULL,next_attempt_at=NULL,last_error=${JSON.stringify(record)} WHERE id=${row.id}`,
  );
}

export function reviewRows(
  db: AppDatabase,
  offset = 0,
  limit = 20,
): OutboxRow[] {
  return db.all(
    sql`SELECT * FROM outbox WHERE state='conflict' OR (state='failed' AND attempts>=8) ORDER BY id LIMIT ${limit} OFFSET ${offset}`,
  ) as OutboxRow[];
}

export function resolveOutbox(
  db: AppDatabase,
  id: number,
  choice: "computer" | "phone",
): void {
  db.transaction((tx) => {
    const row = tx.get(sql`SELECT * FROM outbox WHERE id=${id}`) as
      OutboxRow | undefined;
    if (!row || (row.state !== "conflict" && row.state !== "failed")) return;
    let raw: unknown = null;
    try {
      raw = row.payload ? parseJson(row.payload) : null;
    } catch {
      /* Explicit cancellation can remove a malformed legacy row. */
    }
    const review = reviewRecord(row.last_error);
    // File receipts bind the entire request including its physical base. A changed
    // base needs a freshly previewed operation, never the generic metadata retry.
    if (row.kind === "file_operation" && choice === "phone")
      throw new Error("fusion.files.reconfirm");
    if (row.kind === "tag_set" && choice === "phone")
      throw new Error("fusion.tags.reconfirm");
    if (row.kind === "capture_time" && choice === "phone")
      throw new Error("fusion.time.reconfirm");
    if (choice === "phone") {
      if (!isRecord(raw)) throw new Error("Invalid saved change");
      let base = raw.base;
      if (review?.category === "metadata") {
        if (row.kind === "album_rename") {
          const conflict = review.conflicts.find(
            (c) => c.field === "title" && c.album_id === raw.albumId,
          );
          if (!conflict || conflict.field !== "title")
            throw new Error("Invalid saved album conflict");
          base = conflict.current;
        } else if (row.kind === "person_rename") {
          const conflict = review.conflicts.find(c => c.field === "person_name" && c.person_id === raw.personId);
          if (!conflict || conflict.field !== "person_name") throw new Error("Invalid saved person conflict");
          base = conflict.current;
        } else {
          base = Object.fromEntries(
            review.conflicts
              .filter((c) => c.field !== "title" && c.field !== "person_name")
              .map((c) => [c.image_hash, c.current]),
          );
        }
      }
      // Preserve bases of unaffected members of a bulk edit.
      const merged =
        isRecord(raw.base) && isRecord(base) ? { ...raw.base, ...base } : base;
      tx.run(
        sql`UPDATE outbox SET state='pending',attempts=0,last_error=NULL,inflight_at=NULL,next_attempt_at=NULL,payload=${JSON.stringify({ ...raw, base: merged })} WHERE id=${id}`,
      );
    } else {
      tx.run(sql`DELETE FROM outbox WHERE id=${id}`);
      if (
        row.kind === "album_create" &&
        isRecord(raw) &&
        typeof raw.tempId === "number" &&
        raw.tempId < 0
      ) {
        const tempId = raw.tempId;
        const dependents = tx.all(
          sql`SELECT * FROM outbox WHERE id>${id} AND kind IN ('album_add','album_remove','album_rename')`,
        ) as OutboxRow[];
        for (const dependent of dependents) {
          if (outboxTargets(dependent).includes(`album:${tempId}`))
            tx.run(sql`DELETE FROM outbox WHERE id=${dependent.id}`);
        }
        tx.run(sql`DELETE FROM user_album_photo WHERE album_id=${tempId}`);
        tx.run(sql`DELETE FROM user_album WHERE id=${tempId}`);
      }
      for (const c of review?.conflicts ?? []) {
        if (c.field === "title")
          tx.run(
            sql`UPDATE user_album SET title=${c.current} WHERE id=${c.album_id}`,
          );
        else if (c.field === "person_name") tx.run(sql`UPDATE person SET name=${c.current} WHERE id=${c.person_id}`);
        else applyPhotoField(tx, c.image_hash, c.field, c.current);
      }
      const keys = new Set(outboxTargets(row));
      const later = tx.all(
        sql`SELECT * FROM outbox WHERE id>${id} AND state IN ('pending','failed')`,
      ) as OutboxRow[];
      for (const r of later) {
        if (r.kind === "file_operation" || r.kind === "tag_set") continue;
        if (!outboxTargets(r).some((k) => keys.has(k))) continue;
        try {
          const p = r.payload ? parseJson(r.payload) : null;
          if (isRecord(p))
            tx.run(
              sql`UPDATE outbox SET payload=${JSON.stringify({ ...p, base: undefined })} WHERE id=${r.id}`,
            );
        } catch {
          /* Keep malformed dependent rows for explicit review. */
        }
      }
    }
  });
}
