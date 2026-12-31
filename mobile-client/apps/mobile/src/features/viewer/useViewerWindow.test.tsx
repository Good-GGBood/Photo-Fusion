import type { ReactNode } from "react";
import { act, cleanupAsync, renderHook } from "@testing-library/react-native";
import { DbProvider } from "@/db/provider";
import { createTestDb, type TestDb } from "@/db/test-db";
import { insertLocalAlbum, insertLocalAsset, remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import type { ViewerSlide } from "@/db/queries/detail";
import * as timeline from "@/db/queries/timeline";
import { useViewerWindow } from "./useViewerWindow";
import { createComputerWindow, createViewerContext, clearViewerContexts } from "./context";
import { computerPage } from "@/features/timeline/computerPage";
import { browseKey, initialBrowse } from "@/features/layout/browse";

/**
 * The pager context used to be `timelinePage(db, { limit: 500 })` on mount: the
 * whole merged timeline query, synchronously, before the tapped photo could be
 * painted, and re-run on every database commit. These tests pin the shape that
 * replaced it — a bounded window anchored on the tapped photo that still reaches
 * both ends of the timeline.
 */

const DAY = 86_400_000;
const N = 200;

function renderWindow(db: TestDb["db"], args: { id: string; seed?: ViewerSlide | null; context?: string; windowToken?: string; browseKey?: string; deferInitialFrame?: boolean }) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <DbProvider db={db} subscribe={() => () => {}}>
      {children}
    </DbProvider>
  );
  const view = renderHook(
    ({ currentIndex }: { currentIndex: number }) =>
      useViewerWindow({ id: args.id, seed: args.seed ?? null, currentIndex, context: args.context,
        computerOnly: !!args.windowToken, windowToken: args.windowToken, browseKey: args.browseKey }),
    { wrapper, initialProps: { currentIndex: 0 } }
  );
  const frame = () => act(() => jest.advanceTimersByTime(20));
  if (!args.deferInitialFrame) frame();
  const rerender = (props: { currentIndex: number }) => { view.rerender(props); frame(); };
  /**
   * What `PhotoViewerScreen` does whenever the window re-anchors: scroll the
   * pager to the new index, report it back, and acknowledge the restore. The
   * window will not grow until it has heard this, because until then the index
   * it is given describes the previous window.
   */
  const settle = (index?: number) => {
    const target = index ?? view.result.current.restoreIndex ?? 0;
    // Order matters, and matches the screen's layout effect: the pager reports
    // its new index first, and only then acknowledges the restore.
    view.rerender({ currentIndex: target });
    act(() => view.result.current.restored());
    frame();
  };
  return { ...view, rerender, settle };
}

