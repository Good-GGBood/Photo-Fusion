/** @jest-environment node */
import { sql } from "drizzle-orm";
import { ApiError } from "@librephotos/api-client";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { putPhotoDetail } from "@/db/queries/detail";
import { captionPhoto, hidePhotos } from "../actions";
import {
  enqueueOutbox,
  failOutboxRow,
  nextOutboxRow,
  nextOutboxAttemptAt,
  INFLIGHT_STALE_MS,
  outboxSummary,
} from "../outbox";
import {
  parkOutbox,
  resolveOutbox,
  reviewRows,
  reviewRecord,
} from "../conflicts";
import { reapplyQueuedPhotoChanges } from "../metadata";
import type { OutboxRow } from "../types";

let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  seedRemotePhotos(t.db, [
    remotePhoto({ id: "one", imageHash: "hashA" }),
    remotePhoto({ id: "two", imageHash: "hashB" }),
  ]);
  putPhotoDetail(
    t.db,
    "one",
    JSON.stringify({ captions_json: { user_caption: "base" } }),
    1,
  );
});
afterEach(() => t.close());
it("schedules the earliest independent retry rather than an older but later deadline", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  failOutboxRow(t.db, a.outboxId, "offline", 1000);
  const b = hidePhotos(t.db, { imageHashes: ["hashB"], hidden: true });
  failOutboxRow(t.db, b.outboxId, "offline", 1000, 100);
  expect(nextOutboxAttemptAt(t.db, 1001)).toBe(1200);
  t.db.run(sql`UPDATE outbox SET state='conflict'`);
  expect(nextOutboxAttemptAt(t.db, 1001)).toBeNull();
});
it("schedules stale in-flight recovery after a process interruption", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  t.db.run(
    sql`UPDATE outbox SET state='inflight',inflight_at=1000 WHERE id=${a.outboxId}`,
  );
  expect(nextOutboxAttemptAt(t.db, 1001)).toBe(1000 + INFLIGHT_STALE_MS);
});
const row = (id: number) =>
  t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`) as OutboxRow;
const error = () =>
  new ApiError(
    409,
    "/photosedit/savecaption/",
    "conflict",
    {
      errors: [{ code: "fusion_metadata_conflict", message: "changed" }],
      conflicts: [
        {
          image_hash: "hashA",
          field: "comments",
          base: "base",
          current: "computer",
          requested: "phone",
        },
      ],
    },
    "changed",
  );

it("captures the cached original before optimistically patching the caption", () => {
  const r = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  expect(JSON.parse(row(r.outboxId).payload ?? "")).toEqual({
    imageHash: "hashA",
    caption: "phone",
    base: { hashA: "base" },
  });
});
it("an earlier reviewed edit can resume even when a later edit is also parked", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  parkOutbox(t.db, row(a.outboxId), error());
  const b = captionPhoto(t.db, { imageHash: "hashA", caption: "later" });
  parkOutbox(t.db, row(b.outboxId), error());
  resolveOutbox(t.db, a.outboxId, "phone");
  expect(nextOutboxRow(t.db)?.id).toBe(a.outboxId);
});
it("explicit cancellation can remove an unreadable legacy row without silently retrying it", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  t.db.run(
    sql`UPDATE outbox SET state='failed',attempts=8,payload='{' WHERE id=${a.outboxId}`,
  );
  resolveOutbox(t.db, a.outboxId, "computer");
  expect(row(a.outboxId)).toBeUndefined();
});
it("stores both versions durably and excludes a parked conflict from automatic replay", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  parkOutbox(t.db, row(a.outboxId), error());
  expect(reviewRecord(row(a.outboxId).last_error)?.conflicts[0]).toMatchObject({
    current: "computer",
    requested: "phone",
  });
  expect(nextOutboxRow(t.db)).toBeNull();
  expect(outboxSummary(t.db)).toMatchObject({ conflict: 1, total: 1 });
});
it("does not let later edits overtake a conflict, but allows another photo or field", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  parkOutbox(t.db, row(a.outboxId), error());
  captionPhoto(t.db, { imageHash: "hashA", caption: "later" });
  const other = hidePhotos(t.db, { imageHashes: ["hashA"], hidden: true });
  expect(nextOutboxRow(t.db)?.id).toBe(other.outboxId);
});
it("network backoff also blocks a later edit to the same field", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  failOutboxRow(t.db, a.outboxId, "offline", 1000);
  captionPhoto(t.db, { imageHash: "hashA", caption: "later" });
  expect(nextOutboxRow(t.db, 1001)).toBeNull();
  expect(nextOutboxRow(t.db, 100000)?.id).toBe(a.outboxId);
});
it("choosing the phone rebases its original against the computer and retains the intended text", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  parkOutbox(t.db, row(a.outboxId), error());
  resolveOutbox(t.db, a.outboxId, "phone");
  expect(row(a.outboxId).state).toBe("pending");
  expect(JSON.parse(row(a.outboxId).payload ?? "")).toMatchObject({
    caption: "phone",
    base: { hashA: "computer" },
  });
});
it("choosing the computer invalidates later stale bases, preserving later intents for fresh review", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  parkOutbox(t.db, row(a.outboxId), error());
  const later = captionPhoto(t.db, { imageHash: "hashA", caption: "later" });
  resolveOutbox(t.db, a.outboxId, "computer");
  expect(row(a.outboxId)).toBeUndefined();
  expect(JSON.parse(row(later.outboxId).payload ?? "")).toEqual({
    imageHash: "hashA",
    caption: "later",
  });
});
it("a delta/detail refresh preserves pending optimistic fields, but a conflict allows authoritative refresh", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  putPhotoDetail(
    t.db,
    "one",
    JSON.stringify({ captions_json: { user_caption: "computer" } }),
    2,
  );
  let detail = t.db.get(
    sql`SELECT payload FROM remote_photo_detail WHERE photo_id='one'`,
  ) as { payload: string };
  const pending: unknown = JSON.parse(detail.payload);
  expect(pending).toHaveProperty("captions_json.user_caption", "phone");
  parkOutbox(t.db, row(a.outboxId), error());
  putPhotoDetail(
    t.db,
    "one",
    JSON.stringify({ captions_json: { user_caption: "computer" } }),
    3,
  );
  detail = t.db.get(
    sql`SELECT payload FROM remote_photo_detail WHERE photo_id='one'`,
  ) as { payload: string };
  const refreshed: unknown = JSON.parse(detail.payload);
  expect(refreshed).toHaveProperty("captions_json.user_caption", "computer");
  const hidden = hidePhotos(t.db, { imageHashes: ["hashA"], hidden: true });
  t.db.run(sql`UPDATE remote_photo SET hidden=0`);
  reapplyQueuedPhotoChanges(t.db);
  expect(t.db.get(sql`SELECT hidden FROM remote_photo WHERE id='one'`)).toEqual(
    { hidden: 1 },
  );
  expect(row(hidden.outboxId).state).toBe("pending");
});
it("permission rejection retains the complete payload and can be retried after permission is restored", () => {
  const a = captionPhoto(t.db, { imageHash: "hashA", caption: "phone" });
  parkOutbox(
    t.db,
    row(a.outboxId),
    new ApiError(
      403,
      "/x",
      "denied",
      { detail: "No edit permission" },
      "No edit permission",
    ),
  );
  expect(reviewRows(t.db)).toHaveLength(1);
  resolveOutbox(t.db, a.outboxId, "phone");
  expect(row(a.outboxId).state).toBe("pending");
  const payload: unknown = JSON.parse(row(a.outboxId).payload ?? "");
  expect(payload).toHaveProperty("caption", "phone");
});
it("a temporary offline album creation blocks dependent membership until its id is reconciled", () => {
  const a = enqueueOutbox(t.db, "album_create", {
    tempId: -1,
    title: "New",
    photoIds: [],
  });
  failOutboxRow(t.db, a, "offline", 1000);
  enqueueOutbox(t.db, "album_add", {
    albumId: -1,
    title: "New",
    photoIds: ["one"],
    imageHashes: ["hashA"],
  });
  expect(nextOutboxRow(t.db, 1001)).toBeNull();
});
