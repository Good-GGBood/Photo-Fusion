import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/db/types";
import {
  getMeta,
  getMetaNumber,
  setMeta,
  setMetaNumber,
} from "@/db/queries/app-meta";
import { parseJson } from "@/lib/guards";
import {
  AlbumAddPayload,
  AlbumCreatePayload,
  AlbumRemovePayload,
  AlbumRenamePayload,
  type OutboxRow,
} from "./types";

/** Public operation identities, never credentials; a persisted namespace plus sequence. */
export function nextAlbumOperation(db: AppDatabase, now = Date.now()): string {
  let namespace = getMeta(db, "fusion_mutation_namespace");
  if (!namespace) {
    namespace = [
      now.toString(36),
      ...Array.from({ length: 4 }, () =>
        Math.random().toString(36).slice(2).padEnd(11, "0"),
      ),
    ].join("-");
    setMeta(db, "fusion_mutation_namespace", namespace, now);
  }
  const counter = Number(getMeta(db, "fusion_mutation_sequence") ?? "0") + 1;
  if (!Number.isSafeInteger(counter) || counter < 1)
    throw new Error("Invalid saved operation sequence");
  setMeta(db, "fusion_mutation_sequence", String(counter), now);
  return `${namespace}:${counter.toString(36)}`;
}

export function albumTitleBase(db: AppDatabase, id: number): string | null {
  const row = db.get(sql`SELECT title FROM user_album WHERE id=${id}`) as
    { title: string } | undefined;
  return row?.title ?? null;
}

/** Recheck at the write boundary, including after a late lock delta. */
export function assertAlbumEditable(db: AppDatabase, id: number): void {
  const row = db.get(sql`SELECT locked FROM user_album WHERE id=${id}`) as
    { locked: number } | undefined;
  if (!row || row.locked !== 0) throw new Error("album_locked");
}

/** Keep old routes usable when an offline temporary album gets its server id. */
export function canonicalAlbumId(db: AppDatabase, id: number): number {
  if (id >= 0 || !Number.isSafeInteger(id)) return id;
  const alias = getMetaNumber(db, `fusion_album_alias:${id}`);
  return alias !== null && Number.isSafeInteger(alias) && alias > 0
    ? alias
    : id;
}

export function rememberAlbumIdentity(
  db: AppDatabase,
  tempId: number,
  realId: number,
): void {
  setMetaNumber(db, `fusion_album_alias:${tempId}`, realId);
  setMetaNumber(
    db,
    "fusion_album_temp_floor",
    Math.min(0, getMetaNumber(db, "fusion_album_temp_floor") ?? 0, tempId),
  );
}

/** An incoming page must not erase an unsubmitted album name or membership. */
export function reapplyQueuedAlbumChanges(db: AppDatabase): void {
  const rows = db.all(
    sql`SELECT kind,payload,created_at FROM outbox WHERE state IN ('pending','failed','inflight') AND kind IN ('album_create','album_rename','album_add','album_remove') ORDER BY id`,
  ) as Pick<OutboxRow, "kind" | "payload" | "created_at">[];
  const touched = new Set<number>();
  const add = (albumId: number, ids: string[]) =>
    ids.forEach((id, i) => {
      db.run(
        sql`INSERT OR IGNORE INTO user_album_photo(album_id,photo_id,ordering) SELECT ${albumId},${id},${i} WHERE EXISTS(SELECT 1 FROM user_album WHERE id=${albumId}) AND EXISTS(SELECT 1 FROM remote_photo WHERE id=${id})`,
      );
    });
  for (const row of rows) {
    try {
      const raw = row.payload ? parseJson(row.payload) : null;
      if (row.kind === "album_create") {
        const p = AlbumCreatePayload.parse(raw);
        db.run(
          sql`INSERT OR IGNORE INTO user_album(id,title,owner_id,locked,shared,favorited,cover_hash,photo_count,created_on,last_modified) VALUES(${p.tempId},${p.title},${p.ownerId ?? null},0,0,0,NULL,0,${row.created_at},${row.created_at})`,
        );
        db.run(
          sql`UPDATE user_album SET locked=0 WHERE id=${p.tempId} AND id<0`,
        );
        add(p.tempId, p.photoIds);
        touched.add(p.tempId);
      } else if (row.kind === "album_rename") {
        const p = AlbumRenamePayload.parse(raw);
        assertAlbumEditable(db, p.albumId);
        db.run(
          sql`UPDATE user_album SET title=${p.title} WHERE id=${p.albumId}`,
        );
      } else if (row.kind === "album_add") {
        const p = AlbumAddPayload.parse(raw);
        assertAlbumEditable(db, p.albumId);
        add(p.albumId, p.photoIds);
        touched.add(p.albumId);
      } else if (row.kind === "album_remove") {
        const p = AlbumRemovePayload.parse(raw);
        assertAlbumEditable(db, p.albumId);
        for (const id of p.photoIds)
          db.run(
            sql`DELETE FROM user_album_photo WHERE album_id=${p.albumId} AND photo_id=${id}`,
          );
        touched.add(p.albumId);
      }
    } catch {
      // Malformed durable intent stays in the outbox for explicit review.
    }
  }
  for (const id of touched)
    db.run(
      sql`UPDATE user_album SET photo_count=(SELECT COUNT(*) FROM user_album_photo WHERE album_id=${id}) WHERE id=${id}`,
    );
}
