/** @jest-environment node */
import { createTestDb, type TestDb } from "../test-db";
import { timelinePage } from "../queries/timeline";
import { bindThumbnailScope } from "../connection-scope";
import { insertLocalAsset, remotePhoto, seedRemotePhotos } from "./fixtures";
import { clearThumbCache, recordThumb, removeThumb, thumbPath, warmThumbPaths } from "@/sync/thumbs";
import { computerPage, PAGE } from "@/features/timeline/computerPage";
import { createHashLookup, nextReaders } from "@/features/timeline/combine";
import { initialBrowse } from "@/features/layout/browse";

let t: TestDb;
beforeEach(() => { t = createTestDb(); });
afterEach(() => { jest.restoreAllMocks(); t.close(); });

describe.each(["taken", "added"] as const)("%s timeline", field => {
  test.each([true, false])("keeps page boundaries stable across time ties (ascending %s)", ascending => {
    const browse = { ...initialBrowse, field, ascending };
    const data = Array.from({ length: PAGE * 3 + 1 }, (_, i) =>
      remotePhoto({ timestamp: 5000 + i % 2, addedOn: 7000 - i % 3 }));
    seedRemotePhotos(t.db, data);
    const full = computerPage(t.db, browse, undefined, data.length + 1);
    let page = computerPage(t.db, browse);
    const first = page.items[0];
    for (const size of [2 * PAGE, 3 * PAGE, data.length]) {
      expect(page.cursor).not.toBeNull();
      page = computerPage(t.db, browse, page);
      expect(page.items).toHaveLength(size);
      expect(page.items[0]).toBe(first);
    }
    expect(new Set(page.items.map(item => item.key)).size).toBe(data.length);
    expect(page.items.map(item => item.key)).toEqual(full.items.map(item => item.key));
    expect(page.cursor).toBeNull();
    expect(computerPage(t.db, browse, page)).toBe(page);
  });
});

test("a new head row cannot displace the next page", () => {
  seedRemotePhotos(t.db, Array.from({ length: PAGE + 1 }, (_, i) => remotePhoto({ timestamp: 100 + i })));
  const first = computerPage(t.db, initialBrowse);
  seedRemotePhotos(t.db, [remotePhoto({ timestamp: 10000 })]);
  const next = computerPage(t.db, initialBrowse, first);
  expect(next.items.at(-1)?.timestamp).toBe(100);
  expect(new Set(next.items.map(item => item.key)).size).toBe(PAGE + 1);
});

test("requests only the limiting reader, including ties and exhausted sources", () => {
  const row = (sortTime: number | null) => ({ key: "test", photoId: null, imageHash: null,
    dominantColor: null, localUri: null, type: null, sortTime });
  expect(nextReaders(row(12), row(8), false)).toEqual({ remote: true, phone: false });
  expect(nextReaders(row(12), row(8), true)).toEqual({ remote: false, phone: true });
  expect(nextReaders(row(8), row(8), true)).toEqual({ remote: true, phone: true });
  expect(nextReaders(row(null), row(8), false)).toEqual({ remote: false, phone: true });
  expect(nextReaders(row(8), undefined, true)).toEqual({ remote: true, phone: false });
  expect(nextReaders(undefined, row(8), true)).toEqual({ remote: false, phone: true });
  expect(nextReaders(undefined, undefined, true)).toEqual({ remote: false, phone: false });
});

const record = (photoId: string, filePath: string) =>
  recordThumb(t.db, { photoId, filePath, sizeBytes: 123, now: 100 });

test("a page of thumbnail hits and misses costs one query, including a second paint", () => {
  const ids = Array.from({ length: PAGE }, (_, i) => "photo-" + i);
  record(ids[0], "file:///test.jpg");
  const all = jest.spyOn(t.db, "all");
  const get = jest.spyOn(t.db, "get");
  for (let i = 0; i < 2; i++) {
    warmThumbPaths(t.db, ids);
    expect(ids.map(id => thumbPath(t.db, id))).toEqual(ids.map((_, n) => n ? null : "file:///test.jpg"));
  }
  expect(all).toHaveBeenCalledTimes(1);
  expect(get).not.toHaveBeenCalled();
});

