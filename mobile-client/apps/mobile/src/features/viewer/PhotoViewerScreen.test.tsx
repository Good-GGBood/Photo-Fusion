import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { rememberCaptureTime } from "@/db/captureTime";
import { grantTestAccount, TEST_PERMISSIONS } from "@/test/grants";
import {
  act,
  cleanupAsync,
  fireEvent,
  waitFor,
  type RenderResult,
} from "@testing-library/react-native";
import { useVideoPlayer } from "expo-video";
import { sql } from "drizzle-orm";
import { recordThumb } from "@/sync/thumbs";
import { tokenStorage } from "@/lib/tokenStorage";
import { createComputerWindow, createViewerContext } from "./context";
import { initialBrowse } from "@/features/layout/browse";
import { PhotoViewerScreen } from "./PhotoViewerScreen";
import { themes } from "@/theme";
import { useSettingsStore } from "@/stores/settings";
import { jsonResponse, makeMockClient, renderWithDb } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import {
  insertLocalAlbum,
  insertLocalAsset,
  remotePhoto,
  seedRemotePhotos,
} from "@/db/__tests__/fixtures";
import { putPhotoDetail } from "@/db/queries/detail";
import { notifyOutboxWrite } from "@/sync/triggers";
import { Dimensions, Platform } from "react-native";
import { containedRect } from "./FaceOverlay";
import { useImagePixelSize } from "./useImagePixelSize";

/**
 * An outbox write kicks a real sync run, which keeps touching the database
 * after the test has closed it. Mocking the trigger keeps the assertion — the
 * mutation must still tell the sync engine there is something to push — without
 * dragging the whole engine into a screen test.
 */
jest.mock("@/lib/fusionFileClient", () => ({
  currentFileScope: jest.fn(() => ({ apiRoot: "https://test.local/api", ownerId: 1 })),
  fusionFileClient: jest.fn(),
}));
const CAPTURE = { epoch_ms: 0, wall_clock: "1970-01-01T08:00:00", utc_offset: "+08:00", manual: false, source_epoch_ms: 0, revision: "a".repeat(64) };

jest.mock("@/sync/triggers", () => ({
  notifyOutboxWrite: jest.fn<void, unknown[]>(),
}));

/**
 * The big thumbnail of a 4032x3024 photo at the default BIG_THUMBNAIL_HEIGHT;
 * expo-image decodes it natively, so its loaded size is stubbed here.
 */
jest.mock("./useImagePixelSize", () => ({
  useImagePixelSize: jest.fn(() => ({ width: 1440, height: 1080 })),
}));

const PHOTO_ID = "11111111-1111-4111-8111-111111111111";

const PHOTO_DETAIL = {
  id: PHOTO_ID,
  camera: "Pixel 8",
  exif_gps_lat: 52.52,
  exif_gps_lon: 13.405,
  exif_timestamp: "2024-01-03T10:00:00",
  search_captions: null,
  search_location: "Berlin",
  captions_json: {
    user_caption: "Beach day",
    im2txt: "a person on a beach",
    places365: { attributes: ["sunny"], categories: ["beach"] },
  },
  big_thumbnail_url: "",
  small_square_thumbnail_url: "",
  geolocation_json: null,
  people: [
    {
      name: "Ada",
      type: "person",
      probability: 0.95,
      location: { top: 10, bottom: 60, left: 10, right: 60 },
      face_url: "/media/faces/ada.jpg",
      face_id: 7,
    },
  ],
  image_hash: "hashA",
  image_path: ["/data/photos/2024/IMG_0001.JPG"],
  rating: 4,
  hidden: false,
  public: false,
  in_trashcan: false,
  removed: false,
  size: 2_500_000,
  shared_to: [],
  similar_photos: [{ image_hash: "hashB", type: "image" }],
  video: false,
  owner: { id: 1, username: "u", first_name: "", last_name: "" },
  shutter_speed: "1/250",
  height: 3024,
  width: 4032,
  fstop: 1.8,
  iso: 400,
  focal_length: 24,
  focalLength35Equivalent: 27,
  subjectDistance: null,
  digitalZoomRatio: null,
  lens: "Wide",
  embedded_media: [],
};

/** The client every "we are online and the server answers" test uses. */
function onlineClient() {
  return makeMockClient(async (url) => {
    if (url.includes("/photos/hashA/")) return jsonResponse(PHOTO_DETAIL);
    if (url.includes("/sitesettings")) return jsonResponse({}, 404);
    return jsonResponse({}, 404);
  });
}

/** Open the info sheet through the chrome's info button. */
function openSheet(utils: Pick<RenderResult, "getByTestId">) {
  fireEvent.press(utils.getByTestId("viewer-info"));
}

function lastNativePlayer(): ReturnType<typeof useVideoPlayer> {
  const results = jest.mocked(useVideoPlayer).mock.results;
  const result = results[results.length - 1];
  if (!result || result.type !== "return") throw new Error("No player created");
  return result.value as ReturnType<typeof useVideoPlayer>;
}

