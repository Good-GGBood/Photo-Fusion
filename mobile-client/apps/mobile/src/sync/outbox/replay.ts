/**
 * Outbox replay core (doc 03 §6) — the PURE engine, Node-tested with a fake
 * executor. Drains the `outbox` FIFO through an injected {@link OutboxExecutor}:
 *
 *   - success            → delete the row (next delta pull restores server truth)
 *   - 4xx (client error) → retain for review + log + push a toast
 *   - network / 5xx      → keep + backoff, and STOP the pass (server unreachable)
 *
 * Crash-safety: a pass first reclaims rows stuck `inflight` past the stale
 * threshold. The orchestrator sequences this step BEFORE the delta pull, so a
 * pull never clobbers an un-pushed optimistic change (replay-first, doc 03 §1).
 *
 * The app wiring (real api-client executor + toast store) lives in ./executor;
 * this module imports nothing from expo, so it stays in the Node test project.
 */
import { sql } from "drizzle-orm";
import {
  ApiError,
  FusionFileJob,
  FusionPhotoTags,
  FusionCaptureTimeResult,
} from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { isRecord, parseJson } from "@/lib/guards";
import type { SyncLogEntry } from "@/db/queries/sync-log";
import {
  AlbumAddPayload,
  AlbumCreatePayload,
  AlbumRemovePayload,
  AlbumRenamePayload,
  CaptionPayload,
  FavoritePayload,
  HidePayload,
  PersonRenamePayload,
  RatingPayload,
  TrashPayload,
  FileOperationPayload,
  TagSetPayload,
  CaptureTimePayload,
  type FileScope,
  type OutboxKind,
  type OutboxRow,
  type OutboxPayload,
} from "@/mutations/types";
import {
  deleteOutboxRow,
  failOutboxRow,
  markInflight,
  nextOutboxRow,
  pendingOutboxCount,
  reclaimStaleInflight,
} from "@/mutations/outbox";
import { parkOutbox } from "@/mutations/conflicts";
import { nextAlbumOperation, rememberAlbumIdentity } from "@/mutations/albums";
import { rememberPhotoTags, noteTagSync } from "@/mutations/tags";
import { rememberCaptureTime } from "@/db/captureTime";
import { syncPhotoToRow } from "@/sync/remote/mappers";
import { setMeta } from "@/db/queries/app-meta";
import {
  sameFileScope,
  rememberFileJob,
  forgetFileSource,
} from "@/mutations/files";

export { pendingOutboxCount };

/** The seam the replay engine pushes each mutation through. */
export interface OutboxExecutor {
  setCaptureTime?(p: OutboxPayload<"capture_time">, signal?: AbortSignal): Promise<FusionCaptureTimeResult>;
  setPhotoTags?(
    p: OutboxPayload<"tag_set">,
    signal?: AbortSignal,
  ): Promise<FusionPhotoTags>;
  fileScope?(): FileScope | null | Promise<FileScope | null>;
  fileOperation?(
    p: OutboxPayload<"file_operation">,
    signal?: AbortSignal,
  ): Promise<FusionFileJob>;
  favorite(p: OutboxPayload<"favorite">): Promise<void>;
  hide(p: OutboxPayload<"hide">): Promise<void>;
  trash(p: OutboxPayload<"trash">): Promise<void>;
  rating(p: { imageHash: string; rating: number }): Promise<void>;
  caption(p: OutboxPayload<"caption">): Promise<void>;
  albumAdd(p: {
    albumId: number;
    title: string;
    photoIds: string[];
  }): Promise<void>;
  albumRemove(p: { albumId: number; imageHashes: string[] }): Promise<void>;
  /** Returns the server-assigned album id, for temp-id reconciliation. */
  albumCreate(p: {
    title: string;
    photoIds: string[];
    operationId?: string;
  }): Promise<{ id: number }>;
  albumRename(p: OutboxPayload<"album_rename">): Promise<void>;
  personRename(p: OutboxPayload<"person_rename">): Promise<void>;
}

export type ReplayToast = { level: "error"; kind: OutboxKind; message: string };

export type DrainOptions = {
  now?: () => number;
  signal?: AbortSignal;
  log?: (entry: SyncLogEntry) => void;
  /** Surface a retained (4xx) mutation requiring review. */
  onToast?: (toast: ReplayToast) => void;
  /** Cap on rows processed per pass (background time budget). */
  maxRows?: number;
};