test("thumbnail writes, eviction, clearing and account changes invalidate cached paths", () => {
  bindThumbnailScope(t.db, "first");
  const path = () => thumbPath(t.db, "one");
  expect(path()).toBeNull();
  record("one", "old");
  expect(path()).toBe("old");
  record("one", "new");
  expect(path()).toBe("new");
  removeThumb(t.db, "one");
  expect(path()).toBeNull();
  record("one", "latest");
  expect(path()).toBe("latest");
  clearThumbCache(t.db);
  expect(path()).toBeNull();
  record("one", "again");
  expect(path()).toBe("again");
  const other = createTestDb();
  try { expect(thumbPath(other.db, "one")).toBeNull(); } finally { other.close(); }
  bindThumbnailScope(t.db, "second");
  expect(path()).toBeNull();
});

test("the path index is bounded even on a long scroll of misses", () => {
  const ids = Array.from({ length: 600 }, (_, i) => String(i));
  warmThumbPaths(t.db, ids);
  warmThumbPaths(t.db, ["600"]);
  const get = jest.spyOn(t.db, "get");
  expect(thumbPath(t.db, "599")).toBeNull();
  expect(get).not.toHaveBeenCalled();
  expect(thumbPath(t.db, "0")).toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
});

test("lookup reuses unchanged device objects but drops stale matches and rechecks a new index", () => {
  insertLocalAsset(t.db, { id: "a", hash: "verified", createdAt: 42 });
  const item = { key: "device-a", photoId: null, imageHash: null, type: "image", dominantColor: null,
    localUri: "ph://a", day: "", fileName: "a", revision: "42-42-100-100" };
  const lookup = createHashLookup(t.db);
  const all = jest.spyOn(t.db, "all");
  expect(lookup([item]).get(item.key)).toBe("verified");
  expect(lookup([]).size).toBe(0);
  expect(lookup([item]).size).toBe(1);
  expect(all).toHaveBeenCalledTimes(1);
  expect(lookup([{ ...item, revision: "42-44-100-100" }]).size).toBe(0);
  expect(lookup([{ ...item, localUri: "ph://other" }]).size).toBe(0);
  t.sqlite.exec("DELETE FROM local_asset");
  expect(createHashLookup(t.db)([item]).size).toBe(0);
});

test("paging a thousand photos reads only new rows instead of the full prefix each time", () => {
  seedRemotePhotos(t.db, Array.from({ length: 1000 }, (_, i) => remotePhoto({ timestamp: i + 1 })));
  const all = jest.spyOn(t.db, "all");
  function resultSizes() {
    return all.mock.results.map(({ value }: { value: unknown }) => {
      if (!Array.isArray(value)) throw new Error("Expected a row set");
      return value.length;
    });
  }
  // The previous implementation extended the LIMIT from the head of the same mirror.
  for (let limit = PAGE; limit < 1000 + PAGE; limit += PAGE) {
    timelinePage(t.db, { limit, browse: initialBrowse, computerOnly: true });
  }
  expect(resultSizes()).toEqual([120, 240, 360, 480, 600, 720, 840, 960, 1000]);
  all.mockClear();
  let page = computerPage(t.db, initialBrowse);
  for (let i = 1; page.cursor && i < 10; i++) page = computerPage(t.db, initialBrowse, page);
  expect(page.cursor).toBeNull();
  expect(page.items).toHaveLength(1000);
  // The second read per page is the batched lookup of (here absent) thumbnail paths.
  expect(resultSizes()).toEqual([120, 120, 120, 120, 120, 120, 120, 120, 40].flatMap(n => [n, 0]));
});
