import { sql } from "drizzle-orm";
import { ApiError, type FusionCaptureTime, type FusionCaptureTimeResult } from "@librephotos/api-client";
import { createTestDb, type TestDb } from "@/db/test-db";
import { insertLocalAlbum, insertLocalAsset, remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { captureTimeSnapshot, rememberCaptureTime } from "@/db/captureTime";
import { getMeta } from "@/db/queries/app-meta";
import { syncPhotoToRow } from "@/sync/remote/mappers";
import { drainOutbox, type OutboxExecutor } from "@/sync/outbox/replay";
import { parseComputerTimestamp } from "@/features/viewer/computerTimestamp";
import { timelinePage } from "@/db/queries/timeline";
import { queueCaptureTime, pendingCaptureTime } from "../captureTime";
import { resolveOutbox } from "../conflicts";

const id = "afafafaf-1111-4111-8111-111111111111", scope = { apiRoot: "http://computer:8000/api", ownerId: 1 };
const base: FusionCaptureTime = { epoch_ms: 0, wall_clock: "1970-01-01T08:00:00", utc_offset: "+08:00", manual: false, source_epoch_ms: 0, revision: "a".repeat(64) };
const current = { ...base, epoch_ms: -1000, wall_clock: "1970-01-01T07:59:59", manual: true, revision: "b".repeat(64) };
let t: TestDb;
beforeEach(() => { t = createTestDb(); seedRemotePhotos(t.db, [remotePhoto({ id, imageHash: "hashA", timestamp: 0 })]); rememberCaptureTime(t.db, id, base); });
afterEach(() => t.close());
function queue(reviewId?: number) { return queueCaptureTime(t.db, scope, id, "hashA", captureTimeSnapshot(t.db, id) ?? base, { action: "set", wall_clock: "1970-01-01T07:59:59" }, reviewId); }
function reply(operation: string): FusionCaptureTimeResult {
  return { operation_id: operation, replayed: false, capture_time: current, photo: { id, image_hash: "hashA", owner_id: 1, timestamp: -1000, added_on: 1, last_modified: 2, type: "image", video_length_ms: null, rating: 0, is_favorite: false, hidden: false, in_trashcan: false, removed: false, is_public: false, aspect_ratio: 1, latitude: null, longitude: null, search_location: "", dominant_color: null, fusion_bucket_day: "1970-01-01", fusion_capture_time: current } };
}
function executor(overrides: Partial<OutboxExecutor> = {}): OutboxExecutor {
  return { fileScope: () => scope, setCaptureTime: async p => reply(p.request.operation_id), favorite: async () => {}, hide: async () => {}, trash: async () => {}, rating: async () => {}, caption: async () => {}, albumAdd: async () => {}, albumRemove: async () => {}, albumCreate: async () => ({ id: 1 }), albumRename: async () => {}, personRename: async () => {}, ...overrides };
}
it("validates calendar components and offsets without interpreting the phone timezone", () => {
  expect(parseComputerTimestamp("0099-01-02 03:04", "+14:00")).toEqual({ wall_clock: "0099-01-02T03:04:00", utc_offset: "+14:00" });
  expect(parseComputerTimestamp("2024-03-10 02:30:00", "")).toEqual({ wall_clock: "2024-03-10T02:30:00" });
  for (const value of ["2025-02-29 10:00:00", "2024-02-30 10:00:00", "2024-01-01 00:00:60", "0000-01-01 00:00:00"]) expect(parseComputerTimestamp(value, "")).toBeNull();
  expect(parseComputerTimestamp("2024-02-29 10:00:00", "+14:01")).toBeNull();
});
it("keeps a durable intent and the confirmed date until acknowledgement", () => {
  queue(); expect(pendingCaptureTime(t.db, id)?.row.state).toBe("pending");
  expect(captureTimeSnapshot(t.db, id)).toEqual(base);
  expect(t.db.get<{ timestamp: number }>(sql`SELECT timestamp FROM remote_photo WHERE id=${id}`)?.timestamp).toBe(0);
  expect(() => queue()).toThrow("fusion.time.pending");
});
it("applies the computer date bucket, snapshot and invalidation marker atomically", async () => {
  const row = queue(); const operation = pendingCaptureTime(t.db, id)?.payload.request.operation_id;
  expect(await drainOutbox(t.db, executor())).toMatchObject({ replayed: 1, remaining: 0 });
  expect(t.db.get(sql`SELECT id FROM outbox WHERE id=${row}`)).toBeUndefined();
  expect(captureTimeSnapshot(t.db, id)).toEqual(current);
  expect(getMeta(t.db, "fusion_capture_time_applied")).toBe(operation);
  expect(t.db.get(sql`SELECT timestamp,bucket_day FROM remote_photo WHERE id=${id}`)).toEqual({ timestamp: -1000, bucket_day: "1970-01-01" });
});
it("reclaims a killed request and retries the same operation after a lost acknowledgement", async () => {
  const row = queue(), operation = pendingCaptureTime(t.db, id)?.payload.request.operation_id;
  await drainOutbox(t.db, executor({ setCaptureTime: async () => { throw new Error("offline after commit"); } }), { now: () => 100 });
  t.db.run(sql`UPDATE outbox SET state='inflight',inflight_at=0,next_attempt_at=NULL WHERE id=${row}`);
  let retried: string | undefined;
  await drainOutbox(t.db, executor({ setCaptureTime: async p => { retried = p.request.operation_id; return reply(p.request.operation_id); } }), { now: () => 9999999 });
  expect(retried).toBe(operation); expect(pendingCaptureTime(t.db, id)).toBeNull();
});
it("parks conflicts and requires fresh confirmation with a new operation id", async () => {
  const row = queue(), old = pendingCaptureTime(t.db, id)?.payload.request.operation_id;
  await drainOutbox(t.db, executor({ setCaptureTime: async () => { throw new ApiError(409, "/capture-time/", "changed", { code: "fusion_time_conflict" }); } }));
  expect(pendingCaptureTime(t.db, id)?.row.state).toBe("conflict");
  expect(() => resolveOutbox(t.db, row, "phone")).toThrow("fusion.time.reconfirm");
  rememberCaptureTime(t.db, id, current); queue(row);
  expect(pendingCaptureTime(t.db, id)?.payload.request.operation_id).not.toBe(old);
  expect(pendingCaptureTime(t.db, id)?.payload.request.base_revision).toBe(current.revision);
});
it("prevents another account/connection and a mismatched receipt from changing the mirror", async () => {
  queue(); let called = false;
  await drainOutbox(t.db, executor({ fileScope: () => ({ ...scope, ownerId: 2 }), setCaptureTime: async p => { called = true; return reply(p.request.operation_id); } }));
  expect(called).toBe(false); expect(captureTimeSnapshot(t.db, id)).toEqual(base);
});
it("rejects an acknowledgement for another photo and retains its intent", async () => {
  queue(); await drainOutbox(t.db, executor({ setCaptureTime: async p => ({ ...reply(p.request.operation_id), operation_id: "wrong-operation" }) }));
  expect(pendingCaptureTime(t.db, id)?.row.state).toBe("conflict"); expect(captureTimeSnapshot(t.db, id)).toEqual(base);
});
it("uses computer day even when the phone's timezone produces the previous day", () => {
  const row = syncPhotoToRow(reply("operation").photo, 1);
  expect(row.bucketDay).toBe("1970-01-01"); expect(row.bucketMonth).toBe("1970-01"); expect(row.captureTime).toEqual(current);
});
it("keeps the computer's unknown date instead of inventing the matching phone date", () => {
  t.db.run(sql`UPDATE remote_photo SET timestamp=NULL WHERE id=${id}`);
  insertLocalAsset(t.db, { id: "local", hash: "hashA", createdAt: 1700000000000 });
  insertLocalAlbum(t.db, { id: "phone", backupSelection: 1, assetIds: ["local"] });
  rememberCaptureTime(t.db, id, { ...base, epoch_ms: null, wall_clock: null, utc_offset: null, source_epoch_ms: null });
  expect(timelinePage(t.db, { limit: 20 }).rows).toEqual([]);
  expect(t.db.get(sql`SELECT id FROM remote_photo WHERE timestamp IS NULL AND id=${id}`)).toEqual({ id });
});
it("does not rewind a newer native snapshot when an older receipt arrives late", async () => {
  rememberCaptureTime(t.db, id, { ...base, catalog_revision: "90071992547409990" });
  queue();
  rememberCaptureTime(t.db, id, { ...current, catalog_revision: "90071992547410000" });
  await drainOutbox(t.db, executor({ setCaptureTime: async p => { const result = reply(p.request.operation_id); result.capture_time = { ...base, catalog_revision: "90071992547409991" }; result.photo.fusion_capture_time = result.capture_time; return result; } }));
  expect(captureTimeSnapshot(t.db, id)?.catalog_revision).toBe("90071992547410000");
});
