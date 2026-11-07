import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/db/types";
import { isRecord, parseJson } from "@/lib/guards";
import {
  CaptionPayload,
  FavoritePayload,
  HidePayload,
  TrashPayload,
  type OutboxRow,
} from "./types";

export function photoFlagBase(
  db: AppDatabase,
  hashes: string[],
  field: "is_favorite" | "hidden" | "in_trashcan",
): Record<string, boolean> {
  const list = sql.join(
    hashes.map((h) => sql`${h}`),
    sql`, `,
  );
  const rows = db.all(
    sql`SELECT image_hash, ${sql.raw(field)} AS value FROM remote_photo WHERE image_hash IN (${list})`,
  ) as { image_hash: string; value: number }[];
  return Object.fromEntries(rows.map((r) => [r.image_hash, r.value === 1]));
}

export function captionBase(
  db: AppDatabase,
  hash: string,
): Record<string, string> | undefined {
  const row = db.get(
    sql`SELECT d.payload FROM remote_photo_detail d JOIN remote_photo p ON p.id=d.photo_id WHERE p.image_hash=${hash}`,
  ) as { payload: string } | undefined;
  if (!row) return;
  try {
    const data = parseJson(row.payload);
    if (
      isRecord(data) &&
      isRecord(data.captions_json) &&
      typeof data.captions_json.user_caption === "string"
    )
      return { [hash]: data.captions_json.user_caption };
  } catch {
    /* Missing/malformed history is explicitly reviewed, never guessed. */
  }
}

export function applyPhotoField(
  db: AppDatabase,
  hash: string,
  field: "is_favorite" | "hidden" | "trashed" | "comments",
  value: boolean | string,
): void {
  if (field !== "comments") {
    if (typeof value !== "boolean") return;
    const column = field === "trashed" ? "in_trashcan" : field;
    db.run(
      sql`UPDATE remote_photo SET ${sql.raw(column)}=${value ? 1 : 0} WHERE image_hash=${hash}`,
    );
    return;
  }
  if (typeof value !== "string") return;
  const row = db.get(
    sql`SELECT d.photo_id,d.payload FROM remote_photo_detail d JOIN remote_photo p ON p.id=d.photo_id WHERE p.image_hash=${hash}`,
  ) as { photo_id: string; payload: string } | undefined;
  if (!row) return;
  try {
    const data = parseJson(row.payload);
    if (isRecord(data))
      db.run(
        sql`UPDATE remote_photo_detail SET payload=${JSON.stringify({ ...data, captions_json: { ...(isRecord(data.captions_json) ? data.captions_json : {}), user_caption: value } })} WHERE photo_id=${row.photo_id}`,
      );
  } catch {
    /* A later detail fetch can repair malformed cache. */
  }
}

/** Pulls may refresh the mirror while another field is waiting for a retry. */
export function reapplyQueuedPhotoChanges(db: AppDatabase): void {
  const rows = db.all(
    sql`SELECT kind,payload FROM outbox WHERE state IN ('pending','failed','inflight') AND kind IN ('favorite','hide','trash','caption') ORDER BY id`,
  ) as Pick<OutboxRow, "kind" | "payload">[];
  for (const row of rows) {
    try {
      const raw = row.payload ? parseJson(row.payload) : null;
      if (row.kind === "caption") {
        const p = CaptionPayload.parse(raw);
        applyPhotoField(db, p.imageHash, "comments", p.caption);
      }
      if (row.kind === "favorite") {
        const p = FavoritePayload.parse(raw);
        for (const h of p.imageHashes)
          applyPhotoField(db, h, "is_favorite", p.favorite);
      }
      if (row.kind === "hide") {
        const p = HidePayload.parse(raw);
        for (const h of p.imageHashes)
          applyPhotoField(db, h, "hidden", p.hidden);
      }
      if (row.kind === "trash") {
        const p = TrashPayload.parse(raw);
        for (const h of p.imageHashes)
          applyPhotoField(db, h, "trashed", p.deleted);
      }
    } catch {
      /* Invalid durable rows remain available for review. */
    }
  }
}

export function pendingCaption(db: AppDatabase, hash: string): string | null {
  const rows = db.all(
    sql`SELECT payload FROM outbox WHERE kind='caption' AND state IN ('pending','failed','inflight') ORDER BY id DESC`,
  ) as { payload: string | null }[];
  for (const row of rows) {
    try {
      const p = CaptionPayload.parse(
        row.payload ? parseJson(row.payload) : null,
      );
      if (p.imageHash === hash) return p.caption;
    } catch {
      /* Unreadable rows remain in the review queue. */
    }
  }
  return null;
}
