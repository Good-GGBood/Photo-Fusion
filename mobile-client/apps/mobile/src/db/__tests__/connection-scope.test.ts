import { sql } from "drizzle-orm";
import { createTestDb } from "../test-db";
import { bindThumbnailScope, connectionKey, databaseForConnection } from "../connection-scope";
import { getMeta } from "../queries/app-meta";
import { enqueueOutbox } from "@/mutations/outbox";

describe("per-connection phone databases", () => {
  it("isolates physical thumbnail paths and discards legacy shared pointers once without changing durable edits", () => {
    const a = createTestDb(), b = createTestDb();
    try {
      a.db.run(sql`INSERT INTO thumb_cache VALUES ('same-photo','file:///shared/same-photo.jpg',10,1)`);
      enqueueOutbox(a.db, "caption", { imageHash: "old", caption: "retained" });
      const first = bindThumbnailScope(a.db, connectionKey("http://one", 2));
      const second = bindThumbnailScope(b.db, connectionKey("http://two", 2));
      expect(first).not.toBe(second); expect(a.db.all(sql`SELECT * FROM thumb_cache`)).toHaveLength(0);
      expect(a.db.all(sql`SELECT * FROM outbox`)).toHaveLength(1);
      a.db.run(sql`INSERT INTO thumb_cache VALUES ('same-photo','file:///isolated/one/photo.jpg',10,1)`);
      expect(bindThumbnailScope(a.db, connectionKey("http://one", 2))).toBe(first);
      expect(a.db.all(sql`SELECT * FROM thumb_cache`)).toHaveLength(1);
    } finally { a.close(); b.close(); }
  });
  it("canonicalizes origin and account, rejects ambiguous addresses and separates equal account ids on different computers", () => {
    expect(connectionKey("http://ONE:80/", 2)).toBe(connectionKey("http://one", 2));
    expect(connectionKey("http://one", 2)).not.toBe(connectionKey("http://two", 2));
    expect(connectionKey("http://one", 2)).not.toBe(connectionKey("http://one", 3));
    for (const server of ["file:///one", "http://user:pass@one", "http://one?auth=x"]) expect(() => connectionKey(server, 2)).toThrow();
    expect(() => connectionKey("http://one", null)).toThrow();
  });
  it("keeps legacy durable edits, re-seeds its mirror once and preserves its mapping when accounts switch", () => {
    const t = createTestDb();
    try {
      t.db.run(sql`INSERT INTO user_album(id,title,photo_count) VALUES (1,'old snapshot',0)`);
      enqueueOutbox(t.db, "caption", { imageHash: "old", caption: "retained" });
      const a = connectionKey("http://one", 2), b = connectionKey("http://two", 2), c = connectionKey("http://one", 3);
      expect(databaseForConnection(t.db, a)).toBe("librephotos.db");
      expect(t.db.all(sql`SELECT * FROM user_album`)).toHaveLength(0); expect(t.db.all(sql`SELECT * FROM outbox`)).toHaveLength(1);
      t.db.run(sql`INSERT INTO user_album(id,title,photo_count) VALUES (2,'new snapshot',0)`);
      const other = databaseForConnection(t.db, b); expect(other).toMatch(/^fusion-[a-f0-9]{64}\.db$/);
      expect(databaseForConnection(t.db, c)).not.toBe(other); expect(databaseForConnection(t.db, b)).toBe(other);
      expect(databaseForConnection(t.db, a)).toBe("librephotos.db"); expect(t.db.all(sql`SELECT * FROM user_album`)).toHaveLength(1);
      expect(getMeta(t.db, "fusion_primary_connection")).toBe(a);
    } finally { t.close(); }
  });
});