describe("useViewerWindow", () => {
  let t: TestDb;
  /** p000 is the oldest, p199 the newest. */
  const id = (i: number) => `p${String(i).padStart(3, "0")}`;

  beforeEach(() => {
    jest.useFakeTimers();
    clearViewerContexts();
    t = createTestDb();
    seedRemotePhotos(
      t.db,
      Array.from({ length: N }, (_, i) =>
        remotePhoto({ id: id(i), imageHash: `h${i}`, timestamp: Date.UTC(2024, 0, 1) + i * DAY })
      )
    );
  });
  afterEach(async () => { await cleanupAsync(); t.close(); jest.useRealTimers(); jest.restoreAllMocks(); });

  it("paints one photo before querying its bounded window on the next frame", () => {
    const { result } = renderWindow(t.db, { id: id(100), deferInitialFrame: true });
    expect(result.current.slides.map(s => s.key)).toEqual([id(100)]);
    expect(result.current.restoreIndex).toBeNull();
    act(() => jest.advanceTimersByTime(20));
    expect(result.current.slides).toHaveLength(41);
    expect(result.current.restoreIndex).toBe(20);
  });

  it("does not query the database after a pending viewer frame is unmounted", () => {
    const page = jest.spyOn(timeline, "timelinePage");
    const view = renderWindow(t.db, { id: id(100), deferInitialFrame: true });
    view.unmount();
    act(() => jest.runOnlyPendingTimers());
    expect(page).not.toHaveBeenCalled();
  });

  it("holds edge extension until the pager acknowledges its restored index", () => {
    const { result, rerender, settle } = renderWindow(t.db, { id: id(100) });
    rerender({ currentIndex: 0 });
    expect(result.current.slides).toHaveLength(41);
    expect(result.current.restoreIndex).toBe(20);
    settle();
    rerender({ currentIndex: 0 });
    expect(result.current.slides).toHaveLength(61);
  });

  it('keeps an album snapshot bounded and in its displayed order at either edge',()=>{
    const context=createViewerContext([{key:id(20),photoId:id(20),imageHash:'h20'},{key:id(100),photoId:id(100),imageHash:'h100'}]);
    const {result,rerender,settle}=renderWindow(t.db,{id:id(100),context});
    expect(result.current.slides.map(s=>s.key)).toEqual([id(20),id(100)]);
    expect(result.current.restoreIndex).toBe(1);
    settle();rerender({currentIndex:0});rerender({currentIndex:1});
    expect(result.current.slides).toHaveLength(2);
    expect(result.current.atStart&&result.current.atEnd).toBe(true);
  });

  it('does not widen an expired collection route to the timeline',()=>{
    const {result}=renderWindow(t.db,{id:id(100),context:'expired'});
    expect(result.current.slides.map(s=>s.key)).toEqual([id(100)]);
    expect(result.current.atStart&&result.current.atEnd).toBe(true);
  });

  it.each([true, false])("starts from the computer grid and continues both ways (ascending %s)", ascending => {
    const browse = { ...initialBrowse, ascending };
    const grid = computerPage(t.db, browse);
    const expected = computerPage(t.db, browse, undefined, N).items.map(item => item.key);
    const tapped = grid.items[119];
    const windowToken = createComputerWindow(grid.items, tapped, browse, !!grid.cursor);
    expect(windowToken).toBeTruthy();
    const page = jest.spyOn(timeline, "timelinePage");
    try {
      const { result, settle, rerender } = renderWindow(t.db, {
        id: tapped.imageHash ?? tapped.key, windowToken, browseKey: browseKey(browse), deferInitialFrame: true,
      });
      const keys = () => result.current.slides.map(s => s.key);
      expect(keys()).toEqual(expected.slice(99, 120));
      expect(result.current.restoreIndex).toBe(20);
      expect(page).not.toHaveBeenCalled();
      settle();
      expect(keys()).toEqual(expected.slice(99, 140));
      rerender({ currentIndex: 0 });
      expect(keys()).toEqual(expected.slice(79, 140));
      expect(result.current.restoreIndex).toBe(20);
    } finally { page.mockRestore(); }
  });

  it("uses added time and ID for undated, tied favourites beyond the computer page", () => {
    seedRemotePhotos(t.db, Array.from({ length: 130 }, (_, i) => remotePhoto({
      id: "fav-" + i, imageHash: "fav-hash-" + i, timestamp: null, addedOn: 120000, isFavorite: true,
    })));
    const browse = { ...initialBrowse, field: "added", filter: "favorite", ascending: true } as const;
    const { items } = computerPage(t.db, browse);
    const tapped = items[119];
    const windowToken = createComputerWindow(items, tapped, browse, true);
    const { result, settle } = renderWindow(t.db, {
      id: tapped.imageHash ?? tapped.key, windowToken, browseKey: browseKey(browse), deferInitialFrame: true,
    });
    expect(result.current.slides[20].key).toBe(tapped.key);
    settle();
    expect(result.current.slides.map(s => s.key)).toEqual(
      computerPage(t.db, browse, undefined, 200).items.slice(99).map(item => item.key),
    );
    expect(result.current.atEnd).toBe(true);
  });

  it("rebuilds an evicted computer window from the mirror without widening an album", () => {
    const grid = computerPage(t.db, initialBrowse);
    const tapped = grid.items[53];
    const windowToken = createComputerWindow(grid.items, tapped, initialBrowse, true);
    clearViewerContexts();
    const { result } = renderWindow(t.db, { id: tapped.imageHash ?? tapped.key, windowToken });
    expect(result.current.slides[20].key).toBe(tapped.key);
    expect(result.current.slides).toHaveLength(41);
  });

  it("windows around the tapped photo instead of loading the timeline", () => {
    const { result } = renderWindow(t.db, { id: id(100) });
    const keys = result.current.slides.map((s) => s.key);

    expect(keys).toHaveLength(41); // 20 either side + the photo itself
    expect(keys[0]).toBe(id(120)); // newest in the window
    expect(keys[20]).toBe(id(100)); // the tapped photo, centred
    expect(keys[40]).toBe(id(80)); // oldest in the window
    expect(result.current.restoreIndex).toBe(20);
    expect(result.current.atStart).toBe(false);
    expect(result.current.atEnd).toBe(false);
  });

  it("extends an ascending filtered viewer in the same order as the grid", () => {
    seedRemotePhotos(t.db, Array.from({ length: 90 }, (_, i) =>
      remotePhoto({ id: "v" + i, type: "video", timestamp: (100 - i) * DAY, addedOn: (i + 1) * DAY })
    ));
    const { result, rerender, settle } = renderWindow(t.db, { id: "v40", browseKey: "added.asc.video" });
    expect(result.current.slides.map(s => s.key)).toEqual(Array.from({ length: 41 }, (_, i) => "v" + (20 + i)));
    settle();
    rerender({ currentIndex: 40 });
    expect(result.current.slides.at(-1)?.key).toBe("v80");
    rerender({ currentIndex: 0 });
    expect(result.current.slides[0].key).toBe("v0");
  });

  it("extends into the past as a swipe approaches the end of the window", () => {
    const { result, rerender, settle } = renderWindow(t.db, { id: id(100) });
    const before = result.current.slides.length;
    settle();

    rerender({ currentIndex: before - 1 });

    expect(result.current.slides.length).toBeGreaterThan(before);
    expect(result.current.slides[0].key).toBe(id(120)); // nothing moved
    expect(result.current.slides.at(-1)?.key).toBe(id(60));
  });

  it("extends towards the newest photo and tells the pager how far it shifted", () => {
    const { result, rerender, settle } = renderWindow(t.db, { id: id(100) });
    settle();

    rerender({ currentIndex: 1 });

    expect(result.current.slides[0].key).toBe(id(140));
    expect(result.current.slides).toHaveLength(61);
    // 20 slides were inserted before the current one, so index 1 is now 21.
    expect(result.current.restoreIndex).toBe(21);
  });

  it("reaches the oldest photo and stops", () => {
    const { result, rerender, settle } = renderWindow(t.db, { id: id(100) });
    settle();
    for (let guard = 0; guard < 30 && !result.current.atEnd; guard++) {
      rerender({ currentIndex: result.current.slides.length - 1 });
    }
    expect(result.current.atEnd).toBe(true);
    expect(result.current.slides.at(-1)?.key).toBe(id(0));
    // No duplicates and no gaps on the way down.
    const keys = result.current.slides.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("reaches the newest photo and stops", () => {
    const { result, settle } = renderWindow(t.db, { id: id(100) });
    settle();
    for (let guard = 0; guard < 30 && !result.current.atStart; guard++) {
      settle(0);
    }
    expect(result.current.atStart).toBe(true);
    expect(result.current.slides[0].key).toBe(id(199));
    const keys = result.current.slides.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps a camera-roll item outside the timeline instead of selecting an unrelated neighbour", () => {
    insertLocalAsset(t.db, { id: "outside", hash: null, createdAt: Date.UTC(2024, 0, 101) });
    const { result } = renderWindow(t.db, { id: "outside" });
    expect(result.current.slides.map(s => s.key)).toEqual(["outside"]);
    expect(result.current.atStart && result.current.atEnd).toBe(true);
  });

  it.each([true, false])("does not insert a duplicate when sync moves a slide across a page boundary (prepend %s)", prepend => {
    const { result, settle, rerender } = renderWindow(t.db, { id: id(100) });
    settle();
    const timestamp = Date.UTC(2024, 0, 1) + (prepend ? 126.5 : 74.5) * DAY;
    seedRemotePhotos(t.db, [remotePhoto({ id: id(100), imageHash: "h100", timestamp })]);
    const before = prepend ? 1 : 39;
    const key = result.current.slides[before].key;
    rerender({ currentIndex: before });
    const { slides, restoreIndex } = result.current;
    expect(slides.filter(s => s.key === id(100))).toHaveLength(1);
    expect(slides[restoreIndex ?? before].key).toBe(key);
    expect(slides).toHaveLength(60);
    const pageEnd = slides[prepend ? 0 : slides.length - 1];
    expect(pageEnd.timestamp).toBe(Date.UTC(2024, 0, 1) + (prepend ? 139 : 61) * DAY);
  });

  it("keeps the name and date while scrubbing into the next computer page", () => {
    const timestamp = Date.UTC(2024, 0, 1) + 79 * DAY;
    seedRemotePhotos(t.db, [remotePhoto({ id: id(79), imageHash: "h79", timestamp, fileName: "library.jpg" })]);
    const { result, settle, rerender } = renderWindow(t.db, { id: id(100), windowToken: "expired" });
    settle();
    rerender({ currentIndex: 39 });
    expect(result.current.slides[41]).toMatchObject({ key: id(79), timestamp, fileName: "library.jpg" });
  });

  it("selects the tapped local copy when two scoped slides share a hash", () => {
    const context = createViewerContext(["left", "right"].map(key => ({
      key, localUri: "ph://" + key, imageHash: "same",
    })));
    const seed = { key: "right", remote_id: null, local_id: "right", local_uri: "ph://right", type: "image", image_hash: "same" };
    const { result } = renderWindow(t.db, { id: "same", seed, context });
    expect(result.current.restoreIndex).toBe(1);
  });

  it("opens a photo that is not in the timeline at all as a window of one", () => {
    seedRemotePhotos(t.db, [remotePhoto({ id: "hid", imageHash: "hidden-hash", hidden: true })]);
    const { result } = renderWindow(t.db, { id: "hidden-hash" });
    expect(result.current.slides.map((s) => s.image_hash)).toEqual(["hidden-hash"]);
    expect(result.current.atStart).toBe(true);
    expect(result.current.atEnd).toBe(true);
  });

  /**
   * A tap must never be swallowed. A camera-roll asset has no image hash until
   * it is hashed, so the viewer is opened on its asset id — the bug that made
   * the lightbox look unimplemented on a real device.
   */
  it("anchors on an unhashed camera-roll asset", () => {
    insertLocalAsset(t.db, { id: "L7", hash: null, createdAt: Date.UTC(2024, 0, 101) });
    insertLocalAlbum(t.db, { id: "cam", backupSelection: 1, assetIds: ["L7"] });

    const { result } = renderWindow(t.db, { id: "L7" });
    const centre = result.current.slides[result.current.restoreIndex ?? 0];
    expect(centre.local_id).toBe("L7");
    expect(centre.local_uri).toBe("ph://L7");
    expect(result.current.slides.length).toBeGreaterThan(1); // still a pager
  });

  it("paints the seeded slide with no timeline row to stand on", async () => {
    const empty = createTestDb();
    try {
      const seed: ViewerSlide = {
        key: "ph-1",
        remote_id: null,
        local_id: "ph-1",
        image_hash: null,
        local_uri: "ph://1",
        type: "image",
      };
      const { result } = renderWindow(empty.db, { id: "ph-1", seed });
      expect(result.current.slides).toEqual([seed]);
      expect(result.current.atStart).toBe(true);
      expect(result.current.atEnd).toBe(true);
    } finally {
      await cleanupAsync();
      empty.close();
    }
  });
});
