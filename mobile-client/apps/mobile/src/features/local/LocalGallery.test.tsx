import { AppState, Dimensions, Platform, Pressable, type AppStateStatus } from "react-native";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { useSettingsStore } from "@/stores/settings";
import { themes } from "@/theme";
import { useAuthStore } from "@/stores/auth";
import { makeMockClient, mockRouter, renderWithDb, renderWithProviders } from "@/test/test-utils";
import type { MediaAsset, MediaPage, MediaProvider } from "@/sync/device/types";
import { createExpoMediaProvider } from "@/sync/device/expo-media-provider";
import { textRequest, deviceId } from "./PhoneSearch";
import { TimelineScreen } from "@/features/timeline/TimelineScreen";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { createTestDb } from "@/db/test-db";
import { SourceSwitch, nextTap, swipeScope } from "./SourceSwitch";
import { LibraryTab, SourceProvider } from "./LibraryTab";
import ProfileRoute from "@/app/(tabs)/profile";
import BackupRoute from "@/app/(tabs)/profile/backup";
import SettingsRoute from "@/app/(tabs)/profile/settings";
import { LocalGallery } from "./LocalGallery";
import { matchLocal, reader, toItem } from "./useDeviceGallery";

// Jest has no native gesture installer. Only replace the modal root.
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual<typeof import("react-native-gesture-handler")>("react-native-gesture-handler"),
  GestureHandlerRootView: jest.requireActual<typeof import("react-native")>("react-native").View,
}));
jest.mock("@/sync/device/expo-media-provider", () => {
  const provider = {
    getAssets: jest.fn(),
    getAlbums: jest.fn(),
    getPermissions: jest.fn(),
    requestPermissions: jest.fn(),
    addChangeListener: jest.fn(() => ({ remove: jest.fn() })),
  };
  return { createExpoMediaProvider: () => provider };
});
const api = jest.mocked(createExpoMediaProvider());
const file = (id: string): MediaAsset => ({
  id,
  uri: "content://media/" + id,
  filename: id + ".jpg",
  width: 100,
  height: 50,
  type: "image",
  duration: 0,
  creationTime: new Date(2026, 6, 8).getTime(),
  modificationTime: 0,
});
const page = (...ids: string[]): MediaPage => ({
  assets: ids.map(file),
  hasNextPage: false,
  totalCount: ids.length,
  endCursor: "",
});
const blocked = { granted: false, accessPrivileges: "none", canAskAgain: true } as const;
const allowed = { granted: true, accessPrivileges: "all", canAskAgain: true } as const;
const network = jest.fn(async () => {
  throw new Error("device view must not request a server");
});
function mount(page?: import("./LocalGallery").Page) {
  return renderWithProviders(<LocalGallery page={page} />, makeMockClient(network));
}
beforeEach(() => {
  jest.clearAllMocks();
  useAuthStore.setState({ status: "unauthenticated", userId: null });
  api.getPermissions.mockReset().mockResolvedValue(allowed);
  api.getAssets.mockReset().mockResolvedValue(page("one", "two"));
  api.getAlbums.mockResolvedValue([{ id: "a", assetCount: 2, title: "Camera" }]);
});
afterEach(() => expect(network).not.toHaveBeenCalled());

test("guest search and Profile backup help work without a computer session", async () => {
  const ui = mount("search");
  fireEvent.changeText(await ui.findByTestId("local-query"), "two");
  await ui.findByTestId("tile-device-two");
  expect(ui.queryByTestId("tile-device-one")).toBeNull();
  fireEvent.press(ui.getByTestId("local-clear"));
  expect(ui.getByTestId("local-query")).toBeTruthy();
  expect(ui.queryByTestId("local-tab-more")).toBeNull();
  ui.unmount();
  api.getPermissions.mockClear();
  const backup = renderWithProviders(<BackupRoute />, makeMockClient(network));
  expect(backup.getByTestId("offline-backup")).toBeTruthy();
  expect(backup.queryByTestId("local-account")).toBeNull();
  fireEvent.press(backup.getByTestId("backup-connect"));
  expect(mockRouter().push).toHaveBeenCalledWith("/login");
  expect(api.getPermissions).not.toHaveBeenCalled();
  expect(useAuthStore.getState().userId).toBeNull();
});

