import { Platform } from "react-native";
import { render } from "@testing-library/react-native";
import { PhotoTile, type GridItem } from "./PhotoTile";
import { thumbPath } from "@/sync/thumbs";

jest.mock("@/db/provider", () => ({ useDb: () => ({}) }));
jest.mock("@/sync/thumbs", () => ({ thumbPath: jest.fn(() => null) }));
jest.mock("expo-image", () => ({
  Image: (props: Record<string, unknown>) => {
    const React = jest.requireActual<typeof import("react")>("react");
    const { View } = jest.requireActual<typeof import("react-native")>("react-native");
    return React.createElement(View, props);
  },
}));

const item: GridItem = { key: "test", photoId: "photo-1", imageHash: "pf_fixture_1",
  type: "image", dominantColor: null, localUri: null };
const base = "http://192.0.2.10:8000";
beforeEach(() => jest.mocked(thumbPath).mockReset().mockReturnValue(null));

it("waits for an account header before starting a protected image request", () => {
  const ui = render(<PhotoTile item={item} size={100} serverAddress={base} headers={{}} />);
  expect(ui.getByTestId("thumb-test").props.source).toBeUndefined();
  expect(ui.getByTestId("thumb-test").props.cachePolicy).toBe("disk");
  ui.rerender(<PhotoTile item={item} size={100} serverAddress={base} headers={{ Authorization: "Bearer synthetic" }} />);
  expect(ui.getByTestId("thumb-test").props.source).toMatchObject({
    uri: base + "/media/square_thumbnails/pf_fixture_1", headers: { Authorization: "Bearer synthetic" },
  });
});

it("keeps local originals visible without a network token", () => {
  const ui = render(<PhotoTile item={{ ...item, localUri: "content://media/fixture" }}
    size={100} serverAddress={base} headers={{}} />);
  expect(ui.getByTestId("thumb-test").props.source).toMatchObject({ uri: "content://media/fixture" });
});

it("keeps downloaded thumbnails visible without a network token", () => {
  jest.mocked(thumbPath).mockReturnValue("file:///cache/test.jpg");
  const ui = render(<PhotoTile item={item} size={100} serverAddress={base} headers={{}} />);
  expect(ui.getByTestId("thumb-test").props.source).toMatchObject({ uri: "file:///cache/test.jpg" });
  expect(ui.getByTestId("thumb-test").props.cachePolicy).toBe("memory");
  expect(ui.getByTestId("thumb-test").props.transition).toBe(0);
});

it("renders an Android cached file without network headers and resets on reuse", () => {
  const os = Platform.OS;
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  try {
    jest.mocked(thumbPath).mockReturnValue("file:///cache/test.jpg");
    const props = { size: 100, serverAddress: base, headers: { Accept: "image/*" } };
    const ui = render(<PhotoTile {...props} item={item} />);
    expect(ui.getByTestId("thumb-test").props.source).toEqual({ uri: "file:///cache/test.jpg" });
    expect(ui.getByTestId("thumb-test").props.fadeDuration).toBe(0);
    jest.mocked(thumbPath).mockReturnValue(null);
    ui.rerender(<PhotoTile {...props} item={{ ...item, key: "other", photoId: "new" }} />);
    expect(ui.queryByTestId("thumb-test")).toBeNull();
    expect(ui.getByTestId("thumb-other").props.source).toBeUndefined();
    ui.unmount();
  } finally {
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  }
});
