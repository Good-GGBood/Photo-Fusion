/** @jest-environment node */
import { sql } from "drizzle-orm";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { createTestDb, type TestDb } from "@/db/test-db";
import { schema } from "@/db/schema";
import { MIGRATION_STATEMENTS } from "@/db/migrations-sql";
import { syncDeviceMedia } from "../media-sync";
import { FakeMedia, asset } from "./fake-media";

describe("bounded camera-roll reconciliation", () => {
  let t: TestDb;
  beforeEach(() => { t = createTestDb(); });
  afterEach(() => t.close());

  async function drain(media: FakeMedia, budget: number): Promise<boolean> {
    for (let pass = 0; pass < 30; pass++) {
      const result = await syncDeviceMedia(t.db, media, {
        now: 10_000 + pass, maxAssetsPerRun: budget, yield: async () => {},
      });
      expect(result.scanned).toBeLessThanOrEqual(budget);
      if (result.complete) return true;
    }
    return false;
  }

  it("finishes across small batches when several assets share a timestamp", async () => {
    const media = new FakeMedia();
    media.setAlbum("camera", "Camera", Array.from({ length: 7 }, (_, n) =>
      asset(`same-${n}`, { creationTime: 100 })));
    expect(await drain(media, 2)).toBe(true);
    expect(t.db.get(sql`SELECT COUNT(*) AS n FROM local_asset`)).toEqual({ n: 7 });
    expect(t.db.get(sql`SELECT COUNT(*) AS n FROM local_album_asset WHERE album_id = 'camera'`)).toEqual({ n: 7 });
  });

  it("resumes a full diff and removes only genuinely missing assets after completion", async () => {
    const media = new FakeMedia();
    const initial = Array.from({ length: 7 }, (_, n) =>
      asset(`asset-${n}`, { creationTime: n + 1 }));
    media.setAlbum("camera", "Camera", initial);
    await syncDeviceMedia(t.db, media, { yield: async () => {} });
    media.setAlbum("camera", "Camera", initial.filter(a => a.id !== "asset-3"));
    const partial = await syncDeviceMedia(t.db, media, {
      maxAssetsPerRun: 2, yield: async () => {},
    });
    expect(partial.complete).toBe(false);
    expect(t.db.get(sql`SELECT id FROM local_asset WHERE id = 'asset-3'`)).toEqual({ id: "asset-3" });
    expect(await drain(media, 2)).toBe(true);
    expect(t.db.get(sql`SELECT COUNT(*) AS n FROM local_asset`)).toEqual({ n: 6 });
    expect(t.db.get(sql`SELECT id FROM local_asset WHERE id = 'asset-3'`)).toBeUndefined();
  });

  it("continues from the committed page after the database is closed and reopened", async () => {
    const media = new FakeMedia();
    media.setAlbum("camera", "Camera", Array.from({ length: 7 }, (_, n) =>
      asset(`restart-${n}`, { creationTime: 100 })));
    await syncDeviceMedia(t.db, media, { maxAssetsPerRun: 2, yield: async () => {} });
    const persisted = t.sqlite.serialize();
    t.close();
    const sqlite = new Database(persisted);
    t = { sqlite, db: drizzle(sqlite, { schema }), close: () => sqlite.close() };
    expect(await drain(media, 2)).toBe(true);
    expect(t.db.get(sql`SELECT COUNT(*) AS n FROM local_asset`)).toEqual({ n: 7 });
  });

  it("retains live membership if a resumed offset skips a provider asset", async () => {
    const media = new FakeMedia();
    const initial = Array.from({ length: 7 }, (_, n) =>
      asset(`offset-${n}`, { creationTime: n + 1 }));
    media.setAlbum("camera", "Camera", initial);
    await syncDeviceMedia(t.db, media, { yield: async () => {} });
    media.setAlbum("camera", "Camera", initial.slice(1));
    await syncDeviceMedia(t.db, media, { maxAssetsPerRun: 2, yield: async () => {} });

    const original = media.getAssets.bind(media);
    const skipped = jest.spyOn(media, "getAssets").mockImplementation(query =>
      original(query.after == null ? query : { ...query, after: String(Number(query.after) + 1) })
    );
    await expect(syncDeviceMedia(t.db, media, { yield: async () => {} }))
      .rejects.toThrow("Media library changed during scanning");
    expect(t.db.get(sql`SELECT COUNT(*) AS n FROM local_album_asset WHERE album_id = '__library__'`))
      .toEqual({ n: 7 });
    skipped.mockRestore();
    expect(await drain(media, 2)).toBe(true);
    expect(t.db.get(sql`SELECT COUNT(*) AS n FROM local_asset`)).toEqual({ n: 6 });
  });

  it("finishes 26 overlapping albums without re-enumerating completed albums", async () => {
    const media = new FakeMedia();
    for (let n = 0; n < 26; n++) media.setAlbum(`album-${n}`, `Album ${n}`, [asset("shared")]);
    expect(await drain(media, 2)).toBe(true);
    expect(t.db.get(sql`SELECT COUNT(*) AS n FROM local_album_asset`)).toEqual({ n: 27 });
    expect(media.queries.filter(q => q.albumId == null && q.ascending === true)).toHaveLength(1);
  });

  it("upgrades an existing mirror without resetting hashes, selection or membership", () => {
    const legacy = new Database(":memory:");
    try {
      for (const statement of MIGRATION_STATEMENTS.filter(s => !s.includes("scan_generation"))) legacy.exec(statement);
      legacy.exec(`INSERT INTO local_asset (id, hash) VALUES ('kept', 'kept-hash');
        INSERT INTO local_album (id, backup_selection) VALUES ('camera', 1);
        INSERT INTO local_album_asset (album_id, asset_id) VALUES ('camera', 'kept');`);
      for (const statement of MIGRATION_STATEMENTS.filter(s => s.includes("scan_generation"))) legacy.exec(statement);
      expect(legacy.prepare(`SELECT a.hash, l.backup_selection, la.scan_generation
        FROM local_asset a JOIN local_album_asset la ON la.asset_id = a.id
        JOIN local_album l ON l.id = la.album_id`).get()).toEqual({
        hash: "kept-hash", backup_selection: 1, scan_generation: null,
      });
    } finally { legacy.close(); }
  });
});