test("an explicit handoff seeds phone search only once and never sends edits back to the computer", async () => {
  const db = createTestDb();
  const ui = renderWithDb(
    <SourceProvider><LibraryTab page="search">{choose =>
      <><SourceSwitch /><Pressable testID="handoff" onPress={() => choose("two")} /></>
    }</LibraryTab></SourceProvider>, db.db, makeMockClient(network));
  expect(api.getPermissions).not.toHaveBeenCalled();
  fireEvent.press(ui.getByTestId("handoff"));
  await ui.findByTestId("tile-device-two");
  expect(ui.getByTestId("local-query").props.value).toBe("two");
  expect(ui.queryByTestId("tile-device-one")).toBeNull();
  fireEvent.changeText(ui.getByTestId("local-query"), "one");
  fireEvent.press(ui.getByTestId("source-library"));
  fireEvent.press(ui.getByTestId("source-phone"));
  expect((await ui.findByTestId("local-query")).props.value).toBe("");
  ui.unmount(); db.close();
});

test("search dispatch and device handles respect scope", () => {
  expect(textRequest("  红色 bus ")).toEqual({ mode: "cn", query: "红色 bus" });
  expect(textRequest("bus")).toEqual({ mode: "en", query: "bus" });
  expect(textRequest("ocr: Photo")).toEqual({ mode: "ocr", query: "Photo" });
  expect(textRequest("文字：杭州")).toEqual({ mode: "ocr", query: "杭州" });
  expect(textRequest("OCR:")).toBeUndefined();
  const item = toItem(file("426"));
  if (!item) throw Error("Expected device image");
  expect(deviceId(item)).toBe("426");
  expect(deviceId({ ...item, type: "video" })).toBeUndefined();
  expect(deviceId({ ...item, key: "remote-426" })).toBeUndefined();
  expect(deviceId({ ...item, key: "device-../photo" })).toBeUndefined();
});

test("launch without permission never prompts or scans until a user action", async () => {
  api.getPermissions.mockResolvedValue(blocked);
  let ui = mount();
  const button = await ui.findByTestId("local-allow");
  expect(button).toHaveStyle({ minHeight: 44 });
  expect(ui.queryByTestId("local-title")).toBeNull();
  expect(api.getAssets).not.toHaveBeenCalled();
  expect(api.requestPermissions).not.toHaveBeenCalled();
  expect(ui.queryByTestId("local-connect")).toBeNull();
  expect(ui.queryByTestId("local-account")).toBeNull();
  ui.unmount();
  ui = renderWithProviders(<ProfileRoute />, makeMockClient(network));
  fireEvent.press(ui.getByTestId("local-account"));
  expect(mockRouter().push).toHaveBeenCalledWith("/login");
  expect(useAuthStore.getState().userId).toBeNull();
});
test("guest Profile links to backup and settings without starting a scan or mounting the mirror", () => {
  const ui = renderWithProviders(<ProfileRoute />, makeMockClient(network));
  fireEvent.press(ui.getByTestId("profile-backup"));
  expect(mockRouter().push).toHaveBeenCalledWith("/profile/backup");
  fireEvent.press(ui.getByTestId("profile-settings-link"));
  expect(mockRouter().push).toHaveBeenCalledWith("/profile/settings");
  expect(ui.queryByTestId("sync-status-link")).toBeNull();
  expect(ui.queryByTestId("logout-button")).toBeNull();
  ui.unmount();
  const settings = renderWithProviders(<SettingsRoute />, makeMockClient(network));
  expect(settings.getByTestId("theme-system")).toBeTruthy();
  expect(settings.getByTestId("welcome-language-en")).toBeTruthy();
  expect(api.getPermissions).not.toHaveBeenCalled();
});

