/** @jest-environment node */
import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "@/db/test-db";
import { setMeta } from "@/db/queries/app-meta";
import {
  cachedAccountPermissions,
  rememberAccountPermissions,
} from "./accountPermissions";
import {
  addPhotosToAlbum,
  removePhotosFromAlbum,
  renameAlbum,
} from "@/mutations/actions";
import { applyUserAlbumsPage } from "@/sync/remote/applier";
import { userAlbumItem } from "@/sync/__tests__/fake-source";

let t: TestDb;
beforeEach(() => {
  t = createTestDb();
});
afterEach(() => t.close());
it("keeps capabilities scoped and validated without carrying credentials", () => {
  const scope = JSON.stringify(["https://computer.local", 1]);
  expect(cachedAccountPermissions(t.db, scope).edit).toBe(false);
  rememberAccountPermissions(
    t.db,
    scope,
    { upload: false, edit: true, delete: false, share: true },
    "7",
  );
  expect(cachedAccountPermissions(t.db, scope)).toEqual({
    upload: false,
    edit: true,
    delete: false,
    share: true,
  });
  expect(
    cachedAccountPermissions(t.db, JSON.stringify(["https://other.local", 1]))
      .share,
  ).toBe(false);
  expect(
    cachedAccountPermissions(
      t.db,
      JSON.stringify(["https://computer.local", 2]),
    ).edit,
  ).toBe(false);
  setMeta(
    t.db,
    "fusion_account_permissions",
    JSON.stringify({ scope, permissions: { edit: "true" } }),
  );
  expect(cachedAccountPermissions(t.db, scope).edit).toBe(false);
});
it("protects pre-upgrade unknown albums and rejects all locked membership/name mutations atomically", () => {
  t.db.run(sql`INSERT INTO user_album(id,title) VALUES(1,'Desktop root')`);
  expect(t.db.get(sql`SELECT locked FROM user_album WHERE id=1`)).toEqual({
    locked: 1,
  });
  expect(() =>
    renameAlbum(t.db, { albumId: 1, title: "Must not change" }),
  ).toThrow("album_locked");
  const args = {
    albumId: 1,
    title: "Desktop root",
    photoIds: ["one"],
    imageHashes: ["hash"],
  };
  expect(() => addPhotosToAlbum(t.db, args)).toThrow("album_locked");
  expect(() => removePhotosFromAlbum(t.db, args)).toThrow("album_locked");
  expect(t.db.all(sql`SELECT * FROM outbox`)).toEqual([]);
  expect(t.db.all(sql`SELECT * FROM user_album_photo`)).toEqual([]);
  expect(t.db.get(sql`SELECT title FROM user_album WHERE id=1`)).toEqual({
    title: "Desktop root",
  });
});
it("stores delta locks and keeps older unsent intent without overlaying a newly locked server album", () => {
  const env = {
    v: 1 as const,
    items: [userAlbumItem(1, { title: "Editable", locked: false })],
    tombstones: [],
    next_cursor: "one",
    server_time: "2026-10-26T00:00:00Z",
  };
  applyUserAlbumsPage(t.db, env, 1);
  renameAlbum(t.db, { albumId: 1, title: "Offline rename" });
  applyUserAlbumsPage(
    t.db,
    {
      ...env,
      items: [userAlbumItem(1, { title: "Managed by desktop", locked: true })],
      next_cursor: "two",
    },
    2,
  );
  expect(t.db.get(sql`SELECT title,locked FROM user_album WHERE id=1`)).toEqual(
    { title: "Managed by desktop", locked: 1 },
  );
  expect(t.db.get(sql`SELECT count(*) AS c FROM outbox`)).toEqual({ c: 1 });
  expect(() =>
    renameAlbum(t.db, { albumId: 1, title: "Another rename" }),
  ).toThrow("album_locked");
});
