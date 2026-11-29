/** Durable file intent and scoped receipts; the native desktop remains authoritative. */
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  FusionFileSource,
  FusionFileFolderListing,
  FusionFileJob,
  FusionFileRequest,
} from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { getMeta, setMeta } from "@/db/queries/app-meta";
import { parseJson } from "@/lib/guards";
import { nextAlbumOperation } from "./albums";
import { enqueueOutbox } from "./outbox";
import { FileScopeSchema, FileOperationPayload, type FileScope, type OutboxRow } from "./types";

export function fileScope(
  apiRoot: string,
  ownerId: number | null,
): FileScope | null {
  try {
    const url = new URL(apiRoot);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    const scope = FileScopeSchema.safeParse({
      apiRoot: url.toString().replace(/\/+$/, ""),
      ownerId,
    });
    return scope.success ? scope.data : null;
  } catch {
    return null;
  }
}
export function sameFileScope(a: FileScope | null, b: FileScope): boolean {
  return a?.apiRoot === b.apiRoot && a.ownerId === b.ownerId;
}
function key(scope: FileScope, type: string, id = ""): string {
  return `fusion_files:${JSON.stringify([scope.apiRoot, scope.ownerId, type, id])}`;
}
function cached<T>(
  db: AppDatabase,
  cacheKey: string,
  schema: z.ZodType<T>,
): T | null {
  try {
    const raw = getMeta(db, cacheKey),
      p = schema.safeParse(raw ? parseJson(raw) : null);
    return p.success ? p.data : null;
  } catch {
    return null;
  }
}
export function fileSource(
  db: AppDatabase,
  scope: FileScope,
  photoId: string,
): FusionFileSource | null {
  const source = cached(db, key(scope, "source", photoId), FusionFileSource);
  return source?.photo_id === photoId ? source : null;
}
export function rememberFileSource(
  db: AppDatabase,
  scope: FileScope,
  source: FusionFileSource,
): void {
  const parsed = FusionFileSource.parse(source);
  setMeta(db, key(scope, "source", parsed.photo_id), JSON.stringify(parsed));
}
export function forgetFileSource(
  db: AppDatabase,
  scope: FileScope,
  photoId: string,
): void {
  db.run(sql`DELETE FROM app_meta WHERE key=${key(scope, "source", photoId)}`);
}
export function fileFolders(
  db: AppDatabase,
  scope: FileScope,
  photoId: string,
  path: string | null,
): FusionFileFolderListing | null {
  const listing = cached(
    db,
    key(scope, `folders:${photoId}`, path ?? "root"),
    FusionFileFolderListing,
  );
  return listing?.path === path ? listing : null;
}
export function rememberFileFolders(
  db: AppDatabase,
  scope: FileScope,
  photoId: string,
  listing: FusionFileFolderListing,
): void {
  const parsed = FusionFileFolderListing.parse(listing);
  setMeta(
    db,
    key(scope, `folders:${photoId}`, parsed.path ?? "root"),
    JSON.stringify(parsed),
  );
}
export function fileJobs(db: AppDatabase, scope: FileScope): FusionFileJob[] {
  return cached(db, key(scope, "jobs"), z.array(FusionFileJob).max(100)) ?? [];
}
export function rememberFileJob(
  db: AppDatabase,
  scope: FileScope,
  job: FusionFileJob,
): void {
  const parsed = FusionFileJob.parse(job);
  const jobs = [
    parsed,
    ...fileJobs(db, scope).filter((j) => j.id !== parsed.id),
  ]
    .sort((a, b) => b.id - a.id)
    .slice(0, 100);
  setMeta(db, key(scope, "jobs"), JSON.stringify(jobs));
}
export function pendingFileOperation(
  db: AppDatabase,
  photoId: string,
): OutboxRow | null {
  const rows = db.all(
    sql`SELECT * FROM outbox WHERE kind='file_operation' ORDER BY id`,
  ) as OutboxRow[];
  return (
    rows.find((row) => {
      try {
        return (
          FileOperationPayload.parse(
            row.payload ? parseJson(row.payload) : null,
          ).photoId === photoId
        );
      } catch {
        return false;
      }
    }) ?? null
  );
}
export function fileOperationRows(db: AppDatabase): OutboxRow[] {
  return db.all(
    sql`SELECT * FROM outbox WHERE kind='file_operation' ORDER BY id DESC LIMIT 100`,
  ) as OutboxRow[];
}
/** A server recovery resumes the very same task, never a new physical instruction. */
export function resumeFileJob(
  db: AppDatabase,
  scope: FileScope,
  job: FusionFileJob,
): void {
  db.transaction((tx) => {
    rememberFileJob(tx, scope, job);
    for (const row of fileOperationRows(tx)) {
      const p = FileOperationPayload.parse(
        row.payload ? parseJson(row.payload) : null,
      );
      if (
        !sameFileScope(scope, p.scope) ||
        p.serverJobId !== job.id ||
        p.request.operation_id !== job.operation_id
      )
        continue;
      if (!job.finished)
        tx.run(
          sql`UPDATE outbox SET state='pending',inflight_at=NULL,next_attempt_at=NULL,last_error=NULL,attempts=0 WHERE id=${row.id}`,
        );
      else if (job.state === "done") {
        forgetFileSource(tx, scope, p.photoId);
        tx.run(
          sql`DELETE FROM remote_photo_detail WHERE photo_id=${p.photoId}`,
        );
        tx.run(sql`DELETE FROM outbox WHERE id=${row.id}`);
      }
    }
  });
}
export function newFileOperationId(db: AppDatabase): string {
  return db.transaction((tx) => `file:${nextAlbumOperation(tx)}`);
}
/** The base is a previously observed physical signature, never an optimistic filename. */
export function queueFileOperation(
  db: AppDatabase,
  scope: FileScope,
  imageHash: string,
  request: FusionFileRequest,
): number {
  return db.transaction((tx) => {
    const parsed = FusionFileRequest.parse(request),
      source = fileSource(tx, scope, parsed.photo_id);
    if (
      !source ||
      JSON.stringify(source.position) !== JSON.stringify(parsed.base)
    )
      throw new Error("fusion.files.refreshSource");
    if (pendingFileOperation(tx, parsed.photo_id))
      throw new Error("fusion.files.alreadyPending");
    const mirror = tx.get(
      sql`SELECT in_trashcan FROM remote_photo WHERE id=${parsed.photo_id} AND image_hash=${imageHash} AND removed=0`,
    ) as { in_trashcan: number } | undefined;
    if (!mirror || Boolean(mirror.in_trashcan) !== source.position.trashed)
      throw new Error("fusion.files.refreshSource");
    const trash = tx.all(
      sql`SELECT payload FROM outbox WHERE kind='trash'`,
    ) as { payload: string | null }[];
    for (const row of trash) {
      const p = row.payload ? parseJson(row.payload) : null;
      if (
        z
          .object({ imageHashes: z.array(z.string()) })
          .safeParse(p)
          .data?.imageHashes.includes(imageHash)
      )
        throw new Error("fusion.files.alreadyPending");
    }
    if (parsed.operation === "delete" && !source.position.trashed)
      throw new Error("fusion.files.trashFirst");
    if (
      parsed.operation === "move" &&
      parsed.target_folder !== source.position.folder
    ) {
      const prefix = `fusion_files:${JSON.stringify([scope.apiRoot, scope.ownerId, `folders:${parsed.photo_id}`]).slice(0, -1)},`;
      const listings = tx.all(
        sql`SELECT value FROM app_meta WHERE substr(key,1,${prefix.length})=${prefix}`,
      ) as { value: string }[];
      const known = listings.some((row) => {
        try {
          const listing = FusionFileFolderListing.parse(parseJson(row.value));
          return (
            listing.path === parsed.target_folder ||
            listing.folders.some((f) => f.path === parsed.target_folder)
          );
        } catch {
          return false;
        }
      });
      if (!known) throw new Error("fusion.files.refreshFolders");
    }
    return enqueueOutbox(tx, "file_operation", {
      scope,
      photoId: parsed.photo_id,
      imageHash,
      request: parsed,
    });
  });
}