describe("PhotoViewerScreen", () => {
  let t: TestDb;
  beforeEach(async () => {
    await tokenStorage.setAccessToken("viewer-test");
    globalThis.__mockViewerPagerScrollToIndex?.mockReset();
    useSettingsStore.setState({ serverUrl: "https://test.local" });
    globalThis.__mockSearchParams = { id: "hashA" };
    t = createTestDb();
    grantTestAccount(t.db);
    seedRemotePhotos(t.db, [
      remotePhoto({
        id: PHOTO_ID,
        imageHash: "hashA",
        timestamp: Date.UTC(2024, 0, 3),
        searchLocation: "Berlin",
      }),
    ]);
  });

  it("opens the cached grid file without a network response and keeps it on failure", async () => {
    recordThumb(t.db, { photoId: PHOTO_ID, filePath: "file:///cache/grid.jpg", sizeBytes: 500, now: 1 });
    const ui = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
    const preview = ui.getByTestId("viewer-image-hashA-preview");
    expect(preview.props.source).toEqual({ uri: "file:///cache/grid.jpg" });
    const entrance = () => ui.getByTestId("viewer-entrance", { includeHiddenElements: true });
    if (Platform.OS === "android") expect(entrance().props.pointerEvents).toBe("none");
    fireEvent(preview, "display");
    await waitFor(() => expect(entrance().props.pointerEvents).toBe("auto"));
    const previous = useSettingsStore.getState().theme;
    try {
      act(() => useSettingsStore.setState({ theme: "apricot" }));
      expect(entrance()).toHaveStyle({ backgroundColor: themes.apricot.background });
      expect(ui.getByTestId("viewer-top-bar")).toHaveStyle({ backgroundColor: themes.apricot.card });
      expect(ui.getByTestId("viewer-title")).toHaveStyle({ color: themes.apricot.text });
    } finally {
      act(() => useSettingsStore.setState({ theme: previous }));
    }
    const full = ui.getByTestId("viewer-image-hashA");
    fireEvent(full, "error", { error: "offline" });
    expect(ui.getByTestId("viewer-image-hashA-preview")).toBe(preview);
    expect(await ui.findByTestId("viewer-media-retry")).toBeEnabled();
    fireEvent(full, "display");
    expect(ui.queryByTestId("viewer-image-hashA-preview")).toBeNull();
    expect(ui.queryByTestId("viewer-media-retry")).toBeNull();
  });

  it("retries a stale cache entry during a drag and ignores late failures after changing photos", async () => {
    const items = [{ key: PHOTO_ID, photoId: PHOTO_ID, imageHash: "hashA" },
      { key: "other", photoId: "other", imageHash: "hashB" }];
    for (const item of items) {
      recordThumb(t.db, { photoId: item.key, filePath: "file:///cache/" + item.imageHash, sizeBytes: 500, now: 1 });
    }
    globalThis.__mockSearchParams = { id: "hashA", vc: createViewerContext(items) };
    const ui = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
    await waitFor(() => expect(globalThis.__mockViewerPagerScrollToIndex).toHaveBeenCalled());
    const strip = ui.getByTestId("viewer-filmstrip-scroll");
    const offset = (x: number) => ({ nativeEvent: { contentOffset: { x, y: 0 },
      contentSize: { width: 396, height: 44 }, layoutMeasurement: { width: 360, height: 44 } } });
    fireEvent(strip, "scrollBeginDrag", offset(0));
    const image = () => ui.getByTestId("filmstrip-preview-image", { includeHiddenElements: true });
    const source = (): unknown => image().props.source;
    function isHandler(value: unknown): value is () => void { return typeof value === "function"; }
    expect(source()).toHaveProperty("uri", "file:///cache/hashA");
    const staleError: unknown = image().props.onError;
    if (!isHandler(staleError)) throw new Error("Preview has no error handler");
    fireEvent(image(), "error");
    await waitFor(() => expect(source()).toHaveProperty("headers.Authorization", expect.stringContaining("viewer-test")));
    expect(source()).toHaveProperty("uri", expect.stringContaining("hashA"));
    fireEvent.scroll(strip, offset(36));
    expect(source()).toHaveProperty("uri", "file:///cache/hashB");
    act(() => staleError());
    expect(source()).toHaveProperty("uri", "file:///cache/hashB");
    fireEvent(image(), "error");
    act(() => staleError());
    expect(source()).toHaveProperty("uri", expect.stringContaining("hashB"));
    expect(source()).toHaveProperty("headers.Authorization", expect.stringContaining("viewer-test"));
    fireEvent(image(), "error");
    expect(ui.getByTestId("filmstrip-preview-unavailable", { includeHiddenElements: true })).toBeTruthy();
    fireEvent(strip, "scrollEndDrag", offset(36));
    fireEvent(strip, "momentumScrollEnd", offset(36));
    expect(ui.getByTestId("viewer-filmstrip-other")).toBeSelected();
  });

  it("ignores a delayed pager position with an outdated key or only a sliver of the previous photo", async () => {
    const items = [{ key: PHOTO_ID, photoId: PHOTO_ID, imageHash: "hashA" },
      { key: "other", photoId: "other", imageHash: "hashB" }];
    globalThis.__mockSearchParams = { id: "hashB", vc: createViewerContext(items) };
    const ui = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
    await waitFor(() => expect(ui.queryByTestId("viewer-anchor")).toBeNull());
    const pager = ui.getByTestId("viewer-pager");
    fireEvent(pager, "viewableItemsChanged", { viewableItems: [{ key: PHOTO_ID, index: 1 }] });
    expect(ui.getByTestId("viewer-filmstrip-other")).toBeSelected();
    fireEvent(pager, "viewableItemsChanged", { viewableItems: [{ key: PHOTO_ID, index: 0 }, { key: "other", index: 1 }] });
    expect(ui.getByTestId("viewer-filmstrip-other")).toBeSelected();
    fireEvent(pager, "viewableItemsChanged", { viewableItems: [{ key: PHOTO_ID, index: 0 }] });
    expect(ui.getByTestId("viewer-filmstrip-" + PHOTO_ID)).toBeSelected();
  });

  it("keeps both image views mounted when paging back and forth", async () => {
    const otherId = "22222222-2222-4222-8222-222222222222";
    seedRemotePhotos(t.db, [
      remotePhoto({ id: otherId, imageHash: "hashB", timestamp: Date.UTC(2024, 0, 2) }),
    ]);
    const ui = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
    const next = await ui.findByTestId("viewer-image-hashB");
    const first = ui.getByTestId("viewer-image-hashA");
    for (const index of [1, 0, 1, 0]) {
      fireEvent(ui.getByTestId("viewer-pager"), "viewableItemsChanged", {
        viewableItems: [{ key: index ? otherId : PHOTO_ID, index }],
      });
      expect(ui.getByTestId("viewer-image-hashA") === first).toBe(true);
      expect(ui.getByTestId("viewer-image-hashB") === next).toBe(true);
    }
    expect(first.props.transition).toBe(0);
    expect(next.props.transition).toBe(0);
  });

  it("keeps readonly viewing and details while hiding metadata, people and album mutations", async () => {
    grantTestAccount(t.db, {
      upload: false,
      edit: false,
      delete: false,
      share: false,
    });
    const view = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
    expect(view.queryByTestId("viewer-favorite")).toBeNull();
    expect(view.queryByTestId("viewer-trash")).toBeNull();
    expect(view.queryByTestId("viewer-share")).toBeNull();
    openSheet(view);
    await waitFor(() =>
      expect(view.getByTestId("viewer-person-open-7")).toBeTruthy(),
    );
    expect(view.getByTestId("viewer-read-only")).toBeTruthy();
    expect(view.queryByTestId("viewer-caption-edit")).toBeNull();
    expect(view.queryByTestId("viewer-timestamp-edit")).toBeNull();
    expect(view.queryByTestId("viewer-person-rename-7")).toBeNull();
    expect(view.queryByTestId("viewer-album-add")).toBeNull();
  });
  it("keeps a locked directory browsable but removes its membership edit in the viewer", async () => {
    t.db.run(
      sql`INSERT INTO user_album(id,title,owner_id,locked,photo_count) VALUES(7,'Native root',1,1,1)`,
    );
    t.db.run(
      sql`INSERT INTO user_album_photo(album_id,photo_id) VALUES(7,${PHOTO_ID})`,
    );
    const view = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
    openSheet(view);
    await waitFor(() =>
      expect(view.getByTestId("viewer-album-user-7")).toBeTruthy(),
    );
    expect(view.queryByTestId("viewer-album-remove-7")).toBeNull();
    expect(view.getByTestId("viewer-album-add")).toBeTruthy();
  });
  it("opens native scoped sharing from the viewer with the current photo instead of the legacy public URL", async () => {
    grantTestAccount(t.db, { ...TEST_PERMISSIONS, edit: false, delete: false });
    const previewBodies: string[] = [];
    const urls: string[] = [];
    const client = makeMockClient(async (url, init) => {
      urls.push(url);
      if (url.includes("/photos/hashA/")) return jsonResponse(PHOTO_DETAIL);
      if (url.includes("/capabilities/"))
        return jsonResponse({ can_create: true, enabled: true });
      if (url.includes("/preview/")) {
        previewBodies.push(String(init?.body));
        return jsonResponse({
          preview_token: "checked",
          title: "One photo",
          photo_count: 1,
          dynamic: false,
          photos: [],
        });
      }
      return jsonResponse({}, 404);
    });
    const view = renderWithDb(<PhotoViewerScreen />, t.db, client);
    fireEvent.press(view.getByTestId("viewer-share"));
    await waitFor(() =>
      expect(view.getByTestId("share-confirm")).toBeEnabled(),
    );
    fireEvent.press(view.getByTestId("share-confirm"));
    await waitFor(() => expect(view.getByTestId("share-preview")).toBeTruthy());
    const body: unknown = JSON.parse(previewBodies[0] ?? "null");
    expect(body).toMatchObject({ photos: ["hashA"] });
    expect(urls.some((url) => url.includes("/photosedit/"))).toBe(false);
  });
  afterEach(async () => {
    await cleanupAsync();
    t.close();
    globalThis.__mockSearchParams = undefined;
    globalThis.__mockNetworkConnected = undefined;
  });

  it("opens the pager at the tapped hash from the mirror context", () => {
    const { getByTestId } = renderWithDb(<PhotoViewerScreen />, t.db);
    expect(getByTestId("viewer-pager")).toBeTruthy();
    expect(getByTestId("viewer-image-hashA")).toBeTruthy();
  });

  /**
   * Device report: "clicking on a photo to open up a lightbox takes a while.
   * this should be instant." The first frame must not depend on the database at
   * all — the grid hands over the slide it was already drawing.
   */
  describe("first paint", () => {
    it.each(["computer", "album"])("mounts the %s strip before pager layout or detail requests", kind => {
      const rows = Array.from({ length: 80 }, (_, i) => ({
        key: "grid-" + i, photoId: "grid-" + i, imageHash: "photo-" + i, timestamp: 5000 - i,
      }));
      const item = rows[55];
      const params: Record<string, string> = kind === "computer"
        ? { computerOnly: "1", computerWindow: createComputerWindow(rows, item, initialBrowse, true) ?? "" }
        : { vc: createViewerContext(rows) };
      globalThis.__mockSearchParams = { ...params, id: item.imageHash, sr: item.photoId, sh: item.imageHash };
      globalThis.__mockViewerPagerDeferLayout = true;
      try {
        const ui = renderWithDb(<PhotoViewerScreen />, t.db);
        expect(ui.getByTestId("viewer-filmstrip-grid-55")).toBeSelected();
        expect(ui.getByTestId("viewer-filmstrip-grid-54")).toBeTruthy();
        expect(ui.getByTestId("viewer-filmstrip-grid-56")).toBeTruthy();
        expect(ui.queryByTestId("viewer-filmstrip-grid-0")).toBeNull();
        expect(ui.getByTestId("viewer-image-photo-55")).toBeTruthy();
      } finally {
        delete globalThis.__mockViewerPagerDeferLayout;
      }
    });

    it("paints the tapped photo from the route params with an empty mirror", async () => {
      const empty = createTestDb();
      try {
        globalThis.__mockSearchParams = {
          id: "L9",
          su: "ph://L9",
          sl: "L9",
          st: "image",
        };
        const { getByTestId } = renderWithDb(<PhotoViewerScreen />, empty.db);
        expect(getByTestId("viewer-image-L9").props.source).toEqual({
          uri: "ph://L9",
        });
      } finally {
        await cleanupAsync();
        empty.close();
      }
    });

    /**
     * The pager used to materialise 500 slides — 500 rows out of a whole-library
     * sort, and 500 filmstrip tiles — before it could show one photo. It now
     * loads a window around the tapped photo and grows it on demand.
     */
    it("loads a window around the tapped photo, not the whole timeline", async () => {
      const many = createTestDb();
      try {
        seedRemotePhotos(
          many.db,
          Array.from({ length: 200 }, (_, i) =>
            remotePhoto({
              id: `p${String(i).padStart(3, "0")}`,
              imageHash: `wh${i}`,
              timestamp: Date.UTC(2024, 0, 1) + i * 86_400_000,
            }),
          ),
        );
        globalThis.__mockSearchParams = { id: "wh100" };
        const { getByTestId, queryByTestId } = renderWithDb(
          <PhotoViewerScreen />,
          many.db,
        );

        await waitFor(() => expect(getByTestId("viewer-filmstrip-p100")).toBeTruthy());
        // Check the actual pager window boundaries. Off-screen strip cells
        // need not mount until scrolled into view.
        expect(getByTestId("viewer-filmstrip-p100")).toBeSelected();
        expect(getByTestId("viewer-image-wh120")).toBeTruthy();
        expect(getByTestId("viewer-image-wh80")).toBeTruthy();
        // …and not the rest of the library.
        expect(queryByTestId("viewer-image-wh199")).toBeNull();
        expect(queryByTestId("viewer-image-wh0")).toBeNull();
      } finally {
        await cleanupAsync();
        many.close();
      }
    });
  });

  /**
   * A single tap is the platform gesture for "get the furniture out of my way",
   * not for "show me metadata". The info surface has its own button.
   */
  it("waits for observed native position before allowing an edge to extend the pager", async () => {
    globalThis.__mockViewerPagerDeferScrollEvent = true;
    const many = createTestDb();
    const scroll = globalThis.__mockViewerPagerScrollToIndex;
    if (!scroll) throw new Error("Missing native pager mock");
    seedRemotePhotos(many.db, Array.from({ length: 200 }, (_, i) => remotePhoto({ id: `p${String(i).padStart(3, "0")}`, imageHash: `wh${i}`, timestamp: Date.UTC(2024, 0, 1) + i * 86_400_000 })));
    globalThis.__mockSearchParams = { id: "wh100" };
    const ui = renderWithDb(<PhotoViewerScreen />, many.db);
    try {
      await waitFor(() => expect(scroll).toHaveBeenCalledWith({ index: 20, animated: false }));
      fireEvent(ui.getByTestId("viewer-pager"), "viewableItemsChanged", { viewableItems: [{ key: "p120", index: 0 }] });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
      expect(ui.queryByTestId("viewer-image-wh140")).toBeNull();
      fireEvent(ui.getByTestId("viewer-pager"), "scroll", { nativeEvent: { contentOffset: { x: 20 * Dimensions.get("window").width, y: 0 } } });
      fireEvent(ui.getByTestId("viewer-pager"), "viewableItemsChanged", { viewableItems: [{ key: "p120", index: 0 }] });
      await waitFor(() => expect(ui.getByTestId("viewer-image-wh140")).toBeTruthy());
    } finally { delete globalThis.__mockViewerPagerDeferScrollEvent; await ui.unmountAsync(); many.close(); }
  });

  it("waits for measured list load and ignores old-window visibility during restoration", async () => {
    globalThis.__mockViewerPagerDeferLayout = true;
    globalThis.__mockViewerPagerDeferContentSize = true;
    globalThis.__mockViewerPagerDeferScrollEvent = true;
    const many = createTestDb();
    const scroll = globalThis.__mockViewerPagerScrollToIndex;
    if (!scroll) throw new Error("Missing native pager mock");
    seedRemotePhotos(many.db, Array.from({ length: 80 }, (_, i) => remotePhoto({ id: `p${String(i).padStart(3, "0")}`, imageHash: `lh${i}`, timestamp: Date.UTC(2024, 0, 1) + i * 86_400_000 })));
    globalThis.__mockSearchParams = { id: "lh40" };
    const ui = renderWithDb(<PhotoViewerScreen />, many.db);
    try {
      await waitFor(() => expect(ui.getByTestId("viewer-image-lh60")).toBeTruthy());
      expect(scroll).not.toHaveBeenCalled();
      const pager = ui.getByTestId("viewer-pager");
      fireEvent(pager, "viewableItemsChanged", { viewableItems: [{ key: "p060", index: 0 }] });
      expect(ui.getByTestId("viewer-filmstrip-p040")).toBeSelected();
      fireEvent(pager, "layout", { nativeEvent: { layout: { width: Dimensions.get("window").width, height: 1000, x: 0, y: 0 } } });
      const pageWidth = Dimensions.get("window").width;
      fireEvent(pager, "contentSizeChange", 20 * pageWidth, 1000);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
      expect(scroll).not.toHaveBeenCalled();
      fireEvent(pager, "contentSizeChange", 41 * pageWidth, 1000);
      await waitFor(() => expect(scroll).toHaveBeenCalledWith({ index: 20, animated: false }));
      fireEvent(pager, "viewableItemsChanged", { viewableItems: [{ key: "p060", index: 0 }] });
      expect(ui.getByTestId("viewer-filmstrip-p040")).toBeSelected();
      fireEvent(pager, "scroll", { nativeEvent: { contentOffset: { x: 0, y: 0 } } });
      fireEvent(pager, "viewableItemsChanged", { viewableItems: [{ key: "p060", index: 0 }] });
      expect(ui.getByTestId("viewer-filmstrip-p040")).toBeSelected();
      expect(ui.queryByTestId("viewer-image-lh79")).toBeNull();
      fireEvent(pager, "scroll", { nativeEvent: { contentOffset: { x: 20 * pageWidth, y: 0 } } });
      fireEvent(ui.getByTestId("viewer-pager"), "viewableItemsChanged", { viewableItems: [{ key: "p060", index: 0 }] });
      await waitFor(() => expect(ui.getByTestId("viewer-image-lh79")).toBeTruthy());
    } finally {
      delete globalThis.__mockViewerPagerDeferLayout;
      delete globalThis.__mockViewerPagerDeferContentSize;
      delete globalThis.__mockViewerPagerDeferScrollEvent;
      await ui.unmountAsync();many.close();
    }
  });

  it("toggles chrome on tap and opens the sheet from the info button", async () => {
    const { getByTestId, queryByTestId } = renderWithDb(
      <PhotoViewerScreen />,
      t.db,
      onlineClient(),
    );

    expect(getByTestId("viewer-top-bar")).toBeTruthy();
    expect(queryByTestId("viewer-detail-scroll")).toBeNull();

    fireEvent.press(getByTestId("viewer-image-hashA"));
    expect(queryByTestId("viewer-top-bar")).toBeNull();
    fireEvent.press(getByTestId("viewer-image-hashA"));

    openSheet({ getByTestId });
    await waitFor(() =>
      expect(getByTestId("viewer-detail-scroll")).toBeTruthy(),
    );
  });

  describe("the info sheet", () => {
    it("renders EXIF, camera, people, location and similar photos from the detail payload", async () => {
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
      openSheet(utils);

      await waitFor(() =>
        expect(utils.getByTestId("viewer-camera-name")).toBeTruthy(),
      );
      expect(utils.getByText("Pixel 8")).toBeTruthy();
      expect(utils.getByText("ƒ / 1.8 · 1/250 · 24 mm · ISO400")).toBeTruthy();
      expect(utils.getByText("IMG_0001.JPG")).toBeTruthy();
      expect(utils.getByText("4032 × 3024 · 12.2 MP")).toBeTruthy();
      expect(utils.getByText("2.4 MB")).toBeTruthy();
      expect(utils.getByTestId("viewer-person-7")).toBeTruthy();
      expect(utils.getByTestId("viewer-similar-hashB")).toBeTruthy();
      // Scene labels come from the same payload and route into search.
      expect(utils.getByTestId("viewer-attribute-sunny")).toBeTruthy();
      expect(utils.getByTestId("viewer-category-beach")).toBeTruthy();
    });

    it("draws the map preview from the mirror's own coordinates", async () => {
      t.db.run(
        sql`UPDATE remote_photo SET latitude = 52.52, longitude = 13.405 WHERE id = ${PHOTO_ID}`,
      );
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
      openSheet(utils);
      await waitFor(() => expect(utils.getByTestId("viewer-map")).toBeTruthy());
      expect(utils.getByTestId("viewer-coordinates")).toBeTruthy();
    });

    /**
     * Album membership is mirrored, so this section is offline-capable even for
     * a photo whose detail payload has never been fetched — better than the web,
     * which spends a request on it (doc 07, capability #52).
     */
    it("lists albums from the mirror with no network at all", async () => {
      t.db.run(
        sql`INSERT INTO user_album (id, title, owner_id, shared, favorited, photo_count, locked) VALUES (3, 'Holiday', 1, 0, 0, 1, 0)`,
      );
      t.db.run(
        sql`INSERT INTO user_album_photo (album_id, photo_id, ordering) VALUES (3, ${PHOTO_ID}, 0)`,
      );
      globalThis.__mockNetworkConnected = false;

      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      openSheet(utils);
      await waitFor(() => expect(utils.getByText("Holiday")).toBeTruthy());
      expect(utils.getByTestId("viewer-album-remove-3")).toBeTruthy();
    });

    /**
     * The honest offline state: a photo whose detail payload was never cached
     * must SAY the details are not here, never render a screen of empty rows
     * that reads as "this photo has no camera" (doc 07 §1.3).
     */
    it("explains, rather than blanks, when the detail payload was never cached", async () => {
      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      openSheet(utils);
      await waitFor(() =>
        expect(utils.getByTestId("viewer-camera-unsynced")).toBeTruthy(),
      );
      expect(utils.getByTestId("viewer-file-unsynced")).toBeTruthy();
      expect(utils.getByTestId("viewer-people-unsynced")).toBeTruthy();
      expect(utils.getByTestId("viewer-similar-unsynced")).toBeTruthy();
      // The mirror's own facts are still there.
      expect(utils.getByTestId("viewer-header-place")).toBeTruthy();
    });

    it("renders the cached payload offline and says it is cached", async () => {
      putPhotoDetail(t.db, PHOTO_ID, JSON.stringify(PHOTO_DETAIL), Date.now());
      globalThis.__mockNetworkConnected = false;

      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      openSheet(utils);
      await waitFor(() =>
        expect(utils.getByTestId("viewer-from-cache")).toBeTruthy(),
      );
      expect(utils.getByText("Pixel 8")).toBeTruthy();
    });

    it("highlights a face on the photo when its person chip is tapped", async () => {
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
      openSheet(utils);
      await waitFor(() =>
        expect(utils.getByTestId("viewer-person-7")).toBeTruthy(),
      );
      expect(utils.queryByTestId("viewer-face-overlay")).toBeNull();
      fireEvent.press(utils.getByTestId("viewer-person-7"));
      await waitFor(() =>
        expect(utils.getByTestId("viewer-face-overlay")).toBeTruthy(),
      );
    });
  });

  /**
   * #2577: face boxes come in pixels of the big thumbnail (1440x1080 for a
   * 4032x3024 photo at the default BIG_THUMBNAIL_HEIGHT), not of the original.
   * Divided by the original's size, a face in the middle was drawn near the
   * top-left corner.
   */
  it("places a face box by the big thumbnail it was found on", async () => {
    const middleFace = { top: 405, bottom: 675, left: 540, right: 900 };
    const client = makeMockClient(async (url) => {
      if (url.includes("/photos/hashA/")) {
        return jsonResponse({
          ...PHOTO_DETAIL,
          people: [{ ...PHOTO_DETAIL.people[0], location: middleFace }],
        });
      }
      return jsonResponse({}, 404);
    });
    const utils = renderWithDb(<PhotoViewerScreen />, t.db, client);
    openSheet(utils);
    await waitFor(() =>
      expect(utils.getByTestId("viewer-person-7")).toBeTruthy(),
    );
    fireEvent.press(utils.getByTestId("viewer-person-7"));
    await waitFor(() =>
      expect(utils.getByTestId("viewer-face-overlay")).toBeTruthy(),
    );

    // The fixed header and filmstrip sit outside the contained image.
    const style: unknown = utils.getByTestId("viewer-image-hashA").props.style;
    if (!style || typeof style !== "object" || !("width" in style) || typeof style.width !== "number" ||
        !("height" in style) || typeof style.height !== "number") throw new Error("Missing viewer bounds");
    const { width, height } = style;
    expect(width).toBe(Dimensions.get("window").width);
    expect(height).toBeLessThan(Dimensions.get("window").height);
    const image = containedRect(1440, 1080, width, height);
    const overlay = utils.getByTestId("viewer-face-overlay");
    expect(image).not.toBeNull();
    if (!image) return;
    // Measured on the big thumbnail, not on the original.
    const faceSpace = jest.mocked(useImagePixelSize).mock.lastCall?.[0];
    expect(faceSpace?.uri).toContain("/media/thumbnails_big/hashA");
    // The middle quarter of the picture, wherever the slide letterboxes it.
    expect(overlay.props.style).toHaveProperty(
      "left",
      image.left + image.width * 0.375,
    );
    expect(overlay.props.style).toHaveProperty(
      "top",
      image.top + image.height * 0.375,
    );
    expect(overlay.props.style).toHaveProperty("width", image.width * 0.25);
    expect(overlay.props.style).toHaveProperty("height", image.height * 0.25);
  });

  describe("editing", () => {
    /** The caption is offline-capable, so it must land in the outbox. */
    it("writes a caption edit to the mirror and the outbox", async () => {
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
      openSheet(utils);
      await waitFor(() =>
        expect(utils.getByTestId("viewer-caption-text")).toBeTruthy(),
      );

      fireEvent.press(utils.getByTestId("viewer-caption-edit"));
      fireEvent.changeText(
        utils.getByTestId("viewer-caption-input"),
        "Sunset in Berlin",
      );
      fireEvent.press(utils.getByTestId("viewer-caption-save"));

      await waitFor(() => {
        const row = t.db.get(
          sql`SELECT kind, payload FROM outbox ORDER BY id DESC LIMIT 1`,
        ) as { kind: string; payload: string } | undefined;
        expect(row?.kind).toBe("caption");
        expect(JSON.parse(row?.payload ?? "{}")).toMatchObject({
          imageHash: "hashA",
          caption: "Sunset in Berlin",
        });
      });
      expect(notifyOutboxWrite).toHaveBeenCalled();
    });

    it("offers the model's caption suggestion from the cached payload", async () => {
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
      openSheet(utils);
      // Wait for the payload itself, not just for the (always-present) button:
      // the suggestion lives in `captions_json`.
      await waitFor(() =>
        expect(utils.getByTestId("viewer-caption-text")).toBeTruthy(),
      );
      fireEvent.press(utils.getByTestId("viewer-caption-edit"));
      expect(utils.getByTestId("viewer-caption-suggestion")).toBeTruthy();
    });

    /** An unseen offline value cannot be edited without a revision. */
    it("disables the timestamp edit while offline", async () => {
      globalThis.__mockNetworkConnected = false;
      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      openSheet(utils);
      await waitFor(() =>
        expect(utils.getByTestId("viewer-timestamp-edit")).toBeTruthy(),
      );
      expect(
        utils.getByTestId("viewer-timestamp-edit").props.accessibilityState,
      ).toHaveProperty("disabled", true);
    });

    it("reads the computer time then queues a scoped durable edit", async () => {
      const client = makeMockClient(async (url) => url.includes("/capture-time/") ? jsonResponse(CAPTURE) : jsonResponse({}, 404));
      jest.mocked(fusionFileClient).mockReturnValue(client);
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
      openSheet(utils);
      await waitFor(() => expect(utils.getByTestId("viewer-timestamp-edit")).toBeTruthy());
      fireEvent.press(utils.getByTestId("viewer-timestamp-edit"));
      await waitFor(() => expect(utils.getByTestId("capture-time-input").props.value).toBe("1970-01-01 08:00:00"));
      fireEvent.changeText(utils.getByTestId("capture-time-input"), "2020-05-06 07:08:09");
      fireEvent.press(utils.getByTestId("capture-time-save"));
      expect(t.db.get<{ kind: string; payload: string }>(sql`SELECT kind,payload FROM outbox`)).toMatchObject({ kind: "capture_time" });
      const row = t.db.get<{ payload: string }>(sql`SELECT payload FROM outbox`);
      expect(JSON.parse(row?.payload ?? "{}")).toMatchObject({ photoId: PHOTO_ID, scope: currentFileScope(), request: { action: "set", base_revision: CAPTURE.revision, wall_clock: "2020-05-06T07:08:09" } });
      expect(notifyOutboxWrite).toHaveBeenCalled();
    });
    it("queues a cached time while the network is connected but the computer read stalls", async () => {
      rememberCaptureTime(t.db, PHOTO_ID, CAPTURE);
      jest.mocked(fusionFileClient).mockReturnValue(makeMockClient(() => new Promise<Response>(() => {})));
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, onlineClient());
      openSheet(utils);
      await waitFor(() => expect(utils.getByTestId("viewer-timestamp-edit")).toBeTruthy());
      fireEvent.press(utils.getByTestId("viewer-timestamp-edit"));
      await waitFor(() => expect(utils.getByTestId("capture-time-input").props.value).toBe("1970-01-01 08:00:00"));
      fireEvent.changeText(utils.getByTestId("capture-time-input"), "2025-01-02 10:20:30");
      fireEvent.press(utils.getByTestId("capture-time-save"));
      expect(t.db.get<{ kind: string }>(sql`SELECT kind FROM outbox`)?.kind).toBe("capture_time");
    });
    it("allows a previously synced computer time to be edited offline", async () => {
      globalThis.__mockNetworkConnected = false;
      rememberCaptureTime(t.db, PHOTO_ID, CAPTURE);
      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      openSheet(utils);
      await waitFor(() => expect(utils.getByTestId("viewer-timestamp-edit").props.accessibilityState).toHaveProperty("disabled", false));
      fireEvent.press(utils.getByTestId("viewer-timestamp-edit"));
      await waitFor(() => expect(utils.getByTestId("capture-time-input").props.value).toBe("1970-01-01 08:00:00"));
      fireEvent.changeText(utils.getByTestId("capture-time-input"), "1969-12-31 23:59:59");
      fireEvent.press(utils.getByTestId("capture-time-save"));
      expect(t.db.get<{ kind: string }>(sql`SELECT kind FROM outbox`)?.kind).toBe("capture_time");
    });

  });

  describe("media types", () => {
    it.each(["image", "motion_photo"] as const)(
      "plays confirmed %s companions by their server ID, without downloading the original JPEG first",
      async (type) => {
        seedRemotePhotos(t.db, [
          remotePhoto({
            id: PHOTO_ID,
            imageHash: "hashA",
            type,
            timestamp: Date.UTC(2024, 0, 3),
          }),
        ]);
        const client = makeMockClient(async (url) =>
          url.includes("/photos/hashA/")
            ? jsonResponse({
                ...PHOTO_DETAIL,
                embedded_media: [
                  { id: "actual_resource_motion", type: "video" },
                ],
              })
            : jsonResponse({}, 404),
        );
        const ui = renderWithDb(<PhotoViewerScreen />, t.db, client);
        await waitFor(() =>
          expect(ui.getByTestId("viewer-live-toggle")).toBeTruthy(),
        );
        expect(ui.queryByTestId("viewer-live-video")).toBeNull();
        expect(
          ui.getByTestId("viewer-image-hashA").props.source,
        ).toHaveProperty(
          "uri",
          expect.stringContaining("/media/thumbnails_big/hashA"),
        );
        fireEvent.press(ui.getByTestId("viewer-live-toggle"));
        await waitFor(() =>
          expect(ui.getByTestId("viewer-live-video")).toBeTruthy(),
        );
        expect(jest.mocked(useVideoPlayer).mock.lastCall?.[0]).toMatchObject({
          uri: "https://test.local/media/embedded_media/actual_resource_motion",
        });
      },
    );

    it.each([
      "",
      "../private",
      "https://other.local/clip",
      "bad\\path",
      "a?token=secret",
    ])("does not offer playback for an invalid resource ID %s", async (id) => {
      const client = makeMockClient(async (url) =>
        url.includes("/photos/hashA/")
          ? jsonResponse({
              ...PHOTO_DETAIL,
              embedded_media: [{ id, type: "video" }],
            })
          : jsonResponse({}, 404),
      );
      const ui = renderWithDb(<PhotoViewerScreen />, t.db, client);
      openSheet(ui);
      await waitFor(() =>
        expect(ui.getByTestId("viewer-caption-text")).toBeTruthy(),
      );
      fireEvent.press(ui.getByTestId("viewer-info"));
      expect(ui.queryByTestId("viewer-live-toggle")).toBeNull();
    });

    it("releases the clip when paging away and does not attach late details or autoplay on return", async () => {
      const otherId = "22222222-2222-4222-8222-222222222222";
      seedRemotePhotos(t.db, [
        remotePhoto({
          id: otherId,
          imageHash: "hashB",
          timestamp: Date.UTC(2024, 0, 2),
        }),
      ]);
      const client = makeMockClient(async (url) =>
        url.includes("/photos/hashA/")
          ? jsonResponse({
              ...PHOTO_DETAIL,
              embedded_media: [{ id: "actual_resource_motion", type: "video" }],
            })
          : jsonResponse({}, 404),
      );
      const ui = renderWithDb(<PhotoViewerScreen />, t.db, client);
      await waitFor(() =>
        expect(ui.getByTestId("viewer-live-toggle")).toBeTruthy(),
      );
      fireEvent.press(ui.getByTestId("viewer-live-toggle"));
      await waitFor(() =>
        expect(ui.getByTestId("viewer-live-video")).toBeTruthy(),
      );
      const player = lastNativePlayer();
      act(() =>
        fireEvent(ui.getByTestId("viewer-pager"), "onViewableItemsChanged", {
          viewableItems: [{ key: otherId, index: 1 }],
        }),
      );
      expect(ui.queryByTestId("viewer-live-toggle")).toBeNull();
      expect(player.release).toHaveBeenCalledTimes(1);
      act(() =>
        fireEvent(ui.getByTestId("viewer-pager"), "onViewableItemsChanged", {
          viewableItems: [{ key: PHOTO_ID, index: 0 }],
        }),
      );
      await waitFor(() =>
        expect(ui.getByTestId("viewer-live-toggle")).toBeTruthy(),
      );
      expect(ui.queryByTestId("viewer-live-video")).toBeNull();
    });

    it("returns to the photo when opening its information sheet", async () => {
      const client = makeMockClient(async (url) =>
        url.includes("/photos/hashA/")
          ? jsonResponse({
              ...PHOTO_DETAIL,
              embedded_media: [{ id: "actual_resource_motion", type: "video" }],
            })
          : jsonResponse({}, 404),
      );
      const ui = renderWithDb(<PhotoViewerScreen />, t.db, client);
      await waitFor(() =>
        expect(ui.getByTestId("viewer-live-toggle")).toBeTruthy(),
      );
      fireEvent.press(ui.getByTestId("viewer-live-toggle"));
      await waitFor(() =>
        expect(ui.getByTestId("viewer-live-video")).toBeTruthy(),
      );
      const player = lastNativePlayer();
      openSheet(ui);
      expect(ui.queryByTestId("viewer-live-video")).toBeNull();
      expect(player.release).toHaveBeenCalledTimes(1);
      expect(ui.getByTestId("viewer-image-hashA")).toBeTruthy();
    });

    it("opens a phone video in the combined viewer without sending account headers", async () => {
      globalThis.__mockSearchParams = { id: "device-3", sl: "device-3", st: "video", su: "content://media/3" };
      const ui = renderWithDb(<PhotoViewerScreen />, t.db);
      await waitFor(() => expect(ui.getByTestId("viewer-video-device-3")).toBeTruthy());
      expect(ui.queryByTestId("viewer-image-device-3")).toBeNull();
      await waitFor(() => expect(jest.mocked(useVideoPlayer).mock.calls.some(([source]) =>
        typeof source === "object" && source?.uri === "content://media/3" && !source.headers?.Authorization,
      )).toBe(true));
    });

    it("plays the active slide as video and leaves the rest as posters", async () => {
      seedRemotePhotos(t.db, [
        remotePhoto({
          id: "22222222-2222-4222-8222-222222222222",
          imageHash: "hashV",
          type: "video",
          timestamp: Date.UTC(2024, 0, 2),
        }),
      ]);
      recordThumb(t.db, { photoId: "22222222-2222-4222-8222-222222222222",
        filePath: "file:///cache/video.jpg", sizeBytes: 500, now: 1 });
      globalThis.__mockSearchParams = { id: "hashV" };

      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      const view = utils.getByTestId("viewer-video-hashV");
      expect(view.props.source).toEqual({ uri: "file:///cache/video.jpg" });
      // Both slides exist, but only one player is ever mounted.
      await waitFor(() => expect(utils.getByTestId("viewer-image-hashA")).toBeTruthy());
    });

    /**
     * The big thumbnail of a GIF is one frame. Animating it means the originals
     * endpoint — but only for the slide being looked at, since originals are
     * full-size files and the pager window holds hundreds.
     */
    it("loads an animated GIF from the originals endpoint", async () => {
      const client = makeMockClient(async (url) => {
        if (url.includes("/photos/hashA/"))
          return jsonResponse({
            ...PHOTO_DETAIL,
            image_path: ["/data/photos/anim.gif"],
          });
        return jsonResponse({}, 404);
      });
      const utils = renderWithDb(<PhotoViewerScreen />, t.db, client);
      await waitFor(() =>
        expect(
          utils.getByTestId("viewer-image-hashA").props.source,
        ).toHaveProperty("uri", expect.stringContaining("/media/photos/hashA")),
      );
    });
  });

  it("offers a filmstrip over the pager window", async () => {
    seedRemotePhotos(t.db, [
      remotePhoto({
        id: "33333333-3333-4333-8333-333333333333",
        imageHash: "hashC",
        timestamp: Date.UTC(2024, 0, 2),
      }),
    ]);
    const utils = renderWithDb(<PhotoViewerScreen />, t.db);
    await waitFor(() => expect(utils.getByTestId("viewer-filmstrip")).toBeTruthy());
    expect(
      utils.getByTestId(
        "viewer-filmstrip-33333333-3333-4333-8333-333333333333",
      ),
    ).toBeTruthy();
  });

  /**
   * Device-run report: "Lightbox does not seem to be implemented". It was — but
   * every caller guarded with `if (item.imageHash)`, and a camera-roll asset
   * has no image hash until it is hashed, so tapping one did nothing at all.
   */
  describe("local-only camera-roll assets", () => {
    beforeEach(() => {
      insertLocalAsset(t.db, { id: "L1", hash: null, uri: "ph://L1" });
      insertLocalAlbum(t.db, {
        id: "cam",
        backupSelection: 1,
        assetIds: ["L1"],
      });
      globalThis.__mockSearchParams = { id: "L1" };
    });

    it("opens by local asset id and renders from the camera-roll uri", () => {
      const { getByTestId } = renderWithDb(<PhotoViewerScreen />, t.db);
      const image = getByTestId("viewer-image-L1");
      expect(image).toBeTruthy();
      expect(image.props.source).toEqual({ uri: "ph://L1" });
    });

    it("hides server-only affordances and says why", async () => {
      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      // No server row → no action bar full of no-ops.
      expect(utils.queryByTestId("viewer-action-bar")).toBeNull();
      openSheet(utils);
      await waitFor(() =>
        expect(utils.getByTestId("viewer-local-only")).toBeTruthy(),
      );
      // Server-backed sections are replaced by one explanation, not by blanks.
      expect(utils.queryByTestId("viewer-camera-section")).toBeNull();
      expect(utils.queryByTestId("viewer-albums-section")).toBeNull();
    });

    it("still shows the photo's own date from the camera roll", async () => {
      const utils = renderWithDb(<PhotoViewerScreen />, t.db);
      openSheet(utils);
      await waitFor(() =>
        expect(utils.getByTestId("viewer-local-created")).toBeTruthy(),
      );
    });
  });
});