test("Photos starts with the library controls and only Profile offers Connect", async () => {
  let ui = mount();
  await ui.findByTestId("local-grid");
  expect(ui.queryByTestId("local-title")).toBeNull();
  expect(ui.getByTestId("local-total")).toBeTruthy();
  expect(ui.getByTestId("photo-layout")).toBeTruthy();
  expect(ui.getByTestId("local-search")).toBeTruthy();
  expect(ui.queryByTestId("local-connect")).toBeNull();
  expect(ui.queryByTestId("local-account")).toBeNull();
  ui.unmount();
  ui = mount("albums");
  await ui.findByTestId("local-folders");
  expect(ui.getByTestId("local-title")).toBeTruthy();
  expect(ui.queryByTestId("local-connect")).toBeNull();
  expect(ui.queryByTestId("local-account")).toBeNull();
  ui.unmount();
  ui = renderWithProviders(<ProfileRoute />, makeMockClient(network));
  expect(ui.queryByTestId("local-connect")).toBeNull();
  expect(ui.getAllByTestId("local-account")).toHaveLength(1);
  ui.unmount();
  ui = mount("photos");
  await ui.findByTestId("local-grid");
  expect(ui.queryByTestId("local-title")).toBeNull();
  expect(ui.queryByTestId("local-account")).toBeNull();
});
test("granting selected photos renders the device timeline with no database or upload badges", async () => {
  api.getPermissions
    .mockResolvedValueOnce(blocked)
    .mockResolvedValue({ ...allowed, accessPrivileges: "limited" });
  api.requestPermissions.mockResolvedValue(allowed);
  const ui = mount();
  fireEvent.press(await ui.findByTestId("local-allow"));
  await ui.findByTestId("local-limited");
  expect(ui.getByTestId("tile-device-one")).toBeTruthy();
  expect(ui.queryByTestId("local-badge-device-one")).toBeNull();
  fireEvent.press(ui.getByTestId("tile-device-one"));
  expect(ui.getByTestId("local-filename").props.children).toBe("one.jpg");
  const entry = () => ui.getByTestId("local-viewer-entrance");
  expect(entry().props.pointerEvents).toBe("none");
  fireEvent(ui.getByTestId("local-photo"), "display");
  expect(entry().props.pointerEvents).toBe("auto");
  const previous = useSettingsStore.getState().theme;
  try {
    act(() => useSettingsStore.setState({ theme: "tide" }));
    expect(entry()).toHaveStyle({ backgroundColor: themes.tide.background });
    expect(ui.getByTestId("viewer-top-bar")).toHaveStyle({ backgroundColor: themes.tide.card });
    expect(ui.getByTestId("viewer-footer")).toHaveStyle({ backgroundColor: themes.tide.card });
    expect(ui.getByTestId("local-filename")).toHaveStyle({ color: themes.tide.text });
  } finally {
    act(() => useSettingsStore.setState({ theme: previous }));
  }
  fireEvent.press(ui.getByTestId("local-close"));
  expect(ui.queryByTestId("local-viewer")).toBeNull();
});
test("search fetches the next page, ignores duplicates and restores all results on clear", async () => {
  api.getAssets.mockResolvedValueOnce({ ...page("one"), hasNextPage: true, endCursor: "one" });
  const ui = mount();
  fireEvent.press(await ui.findByTestId("local-search"));
  fireEvent.changeText(ui.getByTestId("local-query"), "TWO");
  await ui.findByTestId("tile-device-two");
  expect(ui.queryByTestId("tile-device-one")).toBeNull();
  expect(api.getAssets).toHaveBeenLastCalledWith(expect.objectContaining({ after: "one" }));
  fireEvent.press(ui.getByTestId("tile-device-two"));
  expect(ui.getByTestId("local-filename").props.children).toBe("two.jpg");
  fireEvent.press(ui.getByTestId("local-close"));
  expect(ui.getByTestId("local-query").props.value).toBe("TWO");
  fireEvent.press(ui.getByTestId("local-clear"));
  expect(ui.getAllByTestId("tile-device-one")).toHaveLength(1);
});
test("album scope and account shortcut never change the active session", async () => {
  useAuthStore.setState({ status: "authenticated", userId: 7 });
  const ui = mount("albums");
  fireEvent.press(await ui.findByTestId("local-album-a"));
  await ui.findByTestId("tile-device-one");
  expect(api.getAssets).toHaveBeenLastCalledWith(expect.objectContaining({ albumId: "a", first: 120 }));
  expect(ui.queryByTestId("local-connect")).toBeNull();
  expect(ui.queryByTestId("local-account")).toBeNull();
  expect(mockRouter().back).not.toHaveBeenCalled();
  expect(useAuthStore.getState().userId).toBe(7);
});
test("empty library, error recovery, and returning after permission revocation", async () => {
  api.getAssets.mockRejectedValueOnce(new Error("read")).mockResolvedValueOnce(page());
  const ui = mount();
  fireEvent.press(await ui.findByTestId("local-retry"));
  fireEvent.press(await ui.findByTestId("local-reload"));
  await ui.findByTestId("tile-device-one");
  api.getPermissions.mockResolvedValue({ ...blocked, canAskAgain: false });
  await act(async () => {
    api.addChangeListener.mock.calls.at(-1)?.[0]();
  });
  await waitFor(() => expect(ui.getByTestId("local-allow")).toBeTruthy());
  expect(ui.queryByTestId("tile-device-one")).toBeNull();
});
test("stale results are discarded and a looping cursor terminates", async () => {
  let finish: (value: MediaPage) => void = () => {};
  const source: MediaProvider = {
    ...api,
    getAssets: () =>
      new Promise((done) => {
        finish = done;
      }),
  };
  const emit = jest.fn();
  const old = reader(source, undefined, false, emit);
  const waiting = old.start();
  await Promise.resolve();
  old.stop();
  emit.mockClear();
  finish(page("old"));
  await waiting;
  expect(emit).not.toHaveBeenCalled();
  api.getAssets.mockResolvedValue({ ...page("one"), hasNextPage: true, endCursor: "same" });
  const live = reader(api, undefined, false, emit);
  await live.start();
  live.next();
  live.next();
  await Promise.resolve();
  expect(api.getAssets).toHaveBeenCalledTimes(2);
  expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ failed: true, more: false }));
});
test("only system URIs are displayed and local calendar dates are searchable", () => {
  expect(toItem({ ...file("bad"), uri: "https://example.invalid/private" })).toBeNull();
  const item = toItem(file("ok"));
  if (!item) throw Error("missing");
  expect(matchLocal([item], "2026/07/08")).toEqual([item]);
});

