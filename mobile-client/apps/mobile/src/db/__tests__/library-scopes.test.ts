import type { DeviceItem } from "@/features/local/useDeviceGallery";
import { combine, verifiedHashes } from "@/features/timeline/combine";
import { createTestDb } from "../test-db";
import { timelinePage } from "../queries/timeline";
import { insertLocalAlbum, insertLocalAsset, remotePhoto, seedRemotePhotos } from "./fixtures";

const phone = (id: string, time: number): DeviceItem => ({
  key: "device-" + id, photoId: null, localUri: "ph://" + id, revision: [time, time, 100, 100].join("-"),
  type: "image", imageHash: null, dominantColor: null, fileName: "same.jpg", day: "", timestamp: time,
});
const computer = (id: string, time: number) => ({
  key: id, photoId: id, imageHash: "hash-" + id, localUri: null, timestamp: time,
  type: "image", dominantColor: null, fileName: "same.jpg", day: "",
});

test("computer scope excludes even backup-selected local rows and honors both sort directions", () => {
  const t = createTestDb();
  try {
    insertLocalAsset(t.db, { id: "1" });
    insertLocalAlbum(t.db, { id: "camera", backupSelection: 1, assetIds: ["1"] });
    seedRemotePhotos(t.db, [remotePhoto({ id: "a", timestamp: 8 }), remotePhoto({ id: "b", timestamp: 16 })]);
    expect(timelinePage(t.db, { limit: 5 }).rows).toHaveLength(3);
    for (const ascending of [true, false]) {
      const page = timelinePage(t.db, { computerOnly: true, limit: 5, browse: { field: "taken", ascending, filter: "all" } });
      expect(page.rows.map(r => r.remote_id)).toEqual(ascending ? ["a","b"] : ["b","a"]);
    }
  } finally { t.close(); }
});

test("only current OS grants and matching revisions enable deduplication and local playback", () => {
  const t = createTestDb();
  try {
    for (const id of ["a","b","c","d"]) insertLocalAsset(t.db, { id, createdAt: 5, hash: "hash-" + id });
    const local = [phone("a", 5), phone("b", 9), { ...phone("c", 5), localUri: "ph://replaced" }];
    const hashes = verifiedHashes(t.db, local);
    expect([...hashes]).toEqual([["device-a", "hash-a"]]);
    const merged = combine([computer("a", 5), computer("b", 9)], local, hashes);
    expect(merged).toHaveLength(4);
    expect(merged[0]).toMatchObject({ photoId: "a", localUri: "ph://a", imageHash: "hash-a" });
    expect(merged[1].localUri).toBeNull();
    expect(merged[2].imageHash).toBeNull();
  } finally { t.close(); }
});

test("only publish a sorted prefix until both readers can advance past the next boundary", () => {
  for (const ascending of [true,false]) {
    const a = [computer("a",1),computer("b",6)];
    const b = [phone("1",2),phone("2",3),phone("3",4),phone("4",5)];
    if (!ascending) { a.reverse(); b.reverse(); }
    const partial = combine(a, b.slice(0,2), new Map(), { ascending, phoneMore: true, remoteMore: false });
    const full = combine(a, b, new Map(), { ascending, phoneMore: false, remoteMore: false });
    expect(partial.map(i => i.timestamp)).toEqual(ascending ? [1,2,3] : [6,5,4]);
    expect(full.slice(0,3)).toEqual(partial);
    expect(full).toHaveLength(6);
  }
});
test("added order uses the addition clock and unknown dates stay at the end", () => {
  const merged = combine([{ ...computer("1", 1), sortTime: 8 }], [phone("2", 3), { ...phone("3", 5), timestamp: null }],
    new Map(), { ascending: false, phoneMore: false, remoteMore: false });
  expect(merged.map(i => i.key)).toEqual(["1","device-2","device-3"]);
});
