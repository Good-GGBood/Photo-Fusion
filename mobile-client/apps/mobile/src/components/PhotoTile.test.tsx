import { NativeModules, Platform } from "react-native";
import { act, fireEvent, render } from "@testing-library/react-native";
import { PhotoTile, type GridItem } from "./PhotoTile";
import { videoTime } from "./MediaBadge";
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

it("shows the video time on the image, independently of captions and selection", () => {
  const tile = (value: GridItem) => <PhotoTile item={value} headers={{}} serverAddress={base}
    size={115} selectionActive captionHeight={55} />;
  const ui = render(tile({ ...item, type: "video", durationMs: 15_200 }));
  expect(ui.getByText("00:15")).toBeTruthy();
  expect(ui.getByTestId("video-badge-test")).toHaveStyle({ bottom: 59, left: 4 });
  expect(ui.getByTestId("select-mark-test")).toBeTruthy();
  ui.rerender(tile({ ...item, type: "motion_photo" }));
  expect(ui.getByTestId("live-badge-test")).toHaveStyle({ bottom: 59, left: 4, backgroundColor: "transparent" });
  expect(ui.queryByText("Motion")).toBeNull();
  expect(ui.queryByTestId("video-badge-test")).toBeNull();
  ui.rerender(tile(item));
  expect(ui.queryByTestId("live-badge-test")).toBeNull();
  ui.rerender(tile({ ...item, type: "video", live: true }));
  expect(ui.queryByText("00:00")).toBeNull();
  expect(ui.queryByTestId("live-badge-test")).toBeNull();
  expect(ui.getByTestId("video-badge-test")).toBeTruthy();
});

it("formats durations without wrapping hours or inventing missing times", () => {
  expect([null, undefined, 0, -5, NaN, Infinity].map(videoTime)).toEqual(Array(6).fill(null));
  expect([350, 61_000, 3_661_000].map(videoTime)).toEqual(["00:01", "01:01", "1:01:01"]);
});

it("marks device Live Photos without requiring an account", () => {
  const ui = render(<PhotoTile item={{ ...item, live: true, photoId: null, localUri: "ph://asset" }}
    deviceOnly headers={{}} serverAddress="" size={120} />);
  expect(ui.getByTestId("live-badge-test")).toBeTruthy();
  expect(ui.queryByText("Motion")).toBeNull();
});

it("does not apply a late Android motion result to a recycled image or changed file", async () => {
  const os = Platform.OS;
  const previous = NativeModules.PhotoFusionSend;
  let finish!: (found: boolean) => void;
  const hasMotionClip = jest.fn(() => new Promise<boolean>(done => { finish = done; }));
  jest.useFakeTimers();
  try {
    Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true, value: { hasMotionClip } });
    const tile = (revision: string) => <PhotoTile deviceOnly headers={{}} serverAddress="" size={120}
      item={{ ...item, photoId: null, localUri: "content://media/7", deviceId: "7", revision }} />;
    const ui = render(tile("before"));
    expect(hasMotionClip).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(200));
    ui.rerender(tile("after"));
    await act(async () => finish(true));
    expect(ui.queryByTestId("live-badge-test")).toBeNull();
    act(() => jest.advanceTimersByTime(200));
    await act(async () => finish(true));
    expect(ui.getByTestId("live-badge-test")).toBeTruthy();
    expect(hasMotionClip).toHaveBeenCalledTimes(2);
    ui.unmount();
  } finally {
    jest.useRealTimers();
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true, value: previous });
  }
});

it("selects motion photos anywhere on the tile without requesting a video", () => {
  const old = NativeModules.PhotoFusionSend;
  const create = jest.fn();
  const select = jest.fn();
  const open = jest.fn();
  try {
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true,
      value: { createMotionPreview: create } });
    const tile = (selectionActive: boolean) => <PhotoTile deviceOnly headers={{}} serverAddress="" size={120}
      onLongPress={select} onPress={open} selectionActive={selectionActive}
      item={{ ...item, photoId: null, imageHash: null, live: true, localUri: "content://media/71", deviceId: "71" }} />;
    const ui = render(tile(false));
    const cell = ui.getByTestId("tile-test");
    fireEvent(cell, "longPress", { nativeEvent: { locationX: 56, locationY: 53 } });
    fireEvent(cell, "longPress", { nativeEvent: { locationX: 11, locationY: 106 } });
    ui.rerender(tile(true));
    fireEvent(cell, "longPress");
    expect(select).toHaveBeenCalledTimes(3);
    expect(open).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(ui.queryByTestId("motion-hold")).toBeNull();
    ui.unmount();
  } finally {
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true, value: old });
  }
});

it("reserves the lower-left image corner in the grid, including local-only items", () => {
  const tile = (type: string) => <PhotoTile item={{ ...item, photoId: null, type,
    localUri: "content://media/73", durationMs: 15000 }} size={90} headers={{}} serverAddress="" />;
  const ui = render(tile("motion_photo"));
  expect(ui.getByTestId("live-badge-test")).toHaveStyle({ left: 4, bottom: 4 });
  expect(ui.getByTestId("local-badge-test")).toHaveStyle({ left: 4, top: 4 });
  ui.rerender(tile("video"));
  expect(ui.getByTestId("video-badge-test")).toHaveStyle({ left: 4, bottom: 4 });
  expect(ui.getByText("00:15")).toBeTruthy();
});