test("the offline gallery switches the native paging order and type without requesting an account", async () => {
  const ui = mount();
  const menu = await ui.findByTestId("photo-layout");
  fireEvent.press(menu);
  fireEvent.press(ui.getByTestId("sort-added"));
  fireEvent.press(ui.getByTestId("sort-asc"));
  fireEvent.press(ui.getByTestId("browse-filter"));
  expect(ui.queryByTestId("filter-favorite")).toBeNull();
  fireEvent.press(ui.getByTestId("filter-video"));
  await waitFor(() => expect(api.getAssets).toHaveBeenCalledWith(expect.objectContaining({
    ascending: true, byAddedTime: true, mediaType: "video", after: undefined,
  })));
  const asset = { ...file("test"), addedTime: new Date(2026, 10, 1).getTime() };
  expect(toItem(asset, true)).toMatchObject({ day: "2026-11-01", timestamp: asset.creationTime });
});

test("Android supports multi-selection and viewer sending without an account", async () => {
  const os = Platform.OS;
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  try {
    const ui = mount();
    const first = await ui.findByTestId("tile-device-one");
    fireEvent(first, "longPress");
    fireEvent.press(ui.getByTestId("tile-device-two"));
    expect(ui.getByTestId("local-selection-count")).toHaveTextContent("2 selected");
    expect(ui.getByTestId("send-photos")).toBeTruthy();
    expect(ui.queryByTestId("local-viewer")).toBeNull();
    fireEvent.press(ui.getByTestId("local-selection-cancel"));
    expect(ui.queryByTestId("send-photos")).toBeNull();
    fireEvent.press(ui.getByTestId("tile-device-two"));
    expect(ui.getByTestId("local-filename")).toHaveTextContent("two.jpg");
    expect(ui.getByTestId("send-photos")).toBeTruthy();
  } finally {
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  }
});