export type OutboxReplayResult = {
  replayed: number;
  dropped: number;
  remaining: number;
  conflicted: number;
};

/** True for a hard client error we should NOT retry (drop the row). */
function isPermanent(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  // 408/429 are retryable despite being 4xx; everything else 4xx is permanent.
  if (err.status === 408 || err.status === 429) return false;
  return err.status >= 400 && err.status < 500;
}

/**
 * Reconcile a temp (offline-created) album against its server id: remap the
 * mirror rows AND rewrite any still-pending outbox payloads that reference the
 * temp id, so chained offline edits (add/remove/rename) target the real album.
 */
export function reconcileTempAlbum(
  db: AppDatabase,
  tempId: number,
  realId: number,
): void {
  if (
    !Number.isSafeInteger(realId) ||
    realId <= 0 ||
    !Number.isSafeInteger(tempId) ||
    tempId >= 0
  )
    throw new Error("Invalid album identity returned by server");
  db.transaction((tx) => {
    reconcileTempAlbumRows(tx, tempId, realId);
    rememberAlbumIdentity(tx, tempId, realId);
  });
}

function reconcileTempAlbumRows(
  db: AppDatabase,
  tempId: number,
  realId: number,
): void {
  if (tempId === realId) return;
  const temp = db.get(
    sql`SELECT title, owner_id, shared, favorited, cover_hash, created_on, last_modified
        FROM user_album WHERE id = ${tempId}`,
  ) as
    | {
        title: string;
        owner_id: number | null;
        shared: number;
        favorited: number;
        cover_hash: string | null;
        created_on: number | null;
        last_modified: number | null;
      }
    | undefined;

  if (temp) {
    // Upsert the album row under the real id (merge onto an already-synced row).
    db.run(
      sql`INSERT INTO user_album (id, title, owner_id, shared, favorited, cover_hash, photo_count, created_on, last_modified)
          VALUES (${realId}, ${temp.title}, ${temp.owner_id}, ${temp.shared}, ${temp.favorited},
                  ${temp.cover_hash}, 0, ${temp.created_on}, ${temp.last_modified})
          ON CONFLICT(id) DO NOTHING`,
    );
    // Move membership across, then drop the temp album.
    db.run(
      sql`INSERT OR IGNORE INTO user_album_photo (album_id, photo_id, ordering)
          SELECT ${realId}, photo_id, ordering FROM user_album_photo WHERE album_id = ${tempId}`,
    );
    db.run(sql`DELETE FROM user_album_photo WHERE album_id = ${tempId}`);
    db.run(sql`DELETE FROM user_album WHERE id = ${tempId}`);
    db.run(
      sql`UPDATE user_album SET photo_count = (SELECT COUNT(*) FROM user_album_photo WHERE album_id = ${realId})
          WHERE id = ${realId}`,
    );
  }

  // Rewrite pending outbox rows still pointing at the temp album.
  const rows = db.all(
    sql`SELECT id, kind, payload FROM outbox
        WHERE kind IN ('album_add', 'album_remove', 'album_rename') AND payload IS NOT NULL`,
  ) as { id: number; kind: string; payload: string }[];
  for (const r of rows) {
    try {
      const p = parseJson(r.payload);
      if (isRecord(p) && p.albumId === tempId) {
        db.run(
          sql`UPDATE outbox SET payload = ${JSON.stringify({ ...p, albumId: realId })} WHERE id = ${r.id}`,
        );
      }
    } catch {
      // Unparseable payload — skip; replay will drop it as a 4xx later.
    }
  }
}

