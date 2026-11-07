/** @jest-environment node */
import { sql } from "drizzle-orm";
import { ApiError } from "@librephotos/api-client";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import {
  createAlbum,
  renameAlbum,
  addPhotosToAlbum,
  removePhotosFromAlbum,
  captionPhoto,
} from "../actions";
import { canonicalAlbumId, reapplyQueuedAlbumChanges } from "../albums";
import { parkOutbox, resolveOutbox, reviewRecord } from "../conflicts";
import {
  AlbumCreatePayload,
  AlbumRenamePayload,
  type OutboxRow,
} from "../types";
import { parseJson } from "@/lib/guards";
import {
  drainOutbox,
  reconcileTempAlbum,
  type OutboxExecutor,
} from "@/sync/outbox/replay";

let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  seedRemotePhotos(t.db, [
    remotePhoto({ id: "one", imageHash: "hA" }),
    remotePhoto({ id: "two", imageHash: "hB" }),
  ]);
  t.db.run(
    sql`INSERT INTO user_album(id,title,locked,photo_count,shared,favorited) VALUES(10,'Base',0,0,0,0)`,
  );
});
afterEach(() => t.close());
const row = (id: number) =>
  t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`) as OutboxRow;
const title = () =>
  (t.db.get(sql`SELECT title FROM user_album WHERE id=10`) as { title: string })
    .title;
const conflict = () =>
  new ApiError(
    409,
    "/albums/user/10/",
    "conflict",
    {
      errors: [{ code: "fusion_metadata_conflict", message: "changed" }],
      conflicts: [
        {
          album_id: 10,
          field: "title",
          base: "Base",
          current: "Computer",
          requested: "Phone",
        },
      ],
    },
    "changed",
  );

it("does not reuse an unresolved temporary identity after the mirror was cleared", () => {
  const first = createAlbum(t.db, { title: "First", photoIds: [] });
  t.db.run(sql`DELETE FROM user_album WHERE id=${first.tempId}`);
  const second = createAlbum(t.db, { title: "Second", photoIds: [] });
  expect(second.tempId).toBeLessThan(first.tempId);
  reapplyQueuedAlbumChanges(t.db);
  expect(
    t.db.all(sql`SELECT title FROM user_album WHERE id<0 ORDER BY title`),
  ).toEqual([{ title: "First" }, { title: "Second" }]);
});

it("keeps a reconciled offline route stable while later creations use different temporary ids", () => {
  const first = createAlbum(t.db, { title: "First", photoIds: ["one"] });
  reconcileTempAlbum(t.db, first.tempId, 42);
  t.db.run(sql`DELETE FROM outbox WHERE id=${first.outboxId}`);
  const second = createAlbum(t.db, { title: "Second", photoIds: [] });
  expect(second.tempId).not.toBe(first.tempId);
  expect(canonicalAlbumId(t.db, first.tempId)).toBe(42);
  expect(canonicalAlbumId(t.db, second.tempId)).toBe(second.tempId);
  expect(
    t.db.all(sql`SELECT photo_id FROM user_album_photo WHERE album_id=42`),
  ).toEqual([{ photo_id: "one" }]);
});

it("cancels a rejected temporary create and its dependents while keeping photos and independent edits", () => {
  const created = createAlbum(t.db, { title: "Offline", photoIds: ["one"] });
  renameAlbum(t.db, { albumId: created.tempId, title: "Later name" });
  addPhotosToAlbum(t.db, {
    albumId: created.tempId,
    title: "Later name",
    photoIds: ["two"],
    imageHashes: ["hB"],
  });
  const independent = captionPhoto(t.db, {
    imageHash: "hA",
    caption: "Keep this",
  });
  parkOutbox(
    t.db,
    row(created.outboxId),
    new ApiError(403, "/albums/user/edit/", "Denied"),
  );
  resolveOutbox(t.db, created.outboxId, "computer");
  expect(
    t.db.get(sql`SELECT id FROM user_album WHERE id=${created.tempId}`),
  ).toBeUndefined();
  expect(t.db.all(sql`SELECT id FROM outbox`)).toEqual([
    { id: independent.outboxId },
  ]);
  expect(t.db.all(sql`SELECT id FROM remote_photo ORDER BY id`)).toEqual([
    { id: "one" },
    { id: "two" },
  ]);
});

it("captures each original album name before applying chained offline edits", () => {
  const a = renameAlbum(t.db, { albumId: 10, title: "Phone" });
  const b = renameAlbum(t.db, { albumId: 10, title: "Phone 2" });
  expect(
    AlbumRenamePayload.parse(parseJson(row(a.outboxId).payload ?? "{}")).base,
  ).toBe("Base");
  expect(
    AlbumRenamePayload.parse(parseJson(row(b.outboxId).payload ?? "{}")).base,
  ).toBe("Phone");
  expect(title()).toBe("Phone 2");
});

it("choosing the phone album name rebases only that name and requeues it", () => {
  const { outboxId } = renameAlbum(t.db, { albumId: 10, title: "Phone" });
  parkOutbox(t.db, row(outboxId), conflict());
  expect(reviewRecord(row(outboxId).last_error)?.category).toBe("metadata");
  resolveOutbox(t.db, outboxId, "phone");
  expect(row(outboxId)).toMatchObject({ state: "pending", last_error: null });
  expect(parseJson(row(outboxId).payload ?? "{}")).toMatchObject({
    title: "Phone",
    base: "Computer",
  });
});

it("choosing the computer album name preserves it and invalidates the next stale base", () => {
  const a = renameAlbum(t.db, { albumId: 10, title: "Phone" });
  const b = renameAlbum(t.db, { albumId: 10, title: "Phone 2" });
  parkOutbox(t.db, row(a.outboxId), conflict());
  resolveOutbox(t.db, a.outboxId, "computer");
  expect(row(a.outboxId)).toBeUndefined();
  expect(title()).toBe("Computer");
  expect(
    AlbumRenamePayload.parse(parseJson(row(b.outboxId).payload ?? "{}")).base,
  ).toBeUndefined();
});

it("incoming pages keep pending names and membership, and do not resurrect deleted server albums", () => {
  addPhotosToAlbum(t.db, {
    albumId: 10,
    title: "Base",
    photoIds: ["one", "two"],
    imageHashes: ["hA", "hB"],
  });
  removePhotosFromAlbum(t.db, {
    albumId: 10,
    title: "Base",
    photoIds: ["one"],
    imageHashes: ["hA"],
  });
  renameAlbum(t.db, { albumId: 10, title: "Phone" });
  t.db.run(sql`DELETE FROM user_album_photo WHERE album_id=10`);
  t.db.run(sql`UPDATE user_album SET title='Server',photo_count=0 WHERE id=10`);
  reapplyQueuedAlbumChanges(t.db);
  expect(title()).toBe("Phone");
  expect(
    t.db.all(sql`SELECT photo_id FROM user_album_photo WHERE album_id=10`),
  ).toEqual([{ photo_id: "two" }]);
  expect(t.db.get(sql`SELECT photo_count FROM user_album WHERE id=10`)).toEqual(
    { photo_count: 1 },
  );
  t.db.run(sql`DELETE FROM user_album_photo WHERE album_id=10`);
  t.db.run(sql`DELETE FROM user_album WHERE id=10`);
  reapplyQueuedAlbumChanges(t.db);
  expect(t.db.get(sql`SELECT id FROM user_album WHERE id=10`)).toBeUndefined();
});

it("restores an offline temporary album after mirror repair, waiting for photo rows safely", () => {
  const { tempId } = createAlbum(t.db, {
    title: "Offline",
    photoIds: ["one"],
    ownerId: 1,
  });
  t.db.run(sql`DELETE FROM user_album_photo WHERE album_id=${tempId}`);
  t.db.run(sql`DELETE FROM user_album WHERE id=${tempId}`);
  t.db.run(sql`DELETE FROM remote_photo WHERE id='one'`);
  expect(() => reapplyQueuedAlbumChanges(t.db)).not.toThrow();
  expect(
    t.db.get(sql`SELECT title,photo_count FROM user_album WHERE id=${tempId}`),
  ).toEqual({ title: "Offline", photo_count: 0 });
  seedRemotePhotos(t.db, [remotePhoto({ id: "one", imageHash: "hA" })]);
  reapplyQueuedAlbumChanges(t.db);
  expect(
    t.db.get(sql`SELECT photo_count FROM user_album WHERE id=${tempId}`),
  ).toEqual({ photo_count: 1 });
});

it.each([false, true])(
  "reuses a persisted create identity after a lost response (legacy queue: %s)",
  async (legacy) => {
    const created = createAlbum(t.db, { title: "Offline", photoIds: ["one"] });
    if (legacy) {
      const p = AlbumCreatePayload.parse(
        parseJson(row(created.outboxId).payload ?? "{}"),
      );
      delete p.operationId;
      t.db.run(
        sql`UPDATE outbox SET payload=${JSON.stringify(p)} WHERE id=${created.outboxId}`,
      );
    }
    const keys: string[] = [];
    const nothing = async () => {};
    const executor: OutboxExecutor = {
      favorite: nothing,
      hide: nothing,
      trash: nothing,
      rating: nothing,
      caption: nothing,
      albumAdd: nothing,
      albumRemove: nothing,
      albumRename: nothing,
      personRename: nothing,
      albumCreate: async (p) => {
        const saved = AlbumCreatePayload.parse(
          parseJson(row(created.outboxId).payload ?? "{}"),
        ).operationId;
        if (!saved) throw new Error("Missing durable create identity");
        expect(p.operationId).toBe(saved);
        expect(saved).toMatch(/^[A-Za-z0-9_.:-]{20,128}$/);
        keys.push(saved);
        if (keys.length === 1) throw new Error("Response lost after commit");
        return { id: 42 };
      },
    };
    expect(
      await drainOutbox(t.db, executor, { now: () => 1000 }),
    ).toMatchObject({ replayed: 0, remaining: 1 });
    expect(
      await drainOutbox(t.db, executor, { now: () => 100000 }),
    ).toMatchObject({ replayed: 1, remaining: 0 });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(
      t.db.get(sql`SELECT id FROM user_album WHERE id=${created.tempId}`),
    ).toBeUndefined();
    expect(t.db.get(sql`SELECT id FROM user_album WHERE id=42`)).toEqual({
      id: 42,
    });
    const next = createAlbum(t.db, { title: "Next", photoIds: [] });
    expect(
      AlbumCreatePayload.parse(parseJson(row(next.outboxId).payload ?? "{}"))
        .operationId,
    ).not.toBe(keys[0]);
  },
);
