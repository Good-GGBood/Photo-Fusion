import { fireEvent, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import { makeMockClient, renderWithProviders } from "@/test/test-utils";
import { AmapButton, nativeMaps, validMapKey } from "./AmapButton";
import { pointUri, isAmapPage } from "./AmapOnline";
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
it("sends one valid GPS coordinate without private metadata and blocks navigation outside AMap", () => {
  const link = pointUri(group);
  expect(link).toContain("position=120.150000,30.250000");
  expect(link).toContain("coordinate=wgs84&callnative=0");
  for (const field of [group.title, group.key, group.ids[0]]) expect(link).not.toContain(field);
  expect(pointUri({ ...group, latitude: NaN })).toBe(pointUri());
  expect(pointUri({ ...group, longitude: -181 })).toBe(pointUri());
  expect(isAmapPage(link)).toBe(true);
  expect(isAmapPage("https://m.amap.com/share/")).toBe(true);
  for (const url of ["http://m.amap.com/", "https://m.amap.com.fake.test/", "intent://go", "file:///a",
    "https://www.amap.com@bad.test/", "amapuri://map", "javascript:void(0)"]) expect(isAmapPage(url)).toBe(false);
});
it("shows an in-gallery sample, then a chosen location and matching photos without the native SDK", async () => {
  const previous = Platform.OS;
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  try {
    if (!nativeMaps) throw new Error("Missing test bridge");
    jest.mocked(nativeMaps.identity).mockResolvedValue({ supported: false, name: "test", sha1: "" });
    const onSelect = jest.fn();
    const ui = renderWithProviders(<AmapButton groups={[group]} onSelect={onSelect} />, makeMockClient(jest.fn()));
    fireEvent.press(ui.getByTestId("amap-open"));
    const sample = await ui.findByTestId("amap-web");
    expect(sample).toHaveProp("source", { uri: pointUri() });
    expect(nativeMaps.open).not.toHaveBeenCalled();
    expect(ui.queryByTestId("amap-photos")).toBeNull();
    fireEvent.press(ui.getByTestId("amap-places"));
    fireEvent.press(ui.getByTestId("amap-place-0"));
    expect(ui.getByTestId("amap-web")).toHaveProp("source", { uri: pointUri(group) });
    fireEvent(ui.getByTestId("amap-web"), "error");
    fireEvent.press(ui.getByTestId("amap-retry"));
    fireEvent.press(ui.getByTestId("amap-photos"));
    expect(onSelect).toHaveBeenCalledWith(group);
    expect(ui.queryByTestId("amap-web")).toBeNull();
    fireEvent.press(ui.getByTestId("amap-open"));
    fireEvent.press(await ui.findByTestId("amap-close"));
    expect(ui.queryByTestId("amap-web")).toBeNull();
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
    fireEvent.press(await ui.findByTestId("amap-native"));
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
    fireEvent.press(await ui.findByTestId("amap-native"));
    expect(await ui.findByPlaceholderText("Android Key")).toHaveDisplayValue("");
    expect(open).toHaveBeenCalledTimes(2);
  } finally { Object.defineProperty(Platform, "OS", { configurable: true, value: previous }); }
});