async function withAppState(run: (change: (value: AppStateStatus) => Promise<void>) => Promise<void>) {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const sub = jest.spyOn(AppState, "addEventListener");
  const originalListener = sub.getMockImplementation();
  sub.mockImplementation((event, listener) => {
    const change = listener as (state: AppStateStatus) => void;
    if (event === "change") listeners.add(change);
    return { remove: () => { listeners.delete(change); } };
  });
  const state = (value: AppStateStatus) => act(async () => { listeners.forEach(callback => callback(value)); });
  try {
    await run(state);
  } finally {
    if (originalListener) sub.mockImplementation(originalListener);
    else sub.mockRestore();
  }
}

test("a map picker survives an activity round trip and still drops revoked media", () =>
  withAppState(async state => {
    const ui = mount();
    fireEvent.press(await ui.findByTestId("local-map"));
    const original = await ui.findByTestId("device-map");
    api.getAssets.mockClear();
    await state("background");
    expect(ui.getByTestId("device-map")).toBe(original);
    await state("active");
    await waitFor(() => expect(api.getAssets).toHaveBeenCalledTimes(1));
    expect(ui.getByTestId("device-map")).toBe(original);
    api.getPermissions.mockResolvedValue(blocked);
    await state("background");
    await state("active");
    await ui.findByTestId("local-allow");
    expect(ui.queryByTestId("device-map")).toBeNull();
    expect(api.getAssets).toHaveBeenCalledTimes(1);
  }));

test("short handoff keeps the actual swiped slide and defers insertions until close", () =>
  withAppState(async state => {
    const ui = mount();
    fireEvent.press(await ui.findByTestId("tile-device-one"));
    const pager = ui.getByTestId("local-viewer");
    fireEvent(pager, "momentumScrollEnd", { nativeEvent: { contentOffset: { x: Dimensions.get("window").width } } });
    expect(ui.getByTestId("local-filename")).toHaveTextContent("two.jpg");
    api.getAssets.mockClear();
    await state("inactive");
    await state("background");
    api.getAssets.mockResolvedValue(page("new", "one", "two"));
    await state("active");
    await state("active");
    expect(api.getAssets).toHaveBeenCalledTimes(1);
    expect(ui.getByTestId("local-viewer")).toBe(pager);
    expect(ui.getByTestId("local-filename")).toHaveTextContent("two.jpg");
    fireEvent.press(ui.getByTestId("local-close"));
    await ui.findByTestId("tile-device-new");
  }));

test("search retains its second page and rechecks just the head on an unchanged resume", () =>
  withAppState(async state => {
    api.getAssets.mockImplementation(async query => query.after ? page("two") :
      { ...page("one"), totalCount: 2, hasNextPage: true, endCursor: "one" });
    const ui = mount("search");
    fireEvent.changeText(await ui.findByTestId("local-query"), "two");
    const tile = await ui.findByTestId("tile-device-two");
    api.getAssets.mockClear();
    await state("background");
    await state("active");
    expect(ui.getByTestId("local-query").props.value).toBe("two");
    expect(ui.getByTestId("tile-device-two")).toBe(tile);
    expect(api.getAssets).toHaveBeenCalledTimes(1);
  }));

test("multi-selection survives a quick interruption but expires from the first inactive event", () =>
  withAppState(async state => {
    const os = Platform.OS;
    Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
    try {
      const ui = mount();
      fireEvent(await ui.findByTestId("tile-device-one"), "longPress");
      await state("background");
      await state("active");
      expect(ui.getByTestId("local-selection-count")).toHaveTextContent("1 selected");
      const now = Date.now();
      const clock = jest.spyOn(Date, "now").mockReturnValue(now);
      try {
        await state("inactive");
        clock.mockReturnValue(now + 30 * 60_000);
        await state("background");
        await state("active");
        expect(ui.queryByTestId("local-selection-count")).toBeNull();
      } finally { clock.mockRestore(); }
    } finally {
      Object.defineProperty(Platform, "OS", { configurable: true, value: os });
    }
  }));

