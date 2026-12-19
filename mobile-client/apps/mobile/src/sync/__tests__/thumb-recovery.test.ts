/** @jest-environment node */
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { setMeta } from "@/db/queries/app-meta";
import { getThumb } from "../thumbs";
import { prefetchNewThumbs } from "../thumb-prefetch";
import { NetworkTimeoutError, NetworkTransportError } from "../network-requests";
import { thumbCounts } from "../jobs/status";

const mockDownload = jest.fn<Promise<{ status: number }>, []>();
const mockCancel = jest.fn(async () => {});
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  getInfoAsync: async () => ({ exists: true, size: 80 }),
  deleteAsync: async () => {},
  createDownloadResumable: () => ({ downloadAsync: mockDownload, cancelAsync: mockCancel }),
}));

const args = { serverAddress: "https://test.local", accessToken: "test", limit: 2 };
let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  setMeta(t.db, "fusion_thumb_scope", "a".repeat(64));
  seedRemotePhotos(t.db, ["a", "b", "c", "d"].map((id) => remotePhoto({ id, timestamp: 1000 })));
  mockDownload.mockReset().mockResolvedValue({ status: 200 });
  mockCancel.mockClear();
});
afterEach(() => {
  jest.useRealTimers();
  t.close();
});

it("stops at one timeout and leaves the batch retryable", async () => {
  jest.useFakeTimers();
  mockDownload.mockImplementationOnce(() => new Promise(() => {}));
  const attempt = expect(prefetchNewThumbs(t.db, args)).rejects.toBeInstanceOf(NetworkTimeoutError);
  await jest.advanceTimersByTimeAsync(12_001);
  await attempt;
  expect(mockDownload).toHaveBeenCalledTimes(1);
  expect(mockCancel).toHaveBeenCalledTimes(1);
  expect(thumbCounts(t.db).cached).toBe(0);
});

it("resumes after native socket loss without re-downloading completed rows", async () => {
  mockDownload.mockResolvedValueOnce({ status: 200 }).mockRejectedValueOnce(new Error("java.net.SocketException"));
  await expect(prefetchNewThumbs(t.db, args)).rejects.toBeInstanceOf(NetworkTransportError);
  expect(getThumb(t.db, "d")).toBeTruthy();
  const page = await prefetchNewThumbs(t.db, args);
  expect(page.fetched).toBe(2);
  expect(await prefetchNewThumbs(t.db, { ...args, after: page.next })).toEqual({ fetched: 1 });
  expect(thumbCounts(t.db)).toEqual({ cached: 4, total: 4 });
  expect(mockDownload).toHaveBeenCalledTimes(5);
});

it("a missing thumbnail cannot strand the rest of a same-time page", async () => {
  mockDownload.mockResolvedValueOnce({ status: 404 });
  const page = await prefetchNewThumbs(t.db, args);
  expect(page).toEqual({ fetched: 1, next: { id: "c", timestamp: 1000 } });
  expect(await prefetchNewThumbs(t.db, { ...args, after: page.next })).toEqual({ fetched: 2 });
  expect(getThumb(t.db, "d")).toBeNull();
  expect(thumbCounts(t.db).cached).toBe(3);
});

it("refreshes once after 401 and stops if access is still denied", async () => {
  const refreshAccess = jest.fn(async () => "renewed");
  mockDownload.mockResolvedValueOnce({ status: 401 });
  expect((await prefetchNewThumbs(t.db, { ...args, refreshAccess })).fetched).toBe(2);
  expect(refreshAccess).toHaveBeenCalledTimes(1);
  mockDownload.mockResolvedValue({ status: 401 });
  await expect(prefetchNewThumbs(t.db, { ...args, refreshAccess })).rejects.toThrow("authorization expired");
  expect(refreshAccess).toHaveBeenCalledTimes(2);
  expect(thumbCounts(t.db).cached).toBe(2);
});

it("keeps storage failures out of the network backoff path", async () => {
  mockDownload.mockRejectedValueOnce(new Error("No space left on device"));
  await expect(prefetchNewThumbs(t.db, args)).rejects.toThrow("No space left on device");
  expect(mockDownload).toHaveBeenCalledTimes(1);
});
