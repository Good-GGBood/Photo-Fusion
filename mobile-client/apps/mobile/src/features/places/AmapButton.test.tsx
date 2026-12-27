import { fireEvent, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import { makeMockClient, renderWithProviders } from "@/test/test-utils";
import { AmapButton, nativeMaps, validMapKey } from "./AmapButton";
import { mapHtml } from "./map-html";
import { themes } from "@/theme/palettes";

jest.mock("react-native", () => {
  const rn = jest.requireActual<typeof import("react-native")>("react-native");
  Object.defineProperty(rn.NativeModules, "PhotoFusionMap", {
    configurable: true, value: { identity: jest.fn(), open: jest.fn(), read: jest.fn() },
  });
  return rn;
});

const group = { key: "lake", latitude: 30.25, longitude: 120.15, title: "West Lake", ids: ["private-id"] };
it("allows only a 32 character Android Key", () => {
  expect(validMapKey("1".repeat(32))).toBe(true);
  for (const invalid of ["", "1".repeat(31), " ".repeat(32), "a".repeat(31) + "/"]) {
    expect(validMapKey(invalid)).toBe(false);
  }
});
it("keeps private photo ids and online tiles out of the native offline map", () => {
  const html = mapHtml([group], themes.light, "photos", true);
  expect(html).toContain("window.photoMapResult");
  expect(html).not.toContain("tile.openstreetmap.org");
  expect(html).not.toContain("private-id");
  expect(html).not.toContain("webapi.amap.com");
});
it("provides a way back without initializing an unsupported SDK", async () => {
  const previous = Platform.OS;
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  try {
    if (!nativeMaps) throw new Error("Missing test bridge");
    jest.mocked(nativeMaps.identity).mockResolvedValue({ supported: false, name: "test", sha1: "" });
    const ui = renderWithProviders(<AmapButton groups={[group]} />, makeMockClient(jest.fn()));
    fireEvent.press(ui.getByTestId("amap-open"));
    await waitFor(() => expect(ui.getByTestId("amap-unsupported")).toBeTruthy());
    expect(nativeMaps.open).not.toHaveBeenCalled();
    fireEvent.press(ui.getByTestId("amap-close"));
    expect(ui.queryByTestId("amap-unsupported")).toBeNull();
  } finally { Object.defineProperty(Platform, "OS", { configurable: true, value: previous }); }
});
it("waits for consent, sends only pin coordinates and counts, and forgets a saved key", async () => {
  if (!nativeMaps) throw new Error("Missing test bridge");
  const previous = Platform.OS;
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  const key = "1".repeat(32);
  const onSelect = jest.fn();
  const open = jest.mocked(nativeMaps.open);
  jest.mocked(nativeMaps.identity).mockResolvedValue({ supported: true, name: "test", sha1: "00" });
  open.mockResolvedValueOnce(0).mockResolvedValueOnce(-1);
  try {
    const ui = renderWithProviders(<AmapButton groups={[group]} onSelect={onSelect} />, makeMockClient(jest.fn()));
    fireEvent.press(ui.getByTestId("amap-open"));
    const field = await ui.findByPlaceholderText("Android Key");
    fireEvent.changeText(field, key);
    expect(open).not.toHaveBeenCalled();
    fireEvent.press(ui.getByText(/Agree and open|同意并打开地图/));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(group));
    expect(open).toHaveBeenCalledWith(key, [[30.25, 120.15, 1]], expect.any(Boolean), true);
    fireEvent.press(ui.getByTestId("amap-open"));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent(ui.getByTestId("amap-open"), "longPress");
    fireEvent.press(await ui.findByText(/Remove key|清除密钥/));
    await waitFor(() => expect(ui.queryByTestId("amap-close")).toBeNull());
    fireEvent.press(ui.getByTestId("amap-open"));
    expect(await ui.findByPlaceholderText("Android Key")).toHaveDisplayValue("");
    expect(open).toHaveBeenCalledTimes(2);
  } finally { Object.defineProperty(Platform, "OS", { configurable: true, value: previous }); }
});