/** Parse + dispatch one row to the executor. `albumCreate` reconciles the id. */
async function execRow(
  db: AppDatabase,
  executor: OutboxExecutor,
  row: OutboxRow,
  signal?: AbortSignal,
): Promise<void> {
  const raw = row.payload ? parseJson(row.payload) : {};
  switch (row.kind as OutboxKind) {
    case "capture_time": {
      const p = CaptureTimePayload.parse(raw);
      if (!sameFileScope((await executor.fileScope?.()) ?? null, p.scope))
        throw new ApiError(409, "/capture-time/", "fusion.files.connectionChanged", { code: "fusion_time_scope" }, "fusion.files.connectionChanged");
      if (!executor.setCaptureTime) throw new Error("Missing capture time executor");
      const result = FusionCaptureTimeResult.parse(await executor.setCaptureTime(p, signal));
      if (!sameFileScope((await executor.fileScope?.()) ?? null, p.scope))
        throw new ApiError(409, "/capture-time/", "fusion.files.connectionChanged", { code: "fusion_time_scope" }, "fusion.files.connectionChanged");
      if (result.operation_id !== p.request.operation_id || result.photo.id !== p.photoId || result.photo.image_hash !== p.imageHash || result.photo.fusion_capture_time?.revision !== result.capture_time.revision)
        throw new ApiError(409, "/capture-time/", "fusion.files.receiptMismatch", { code: "fusion_time_receipt" }, "fusion.files.receiptMismatch");
      db.transaction(tx => {
        if (!rememberCaptureTime(tx, p.photoId, result.capture_time)) return;
        const photo = syncPhotoToRow(result.photo, Date.now());
        // An acknowledgement must not replace unrelated queued flags/captions.
        tx.run(sql`UPDATE remote_photo SET timestamp=${photo.timestamp},bucket_day=${photo.bucketDay},bucket_month=${photo.bucketMonth} WHERE id=${p.photoId} AND image_hash=${p.imageHash}`);
        tx.run(sql`DELETE FROM remote_photo_detail WHERE photo_id=${p.photoId}`);
        setMeta(tx, "fusion_capture_time_applied", p.request.operation_id);
      });
      return;
    }
    case "tag_set": {
      const p = TagSetPayload.parse(raw);
      if (!sameFileScope((await executor.fileScope?.()) ?? null, p.scope))
        throw new ApiError(
          409,
          "/photo-tags/",
          "fusion.files.connectionChanged",
          { code: "fusion_tag_scope" },
          "fusion.files.connectionChanged",
        );
      if (!executor.setPhotoTags)
        throw new Error("Missing native tag executor");
      const sent = { ...p, sent: true as const };
      // Persist the boundary before HTTP; a reclaimed crash row must never be
      // coalesced into a different body that reuses an already committed id.
      if (!p.sent)
        db.run(
          sql`UPDATE outbox SET payload=${JSON.stringify(sent)} WHERE id=${row.id}`,
        );
      const snapshot = FusionPhotoTags.parse(
        await executor.setPhotoTags(sent, signal),
      );
      if (
        snapshot.photo_id !== p.request.photo_id ||
        snapshot.incarnation !== p.request.incarnation
      )
        throw new ApiError(
          409,
          "/photo-tags/",
          "fusion.tags.receiptMismatch",
          { code: "fusion_tag_receipt" },
          "fusion.tags.receiptMismatch",
        );
      db.transaction((tx) => { rememberPhotoTags(tx, p.scope, snapshot); noteTagSync(tx, p.scope, p.request.operation_id); });
      return;
    }
    case "file_operation": {
      const p = FileOperationPayload.parse(raw);
      if (!sameFileScope((await executor.fileScope?.()) ?? null, p.scope))
        throw new ApiError(
          409,
          "/file-operations/",
          "fusion.files.connectionChanged",
          { code: "fusion_file_scope" },
          "fusion.files.connectionChanged",
        );
      if (!executor.fileOperation)
        throw new Error("Missing original-file executor");
      const job = FusionFileJob.parse(await executor.fileOperation(p, signal));
      if (
        job.operation_id !== p.request.operation_id ||
        job.operation !== p.request.operation ||
        (p.serverJobId !== undefined && job.id !== p.serverJobId)
      )
        throw new ApiError(
          409,
          "/file-operations/",
          "fusion.files.receiptMismatch",
          { code: "fusion_file_receipt" },
          "fusion.files.receiptMismatch",
        );
      db.transaction((tx) => {
        tx.run(
          sql`UPDATE outbox SET payload=${JSON.stringify({ ...p, serverJobId: job.id })} WHERE id=${row.id}`,
        );
        rememberFileJob(tx, p.scope, job);
        forgetFileSource(tx, p.scope, p.photoId);
        if (job.state === "done")
          tx.run(
            sql`DELETE FROM remote_photo_detail WHERE photo_id=${p.photoId}`,
          );
      });
      if (!job.finished) throw new FileJobPending();
      if (job.state !== "done")
        throw new ApiError(
          409,
          "/file-operations/",
          job.error?.message ?? `fusion.files.state.${job.state}`,
          {
            code: job.error?.code ?? "fusion_file_terminal",
            context: job.error?.context,
          },
          job.error?.message ?? `fusion.files.state.${job.state}`,
        );
      return;
    }
    case "favorite":
      return executor.favorite(FavoritePayload.parse(raw));
    case "hide":
      return executor.hide(HidePayload.parse(raw));
    case "trash":
      return executor.trash(TrashPayload.parse(raw));
    case "rating":
      return executor.rating(RatingPayload.parse(raw));
    case "caption":
      return executor.caption(CaptionPayload.parse(raw));
    case "album_add": {
      const p = AlbumAddPayload.parse(raw);
      return executor.albumAdd({
        albumId: p.albumId,
        title: p.title,
        photoIds: p.photoIds,
      });
    }
    case "album_remove": {
      const p = AlbumRemovePayload.parse(raw);
      return executor.albumRemove({
        albumId: p.albumId,
        imageHashes: p.imageHashes,
      });
    }
    case "album_create": {
      const p = AlbumCreatePayload.parse(raw);
      // Upgrade old queued creates before any request, so their first response
      // can also be lost without generating another native collection.
      const operationId =
        p.operationId ??
        db.transaction((tx) => {
          const key = nextAlbumOperation(tx);
          tx.run(
            sql`UPDATE outbox SET payload=${JSON.stringify({ ...p, operationId: key })} WHERE id=${row.id}`,
          );
          return key;
        });
      const { id } = await executor.albumCreate({
        title: p.title,
        photoIds: p.photoIds,
        operationId,
      });
      reconcileTempAlbum(db, p.tempId, id);
      return;
    }
    case "album_rename": {
      const p = AlbumRenamePayload.parse(raw);
      return executor.albumRename(p);
    }
    case "person_rename": {
      const p = PersonRenamePayload.parse(raw);
      return executor.personRename(p);
    }
  }
}

