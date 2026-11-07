import { act, renderHook, waitFor } from "@testing-library/react-native";
import { ApiError } from "@librephotos/api-client";
import { z } from "zod";
import { useSmartFeed } from "./useSmartFeed";
import { readSmartCache, writeSmartCache, forgetSmartCache, smartCacheKey } from "./cache";
import { createTestDb } from "@/db/test-db";
import { setMeta } from "@/db/queries/app-meta";

let mockOnline = true;
jest.mock("@/hooks/use-online-status", () => ({ useOnlineStatus: () => mockOnline }));
type Page = { results: { id: number }[]; next_cursor: string | null; evaluated_at: number; count: number };
const page = (ids: number[], cursor: string | null = null, time = 10): Page => ({ results: ids.map(id => ({ id })), next_cursor: cursor, evaluated_at: time, count: 4 });
const count = (value: Page) => value.count;
const schema = z.object({ results: z.array(z.object({ id: z.number() })), next_cursor: z.string().nullable(), evaluated_at: z.number(), count: z.number() });

describe("scoped saved smart results", () => {
  it("uses the computer, account and album identity; bounds saved pages and removes all live cursors", () => {
    const t = createTestDb();
    try {
      const a = smartCacheKey({ apiRoot: "http://one/api", ownerId: 1 }, 7), b = smartCacheKey({ apiRoot: "http://two/api", ownerId: 1 }, 7), c = smartCacheKey({ apiRoot: "http://one/api", ownerId: 2 }, 7);
      writeSmartCache(t.db, a, [page([1], "secret-a"), page([2], "secret-b"), page([3])], 2);
      const saved = readSmartCache(t.db, a, schema, 2);
      expect(saved?.pages).toHaveLength(2); expect(saved?.pages.every(value => value.next_cursor === null)).toBe(true);
      expect(readSmartCache(t.db, b, schema, 2)).toBeNull(); expect(readSmartCache(t.db, c, schema, 2)).toBeNull();
      writeSmartCache(t.db, b, [page([3])], 2); forgetSmartCache(t.db, a);
      expect(readSmartCache(t.db, a, schema, 2)).toBeNull(); expect(readSmartCache(t.db, b, schema, 2)?.pages[0].results).toEqual([{ id: 3 }]);
    } finally { t.close(); }
  });
  it("rejects corrupt, incorrectly shaped and excessive saved data", () => {
    const t = createTestDb();
    try {
      for (const value of ["broken", JSON.stringify({ at: 1, pages: [{}] }), JSON.stringify({ at: 1, pages: [page([1]), page([2])] })]) {
        setMeta(t.db, "smart-test", value); expect(readSmartCache(t.db, "smart-test", schema, 1)).toBeNull();
      }
    } finally { t.close(); }
  });
});
describe("focused live smart pagination", () => {
  beforeEach(() => { mockOnline = true; });
  function options(load: (cursor: string | null, signal: AbortSignal) => Promise<Page>, read = (): { at: number; pages: Page[] } | null => null) {
    return { load, read, write: jest.fn(() => 20), forget: jest.fn() };
  }
  it("loads once, ignores concurrent end-of-list calls, appends consistent pages and refreshes from the beginning", async () => {
    let resolve: (value: Page) => void = () => {};
    const load = jest.fn(async (cursor: string | null) => cursor ? new Promise<Page>(done => { resolve = done; }) : page([1, 2], "next"));
    const o = options(load), h = renderHook(() => useSmartFeed("one", o.load, o.read, o.write, o.forget, count));
    await waitFor(() => expect(h.result.current.items).toHaveLength(2));
    act(() => { h.result.current.more(); h.result.current.more(); });
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => { resolve(page([3, 4])); });
    expect(h.result.current.items.map(v => v.id)).toEqual([1, 2, 3, 4]); expect(h.result.current.canMore).toBe(false);
    act(() => h.result.current.refresh()); await waitFor(() => expect(h.result.current.items).toHaveLength(2));
    expect(load.mock.calls.at(-1)?.[0]).toBeNull(); h.unmount();
  });
  it("retains old results on a changed snapshot and requires a refresh before further paging", async () => {
    const load = jest.fn(async (cursor: string | null) => { if (cursor) throw new ApiError(409, "/smart", "changed"); return page([1, 2], "next"); });
    const o = options(load), h = renderHook(() => useSmartFeed("one", o.load, o.read, o.write, o.forget, count));
    await waitFor(() => expect(h.result.current.items).toHaveLength(2)); act(() => h.result.current.more());
    await waitFor(() => expect(h.result.current.stale).toBe(true)); expect(h.result.current.error).toBe("fusion.smart.changed");
    expect(h.result.current.items).toHaveLength(2); expect(h.result.current.canMore).toBe(false);
    act(() => h.result.current.more()); expect(load).toHaveBeenCalledTimes(2); h.unmount();
  });
  it.each(["duplicates", "time", "count"])("rejects mixed %s pages without displaying them", async problem => {
    const load = async (cursor: string | null): Promise<Page> => cursor ? { ...page(problem === "duplicates" ? [2, 3] : [3, 4], null, problem === "time" ? 11 : 10), count: problem === "count" ? 5 : 4 } : page([1, 2], "next");
    const o = options(load), h = renderHook(() => useSmartFeed("one", o.load, o.read, o.write, o.forget, count));
    await waitFor(() => expect(h.result.current.items).toHaveLength(2)); act(() => h.result.current.more());
    await waitFor(() => expect(h.result.current.stale).toBe(true)); expect(h.result.current.items.map(v => v.id)).toEqual([1, 2]); h.unmount();
  });
  it("clears denied saved results rather than displaying them as an empty successful album", async () => {
    const o = options(async () => { throw new ApiError(403, "/smart", "denied"); }, () => ({ at: 1, pages: [page([9])] }));
    const h = renderHook(() => useSmartFeed("one", o.load, o.read, o.write, o.forget, count));
    await waitFor(() => expect(o.forget).toHaveBeenCalledTimes(1)); expect(h.result.current.items).toEqual([]); expect(h.result.current.error).toBe("fusion.smart.missing"); h.unmount();
  });
  it("uses the offline cache without requests, then replaces it with fresh mockOnline results", async () => {
    mockOnline = false; const load = jest.fn(async () => page([1, 2], "next"));
    const o = options(load, () => ({ at: 1, pages: [page([9])] }));
    const h = renderHook(() => useSmartFeed("one", o.load, o.read, o.write, o.forget, count));
    expect(h.result.current.cached).toBe(true); expect(h.result.current.items[0].id).toBe(9); expect(load).not.toHaveBeenCalled();
    mockOnline = true; h.rerender({}); await waitFor(() => expect(h.result.current.items[0].id).toBe(1)); expect(h.result.current.cached).toBe(false); h.unmount();
  });
  it("aborts old work and never displays a late reply after the connection key changes", async () => {
    let finish: (value: Page) => void = () => {}; let oldSignal: AbortSignal | undefined;
    const old = options((_cursor, signal) => { oldSignal = signal; return new Promise(done => { finish = done; }); });
    const fresh = options(async () => page([7]));
    const h = renderHook(({ key, source }: { key: string; source: ReturnType<typeof options> }) => useSmartFeed(key, source.load, source.read, source.write, source.forget, count), { initialProps: { key: "one", source: old } });
    h.rerender({ key: "two", source: fresh }); await waitFor(() => expect(h.result.current.items[0].id).toBe(7));
    await act(async () => { finish(page([9])); }); expect(oldSignal?.aborted).toBe(true); expect(h.result.current.items[0].id).toBe(7); expect(old.write).not.toHaveBeenCalled(); h.unmount();
  });
});


