/** @jest-environment node */
import { sql } from "drizzle-orm";
import { initialBrowse, parseBrowse, browseKey, browseRows } from "@/features/layout/browse";
import { createTestDb, type TestDb } from "../test-db";
import { bucketDayFromMs } from "../time";
import { timelinePage, timelineCursorFor, timelineRowKey, explainMergedTimelinePage } from "../queries/timeline";
import { insertLocalAlbum, insertLocalAsset, remotePhoto, seedRemotePhotos } from "./fixtures";

let t: TestDb;
const day = (n: number) => Date.UTC(2025, 0, n, 12);
const added = parseBrowse("added.desc.all");
beforeEach(() => {
  t = createTestDb();
  seedRemotePhotos(t.db, [
    remotePhoto({ id: "a", timestamp: day(4), addedOn: day(2) }),
    remotePhoto({ id: "b", timestamp: day(1), addedOn: day(3), type: "video", isFavorite: true }),
    remotePhoto({ id: "c", timestamp: null, addedOn: day(3) }),
    remotePhoto({ id: "d", timestamp: day(5), addedOn: day(6), hidden: true }),
    remotePhoto({ id: "e", timestamp: day(6), addedOn: day(7), inTrashcan: true }),
    remotePhoto({ id: "f", timestamp: day(7), addedOn: day(8), removed: true }),
  ]);
});
afterEach(() => t.close());

it.each([false, true])("pages in both directions over duplicate dates, merged=%s", merged => {
  if (merged) {
    insertLocalAsset(t.db, { id: "local", createdAt: day(2) });
    insertLocalAsset(t.db, { id: "duplicate", hash: "hash-c" });
    insertLocalAlbum(t.db, { id: "roll", backupSelection: 1, assetIds: ["local", "duplicate"] });
    t.db.run(sql`UPDATE local_asset SET added_at=${day(9)} WHERE id='local'`);
  }
  for (const ascending of [false, true]) {
    const browse = { ...added, ascending };
    const expected = merged ? ["local", "c", "b", "a"] : ["c", "b", "a"];
    if (ascending) expected.reverse();
    const first = timelinePage(t.db, { limit: 2, browse });
    const second = timelinePage(t.db, { limit: 2, browse, cursor: first.nextCursor });
    expect([...first.rows, ...second.rows].map(timelineRowKey)).toEqual(expected);
    const anchor = timelineCursorFor(t.db, expected[2], browse);
    const previous = timelinePage(t.db, { limit: 2, browse, direction: "newer", cursor: anchor });
    expect(previous.rows.map(timelineRowKey)).toEqual(expected.slice(0, 2));
    const current = timelinePage(t.db, { limit: 2, browse, cursor: anchor, inclusive: true });
    expect(current.rows.map(timelineRowKey)).toEqual(expected.slice(2));
  }
  const plan = explainMergedTimelinePage(t.db, { limit: 20, browse: added }).map(r => r.detail).join(" ");
  expect(plan).toContain("idx_remote_photo_added");
  expect(plan).toContain("idx_local_asset_added");
});

it("keeps capture metadata intact under date-added headings and filters before LIMIT", () => {
  const rows = (value: string, limit = 20) => timelinePage(t.db, { limit, browse: parseBrowse(value) }).rows;
  expect(rows("taken.asc.all").map(timelineRowKey)).toEqual(["b", "a"]);
  expect(rows("taken.desc.all").map(timelineRowKey)).toEqual(["a", "b"]);
  expect(rows("added.desc.image").map(timelineRowKey)).toEqual(["c", "a"]);
  expect(rows("added.desc.favorite", 1).map(timelineRowKey)).toEqual(["b"]);
  expect(rows("added.desc.video")[0]).toMatchObject({ timestamp: day(1), bucket_day: bucketDayFromMs(day(3)) });
  expect(rows("added.desc.all")[0].timestamp).toBeNull();
  expect(parseBrowse("added.asc.all.extra")).toEqual(initialBrowse);
  expect(parseBrowse(browseKey(added))).toEqual(added);
});

it("keeps album order available, placing unknown dates last when explicitly sorted", () => {
  const rows = [null, 3, 1].map((timestamp, added_on) => ({ timestamp, added_on, is_favorite: 0, type: "image" }));
  expect(browseRows(rows, initialBrowse, true)).toEqual(rows);
  expect(browseRows(rows, parseBrowse("taken.asc.all")).map(r => r.timestamp)).toEqual([1, 3, null]);
  expect(browseRows(rows, added).map(r => r.added_on)).toEqual([2, 1, 0]);
});