/** Accepted server work is a wait, not a failed attempt or a new submission. */
class FileJobPending extends Error {}

/**
 * Drain the outbox once. Returns counts; the orchestrator surfaces them in
 * `SyncResult.outbox`. Stops early on a network error (server unreachable) or
 * when the row/time budget is exhausted.
 */
export async function drainOutbox(
  db: AppDatabase,
  executor: OutboxExecutor,
  opts: DrainOptions = {},
): Promise<OutboxReplayResult> {
  const now = opts.now ?? Date.now;
  const maxRows = opts.maxRows ?? Infinity;
  let replayed = 0;
  const dropped = 0; // Kept in the existing job result contract; nothing is auto-dropped.
  let conflicted = 0;

  reclaimStaleInflight(db, now());

  let processed = 0;
  for (;;) {
    if (opts.signal?.aborted) break;
    if (processed >= maxRows) break;
    const row = nextOutboxRow(db, now());
    if (!row) break;
    processed += 1;
    markInflight(db, row.id, now());
    try {
      await execRow(db, executor, row, opts.signal);
      deleteOutboxRow(db, row.id);
      replayed += 1;
    } catch (err) {
      if (err instanceof FileJobPending) {
        db.run(
          sql`UPDATE outbox SET state='pending',inflight_at=NULL,next_attempt_at=${now() + 2000},last_error=NULL WHERE id=${row.id}`,
        );
        continue;
      }
      if (opts.signal?.aborted) {
        db.run(
          sql`UPDATE outbox SET state='pending',inflight_at=NULL WHERE id=${row.id} AND state='inflight'`,
        );
        break;
      }
      if (isPermanent(err)) {
        if (!(err instanceof ApiError)) throw err;
        parkOutbox(db, row, err);
        conflicted += 1;
        const message = err.serverMessage ?? "";
        opts.log?.({
          op: "replay",
          entity: row.kind,
          level: "error",
          message: `needs review: HTTP ${err.status}`,
        });
        opts.onToast?.({
          level: "error",
          kind: row.kind as OutboxKind,
          message,
        });
      } else {
        // Transient (network / 5xx): keep + backoff, and stop — the rest will
        // fail the same way until connectivity returns.
        const message = err instanceof Error ? err.message : String(err);
        failOutboxRow(db, row.id, message, now());
        opts.log?.({
          op: "replay",
          entity: row.kind,
          level: "warn",
          message: `retry: ${message}`,
        });
        break;
      }
    }
  }

  const remaining = pendingOutboxCount(db);
  if (replayed > 0 || conflicted > 0) {
    opts.log?.({
      op: "replay",
      level: "info",
      applied: replayed,
      message: `replayed ${replayed}, needs review ${conflicted}, remaining ${remaining}`,
    });
  }
  return { replayed, dropped, remaining, conflicted };
}