test("a late probe cannot restore a viewer after permission is withdrawn", () =>
  withAppState(async state => {
    const ui = mount();
    fireEvent.press(await ui.findByTestId("tile-device-one"));
    let finish!: (value: MediaPage) => void;
    api.getAssets.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await state("background");
    await state("active");
    await state("background");
    api.getPermissions.mockResolvedValue(blocked);
    await state("active");
    await act(async () => finish(page("private")));
    expect(ui.queryByTestId("local-viewer")).toBeNull();
    expect(ui.queryByTestId("tile-device-private")).toBeNull();
    expect(ui.getByTestId("local-allow")).toBeTruthy();
  }));

test("tap, drag, cancel and persistence of the compact switch", () => {
  expect(swipeScope("phone", 80, 1)).toBe("both");
  expect(swipeScope("both", 25, 1)).toBe("library");
  expect(swipeScope("library", -65, 7)).toBe("both");
  expect(swipeScope("both", -53, 5)).toBe("phone");
  expect(swipeScope("phone", -25, 0)).toBe("phone");
  expect(swipeScope("both", 5, 1)).toBe("both");
  expect(swipeScope("both", -20, 32)).toBe("both");
  expect(nextTap("phone", "phone")).toBe("both");
  const db = createTestDb();
  const mountScope = () => renderWithDb(<SourceProvider><SourceSwitch /></SourceProvider>, db.db);
  let ui = mountScope();
  try {
    expect(ui.queryByTestId("source-cross")).toBeNull();
    fireEvent.press(ui.getByTestId("source-library"));
    expect(ui.getByTestId("source-cross")).toBeTruthy();
    ui.unmount();
    ui = mountScope();
    expect(ui.getByTestId("source-both")).toHaveProp("accessibilityState", { selected: true });
    fireEvent.press(ui.getByTestId("source-phone"));
    expect(ui.queryByTestId("source-cross")).toBeNull();
    fireEvent.press(ui.getByTestId("source-both"));
    expect(ui.getByTestId("source-cross")).toBeTruthy();
  } finally {
    ui.unmount(); db.close();
  }
});

test.each([true, false])("switches live timeline with phone permission %s and no permission prompt", async granted => {
  const db = createTestDb();
  api.getPermissions.mockResolvedValue(granted ? allowed : blocked);
  seedRemotePhotos(db.db, [remotePhoto({ id: "remote", imageHash: "hash", timestamp: 12345 })]);
  const ui = renderWithDb(<SourceProvider><TimelineScreen /></SourceProvider>, db.db);
  try {
    const localId = granted ? "tile-device-one" : "source-permission";
    await ui.findByTestId("tile-remote");
    const list = ui.getByTestId("timeline-list");
    expect(ui.queryByTestId(localId)).toBeNull();
    fireEvent.press(ui.getByTestId("source-phone"));
    await ui.findByTestId(localId);
    expect(ui.queryByTestId("tile-remote")).toBeNull();
    fireEvent.press(ui.getByTestId("source-both"));
    await ui.findByTestId("tile-remote");
    expect(ui.getByTestId(localId)).toBeTruthy();
    if (granted) expect(ui.getByTestId("timeline-list")).toBe(list);
    fireEvent.press(ui.getByTestId("source-library"));
    expect(ui.queryByTestId(localId)).toBeNull();
    expect(ui.getByTestId("tile-remote")).toBeTruthy();
    expect(api.requestPermissions).not.toHaveBeenCalled();
    expect(api.getAssets).toHaveBeenCalledTimes(granted ? 1 : 0);
  } finally {
    ui.unmount();
    db.close();
  }
});
