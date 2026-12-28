import { act, fireEvent } from "@testing-library/react-native";
import { renderWithProviders, makeMockClient } from "@/test/test-utils";
import { AtlasView } from "./AtlasView";
import { mapPayload, type PhotoMapGroup } from "./map-html";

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
