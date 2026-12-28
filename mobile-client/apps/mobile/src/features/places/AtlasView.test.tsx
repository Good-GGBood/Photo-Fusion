import { act, fireEvent } from "@testing-library/react-native";
import { renderWithProviders, makeMockClient } from "@/test/test-utils";
import { AtlasView } from "./AtlasView";
import { MapPhoto } from "@librephotos/api-client";
import { mapGroups, mapPayload, type PhotoMapGroup } from "./map-html";

const api = makeMockClient(async () => { throw Error("Unexpected request"); });
const pins: PhotoMapGroup[] = [
  { key: "one", title: "Lake</script>", latitude: 30, longitude: 120, ids: ["private-id"] },
];

it("keeps one WebView document as device pages arrive, exposing only counts and escaped pin labels", () => {
  const ui = renderWithProviders(<AtlasView groups={[]} />, api);
  const web = ui.getByTestId("place-map-webview");
  const source: unknown = web.props.source;
  ui.rerender(<AtlasView groups={pins} />);
  expect(ui.getByTestId("place-map-webview").props.source).toBe(source);
  expect(mapPayload(pins)).not.toContain("private-id");
  expect(mapPayload(pins)).not.toContain("</script>");
});

it("replaces a dead renderer once, then waits for a manual retry", () => {
  const ui = renderWithProviders(<AtlasView groups={pins} />, api);
  const first = ui.getByTestId("place-map-webview");
  fireEvent(first, "renderProcessGone");
  const second = ui.getByTestId("place-map-webview");
  expect(second).not.toBe(first);
  fireEvent(second, "contentProcessDidTerminate");
  expect(ui.queryByTestId("place-map-webview")).toBeNull();
  fireEvent.press(ui.getByTestId("map-retry"));
  expect(ui.getByTestId("place-map-webview")).toBeTruthy();
});

it("waits for paint, only charging visible time against the recovery timer", () => {
  jest.useFakeTimers();
  try {
    const ui = renderWithProviders(<AtlasView groups={pins} visible={false} />, api);
    const first = ui.getByTestId("place-map-webview");
    fireEvent(first, "message", { nativeEvent: { data: '{"type":"ready"}' } });
    act(() => { jest.advanceTimersByTime(16000); });
    expect(ui.getByTestId("place-map-webview")).toBe(first);
    expect(ui.getByTestId("map-loading")).toBeTruthy();
    ui.rerender(<AtlasView groups={pins} />);
    act(() => { jest.advanceTimersByTime(16000); });
    const next = ui.getByTestId("place-map-webview");
    expect(next).not.toBe(first);
    fireEvent(next, "message", { nativeEvent: { data: '{"type":"painted"}' } });
    act(() => { jest.advanceTimersByTime(16000); });
    expect(ui.queryByTestId("map-loading")).toBeNull();
    expect(ui.getByTestId("place-map-webview")).toBe(next);
  } finally {
    jest.useRealTimers();
  }
});

it("uses the latest valid capture for the camera and the cover even in an unordered feed", () => {
  const photo = (id: number, latitude: number, date: string | null) => MapPhoto.parse({
    id: "12345678-1234-1234-1234-" + String(id).padStart(12, "0"),
    image_hash: "hash", aspectRatio: 1, latitude, longitude: 120, date, location: "area " + id,
  });
  const latest = photo(4, 32, "2026-01-02T00:30:00Z");
  const older = photo(2, 32, "2025-12-07");
  const groups = mapGroups([
    photo(1, 30, null), older, photo(3, 31, "2026-01-02T07:59:00+08:00"), latest, latest,
    { ...photo(5, 33, "2027-12-01"), latitude: NaN }, photo(6, 34, "undated"),
  ]);
  expect(groups.map(g => g.latitude)).toEqual([32, 31, 30, 34]);
  expect(groups[0]).toMatchObject({ coverId: latest.id, title: "area 4", ids: [older.id, latest.id] });
  expect(mapPayload(groups)).not.toContain(latest.id);
  expect(mapPayload(groups)).not.toContain("latest");
});
