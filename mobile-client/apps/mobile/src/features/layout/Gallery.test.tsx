import { isRecord } from "@/lib/guards";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { useSettingsStore } from "@/stores/settings";
import { useAuthStore } from "@/stores/auth";
import { renderWithDb, mockRouter, makeMockClient, jsonResponse } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { TimelineScreen } from "@/features/timeline/TimelineScreen";
import { PlaceMapScreen } from "@/features/places/PlaceMapScreen";
import { ThemePicker } from "@/features/settings/ThemePicker";
import { customThemes, themes } from "@/theme/palettes";
import { layouts, photoBlocks } from "./geometry";
import { parsePreference, useLayoutStore } from "./preference";

jest.mock("react-native-webview", () => ({ __esModule: true, default: "WebView" }));
jest.mock("@/sync/run", () => ({ runSync: jest.fn(async () => undefined) }));
let db: TestDb;
beforeEach(() => {
  db = createTestDb();
  useAuthStore.setState({ userId: 42 });
  useSettingsStore.setState({ serverUrl: "https://test.local", theme: "system", themeReady: true });
  useLayoutStore.setState({ hydrated: true, preference: { layout: "tiles", density: 3 } });
});
afterEach(() => { db.close(); });

it("switches layout and size without changing photo identity, selection or navigation", async () => {
  const first = remotePhoto({ id: "a", fileName: "Blue.jpg", searchLocation: "Oslo", aspectRatio: 1.6 });
  seedRemotePhotos(db.db, [first, remotePhoto({ id: "b", aspectRatio: 0.5 })]);
  const ui = renderWithDb(<TimelineScreen />, db.db);
  fireEvent.press(ui.getByTestId("timeline-map"));
  expect(mockRouter().push).toHaveBeenCalledWith("/photos/map");
  fireEvent.press(ui.getByTestId("timeline-filmstrip"));
  expect(mockRouter().push).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/photo/[id]" }));
  for (const layout of layouts) {
    fireEvent.press(ui.getByTestId("photo-layout"));
    fireEvent.press(ui.getByTestId("layout-size-4"));
    fireEvent.press(ui.getByTestId("layout-" + layout));
    expect(ui.getByTestId("tile-a")).toBeTruthy();
    expect(Boolean(ui.queryByTestId("card-a"))).toBe(layout === "cards");
    if (layout === "cards") expect(ui.getByText("Blue.jpg")).toBeTruthy();
  }
  fireEvent(ui.getByTestId("tile-a"), "longPress");
  fireEvent.press(ui.getByTestId("photo-layout"));
  fireEvent.press(ui.getByTestId("layout-cards"));
  expect(ui.getByTestId("select-mark-a")).toBeTruthy();
  expect(ui.queryByTestId("timeline-map")).toBeNull();
  expect(parsePreference("bad")).toEqual({ layout: "tiles", density: 3 });
  expect(parsePreference('{"layout":"cards","density":4}')).toEqual({ layout: "cards", density: 4 });
});

it.each(layouts)("keeps %s bounded and ordered across phone/tablet and bad metadata", layout => {
  const items = Array.from({ length: 133 }, (_, i) => ({
    key: String(i), type: "image", imageHash: null, localUri: "file:///test", photoId: null,
    dominantColor: null, aspectRatio: [0, 2.5, 0.33, NaN, null, 0.6, Infinity, 1][i%8],
  }));
  for (const width of [320, 390, 840]) for (const size of [2, 3, 4] as const) {
    const blocks = photoBlocks(items, width, layout, size);
    expect(blocks.flatMap(row => row.cells.map(c => c.item.key))).toEqual(items.map(item => item.key));
    for (const block of blocks) {
      expect(block.cells.every(c => c.width > 0 && c.height > 0 && c.x + c.width <= width + 0.01 &&
        c.y >= 0 && c.y + c.height <= block.height + 0.01)).toBe(true);
    }
  }
});

it("filters hidden photos, groups coordinates and limits the viewer to the chosen pin", async () => {
  const photos = [1, 2, 3, 4].map(n => ({
    id: "11111111-1111-4111-8111-11111111111" + n, image_hash: "hash" + n,
    aspectRatio: 1.2, latitude: n > 2 ? n : 0, longitude: 12, location: "Location " + n, type: "image",
  }));
  seedRemotePhotos(db.db, [remotePhoto({ id: photos[3].id, hidden: true })]);
  const api = makeMockClient(async url => url.includes("photos/map") ? jsonResponse({ results: photos }) : jsonResponse({}, 404));
  const ui = renderWithDb(<PlaceMapScreen fromPhotos />, db.db, api);
  const web = await ui.findByTestId("place-map-webview");
  const source: unknown = web.props.source;
  if (!isRecord(source) || typeof source.html !== "string") throw new Error("Missing map HTML");
  expect(source.html).not.toContain(photos[0].id);
  expect(source.html).not.toContain("Location 4");
  fireEvent(web, "message", { nativeEvent: { data: JSON.stringify({ type: "select", key: "unknown" }) } });
  expect(ui.queryByTestId("place-map-photos")).toBeNull();
  fireEvent(web, "message", { nativeEvent: { data: JSON.stringify({ type: "select", key: "0.000000,12.000000" }) } });
  expect(ui.getByTestId("tile-" + photos[1].id)).toBeTruthy();
  expect(ui.queryByTestId("tile-" + photos[2].id)).toBeNull();
  fireEvent.press(ui.getByTestId("tile-" + photos[1].id));
  const route: unknown = mockRouter().push.mock.calls.at(-1)?.[0];
  if (!isRecord(route) || !isRecord(route.params)) throw new Error("Missing viewer parameters");
  expect(route.params.id).toBe("hash2");
  expect(typeof route.params.vc).toBe("string");
  fireEvent.press(ui.getByTestId("place-map-back"));
  fireEvent.press(ui.getByTestId("place-map-switch"));
  fireEvent.changeText(ui.getByTestId("place-filter"), "location 3");
  expect(ui.getByTestId("place-group-0")).toBeTruthy();
  expect(ui.queryByTestId("place-group-1")).toBeNull();
});

it("has an explicit no-GPS state", async () => {
  const api = makeMockClient(async url => url.includes("photos/map") ? jsonResponse({ results: [] }) : jsonResponse({}, 404));
  const ui = renderWithDb(<PlaceMapScreen />, db.db, api);
  expect(await ui.findByTestId("place-map-empty")).toBeTruthy();
  expect(ui.queryByTestId("place-map-webview")).toBeNull();
});

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = parseInt(hex.slice(i*2+1,i*2+3), 16) / 255;
    return sum + weight * (c <= .04045 ? c / 12.92 : ((c + .055)/1.055)**2.4);
  }, 0);
}

it.each(customThemes)("stores %s and keeps small text legible", async choice => {
  const ui = renderWithDb(<ThemePicker />, db.db);
  fireEvent.press(ui.getByTestId("theme-" + choice));
  await waitFor(() => expect(useSettingsStore.getState().theme).toBe(choice));
  await act(async () => {
    useSettingsStore.setState({ theme: "system", themeReady: false });
    await useSettingsStore.getState().hydrateTheme();
  });
  expect(useSettingsStore.getState().theme).toBe(choice);
  const c = themes[choice];
  for (const bg of [c.background,c.card,c.brand]) {
    for (const color of bg === c.brand ? [c.onBrand] : [c.text,c.muted,c.brand]) {
      const pair = [luminance(bg),luminance(color)];
      expect((Math.max(...pair)+.05)/(Math.min(...pair)+.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
});
