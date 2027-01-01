import { MotionPreview } from "./MotionPreview";
import { viewerHeading } from "./ViewerChrome";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { ZoomableImage } from "./ZoomableImage";
import { AppState, NativeModules, View } from "react-native";
import { useVideoPlayer } from "expo-video";
import { LivePhotoSlide, motionPosition } from "./LivePhotoSlide";
import { renderWithProviders, makeMockClient, jsonResponse } from "@/test/test-utils";
import { tokenStorage } from "@/lib/tokenStorage";
import { useSettingsStore } from "@/stores/settings";
import i18n from "@/i18n";
import { createApiClient } from "@librephotos/api-client";
import photoFixture from "../../../../../packages/api-client/src/__tests__/fixtures/photoDetail.json";

const BASE = "https://test.local";
function subject(available = true) {
  return <LivePhotoSlide uri={available ? BASE + "/media/embedded_media/actual_resource_motion" : undefined} base={BASE} photoHash="hashA" width={390} height={844} top={99}>
    <View testID="still-photo" />
  </LivePhotoSlide>;
}
const detail = { ...photoFixture, image_hash: "hashA", video: false, embedded_media: [{ id: "actual_resource_motion", type: "video" }] };
function renderLive() { return renderWithProviders(subject(), makeMockClient(async () => jsonResponse(detail))); }
function lastPlayer() {
  const results = jest.mocked(useVideoPlayer).mock.results;
  const result = results[results.length - 1];
  if (!result || result.type !== "return") throw new Error("No player created");
  return result.value as ReturnType<typeof useVideoPlayer>;
}
beforeEach(async () => {
  jest.mocked(useVideoPlayer).mockClear();
  useSettingsStore.setState({ serverUrl: BASE });
  AppState.currentState = "active";
  await tokenStorage.setAccessToken("access-before-refresh");
});
afterEach(() => jest.restoreAllMocks());

it("retains the still image when clip metadata arrives and when the page loses focus", () => {
  const ui = renderWithProviders(subject(false), makeMockClient(async () => jsonResponse(detail)));
  const still = ui.getByTestId("still-photo");
  ui.rerender(subject());
  expect(ui.getByTestId("viewer-live-toggle")).toBeTruthy();
  expect(ui.getByTestId("still-photo") === still).toBe(true);
  ui.rerender(subject(false));
  expect(ui.queryByTestId("viewer-live-toggle")).toBeNull();
  expect(ui.getByTestId("still-photo") === still).toBe(true);
  expect(useVideoPlayer).not.toHaveBeenCalled();
});

it("shows the photo without allocating a decoder until explicitly played, using the latest JWT and returned resource", async () => {
  const ui = renderLive();
  expect(ui.getByTestId("still-photo")).toBeTruthy();
  expect(useVideoPlayer).not.toHaveBeenCalled();
  await tokenStorage.setAccessToken("fresh-access");
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-video")).toBeTruthy());
  expect(jest.mocked(useVideoPlayer).mock.lastCall?.[0]).toEqual({ uri: BASE + "/media/embedded_media/actual_resource_motion", headers: { Authorization: "Bearer fresh-access" } });
  expect(ui.getByTestId("viewer-live-video").props.fullscreenOptions).toEqual({ enable: false });
  expect(lastPlayer().play).toHaveBeenCalledTimes(1);
});

it("returns to the still photo and releases the player at natural end, with explicit replay", async () => {
  const ui = renderLive();
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-video")).toBeTruthy());
  const player = lastPlayer();
  act(() => player.emit("playToEnd"));
  expect(ui.getByTestId("still-photo")).toBeTruthy();
  expect(ui.queryByTestId("viewer-live-video")).toBeNull();
  expect(player.release).toHaveBeenCalledTimes(1);
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-video")).toBeTruthy());
  expect(lastPlayer()).not.toBe(player);
});

it("offers the photo and a retry after a native load failure, without an automatic retry loop", async () => {
  const ui = renderLive();
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-video")).toBeTruthy());
  act(() => lastPlayer().emit("statusChange", { status: "error" }));
  expect(ui.getByTestId("still-photo")).toBeTruthy();
  expect(ui.getByTestId("viewer-live-error")).toBeTruthy();
  const count = jest.mocked(useVideoPlayer).mock.calls.length;
  await act(async () => { await Promise.resolve(); });
  expect(jest.mocked(useVideoPlayer).mock.calls.length).toBe(count);
  await tokenStorage.setAccessToken("retry-access");
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-video")).toBeTruthy());
  expect(ui.queryByTestId("viewer-live-error")).toBeNull();
  expect(jest.mocked(useVideoPlayer).mock.lastCall?.[0]).toMatchObject({ headers: { Authorization: "Bearer retry-access" } });
});

it("pauses and releases playback in background and stays on the photo when resumed", async () => {
  const app = jest.spyOn(AppState, "addEventListener");
  const ui = renderLive();
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-video")).toBeTruthy());
  const player = lastPlayer();
  const change = app.mock.calls.filter(call => call[0] === "change").slice(-1)[0]?.[1];
  if (!change) throw new Error("No lifecycle listener");
  act(() => change("background"));
  expect(player.pause).toHaveBeenCalledTimes(1);
  expect(player.release).toHaveBeenCalledTimes(1);
  expect(ui.queryByTestId("viewer-live-video")).toBeNull();
  expect(ui.getByTestId("still-photo")).toBeTruthy();
});

it("allows stopping while credentials load and ignores the late async result", async () => {
  let resolve!: (value: string) => void;
  jest.spyOn(tokenStorage, "getAccessToken").mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const ui = renderLive();
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(typeof resolve).toBe("function"));
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await act(async () => resolve("late-access"));
  expect(useVideoPlayer).not.toHaveBeenCalled();
  expect(ui.getByTestId("still-photo")).toBeTruthy();
});

it("does not send credentials to an old computer after the connection changes", async () => {
  const ui = renderLive();
  useSettingsStore.setState({ serverUrl: "https://other.local" });
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-error")).toBeTruthy());
  expect(useVideoPlayer).not.toHaveBeenCalled();
});

it("ignores pending credentials after the viewer closes", async () => {
  let resolve!: (value: string) => void;
  jest.spyOn(tokenStorage, "getAccessToken").mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const ui = renderLive();
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(typeof resolve).toBe("function"));
  ui.unmount();
  await act(async () => resolve("late-access"));
  expect(useVideoPlayer).not.toHaveBeenCalled();
});

it("switches the new controls between the bundled Chinese and English UI", async () => {
  const ui = renderLive();
  expect(ui.getByLabelText("Play Live Photo")).toBeTruthy();
  expect(ui.getByText("Motion")).toBeTruthy();
  await act(async () => { await i18n.changeLanguage("zh-Hans"); });
  expect(ui.getByLabelText("播放实况")).toBeTruthy();
  expect(ui.getByText("实况")).toBeTruthy();
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByText("返回照片")).toBeTruthy());
});

it("refreshes an expired access token through the real API transport before constructing the native media source", async () => {
  const jwt = (exp: number) => `e30.${Buffer.from(JSON.stringify({ exp, user_id: 1 })).toString("base64url")}.signature`;
  const fresh = jwt(Math.floor(Date.now() / 1000) + 600);
  await tokenStorage.setTokens(jwt(1), "current-refresh-token");
  const seen: string[] = [];
  const client = createApiClient({ baseUrl: BASE, tokens: tokenStorage, fetch: (async input => {
    const url = String(input); seen.push(url);
    return jsonResponse(url.includes("/auth/token/refresh/") ? { access: fresh } : detail);
  }) as typeof fetch });
  const ui = renderWithProviders(subject(), client);
  fireEvent.press(ui.getByTestId("viewer-live-toggle"));
  await waitFor(() => expect(ui.getByTestId("viewer-live-video")).toBeTruthy());
  expect(seen.filter(url => url.includes("/auth/token/refresh/"))).toHaveLength(1);
  expect(seen.some(url => url.includes("/photos/hashA/"))).toBe(true);
  expect(jest.mocked(useVideoPlayer).mock.lastCall?.[0]).toMatchObject({ headers: { Authorization: `Bearer ${fresh}` } });
});

it("places the mark on the contained image and hides it with the controls", () => {
  expect(motionPosition(360, 480, 2)).toEqual({ top: 157, left: 9 });
  expect(motionPosition(600, 400, 0.5)).toEqual({ top: 7, left: 209 });
  const view = (visible: boolean, motion: boolean) => (
    <LivePhotoSlide base={BASE} photoHash={null} width={360} height={480} top={157} motion={motion} visible={visible}>
      <View testID="still" />
    </LivePhotoSlide>
  );
  const ui = renderWithProviders(view(true, true), makeMockClient(async () => jsonResponse(detail)));
  expect(ui.getByTestId("viewer-motion-label")).toHaveStyle({ top: 157 });
  expect(ui.queryByTestId("viewer-live-toggle")).toBeNull();
  ui.rerender(view(false, true));
  expect(ui.queryByTestId("viewer-motion-label")).toBeNull();
  ui.rerender(view(true, false));
  expect(ui.queryByTestId("viewer-motion-label")).toBeNull();
});

it("checks the computer photo identity and releases the player when the finger lifts", async () => {
  const ui = renderWithProviders(<MotionPreview hash="hashA" base={BASE} stop={jest.fn()} />,
    makeMockClient(async () => jsonResponse(detail)));
  await ui.findByTestId("motion-preview-player");
  const player = lastPlayer();
  expect(player.muted).toBe(false);
  expect(player.loop).toBe(true);
  expect(player.play).toHaveBeenCalledTimes(1);
  ui.unmount();
  expect(player.release).toHaveBeenCalledTimes(1);
});

it("rejects a computer clip returned for a different photo", async () => {
  const ui = renderWithProviders(<MotionPreview hash="hashB" base={BASE} stop={jest.fn()} />,
    makeMockClient(async () => jsonResponse(detail)));
  expect(await ui.findByTestId("motion-unavailable")).toBeTruthy();
  expect(useVideoPlayer).not.toHaveBeenCalled();
});

it("falls back to a missing date instead of displaying the Unix epoch for an empty date", () => {
  expect(viewerHeading("one.jpg", 0, "en", "Unknown")).toEqual({ title: "one.jpg", subtitle: "Unknown" });
  expect(viewerHeading("one.jpg", null, "en", "Unknown").subtitle).toBe("Unknown");
  expect(viewerHeading("one.jpg", 0, "en", "Unknown", "1970 UTC")).toEqual({ title: "one.jpg", subtitle: "1970 UTC" });
});

it.each([true, false])("hides only the held slide's badge and restores it on release (companion %s)", async companion => {
  const view = (held: boolean) => (
    <LivePhotoSlide base={BASE} photoHash="hashA" width={360} height={480} top={9} motion
      uri={companion ? BASE + "/media/embedded_media/actual_resource_motion" : undefined}>
      <View testID="still-photo" />
      {held && <MotionPreview hash="hashA" base={BASE} stop={jest.fn()} />}
    </LivePhotoSlide>
  );
  const ui = renderWithProviders(view(false), makeMockClient(async () => jsonResponse(detail)));
  const badge = companion ? "viewer-live-toggle" : "viewer-motion-label";
  const still = ui.getByTestId("still-photo");
  expect(ui.getByTestId(badge)).toBeTruthy();
  ui.rerender(view(true));
  expect(ui.queryByTestId(badge)).toBeNull();
  await ui.findByTestId("motion-preview-player");
  expect(ui.queryByTestId(badge)).toBeNull();
  ui.rerender(view(false));
  expect(ui.getByTestId(badge)).toBeTruthy();
  expect(ui.getByTestId("still-photo")).toBe(still);
  expect(ui.queryByTestId("motion-hold")).toBeNull();
});

it("plays a local motion photo only in the viewer and restores its mark on press out", async () => {
  const old = NativeModules.PhotoFusionSend;
  const release = jest.fn();
  const create = jest.fn(async () => ({ id: "clip", uri: "file:///cache/clip.mp4" }));
  try {
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true,
      value: { createMotionPreview: create, releaseMotionPreview: release } });
    const ui = renderWithProviders(
      <LivePhotoSlide width={360} height={480} top={9} motion>
        <ZoomableImage active width={360} height={480} testID="still-image" motion={{ deviceId: "71" }}
          source={{ uri: "content://media/71" }} />
      </LivePhotoSlide>, makeMockClient(async () => jsonResponse(detail)));
    const still = ui.getByTestId("still-image");
    expect(create).not.toHaveBeenCalled();
    fireEvent(still, "longPress");
    await ui.findByTestId("motion-preview-player");
    const player = lastPlayer();
    expect(player.muted).toBe(false);
    expect(player.play).toHaveBeenCalled();
    expect(ui.queryByTestId("viewer-motion-label")).toBeNull();
    fireEvent(still, "pressOut");
    expect(ui.queryByTestId("motion-hold")).toBeNull();
    expect(ui.getByTestId("viewer-motion-label")).toBeTruthy();
    expect(ui.getByTestId("still-image")).toBe(still);
    expect(release).toHaveBeenCalledWith("clip");
    expect(player.release).toHaveBeenCalled();
    ui.unmount();
  } finally {
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true, value: old });
  }
});

it("does not play a file that finished preparing after release", async () => {
  const old = NativeModules.PhotoFusionSend;
  const release = jest.fn();
  let resolve!: (file: { id: string; uri: string }) => void;
  const create = () => new Promise<{ id: string; uri: string }>(done => { resolve = done; });
  try {
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true,
      value: { createMotionPreview: create, releaseMotionPreview: release } });
    const ui = renderWithProviders(
      <LivePhotoSlide width={360} height={480} top={9} motion>
        <ZoomableImage active width={360} height={480} testID="still-image" motion={{ deviceId: "72" }}
          source={{ uri: "content://media/72" }} />
      </LivePhotoSlide>, makeMockClient(async () => jsonResponse(detail)));
    const cell = ui.getByTestId("still-image");
    fireEvent(cell, "longPress");
    expect(ui.queryByTestId("viewer-motion-label")).toBeNull();
    fireEvent(cell, "touchCancel");
    expect(ui.getByTestId("viewer-motion-label")).toBeTruthy();
    await act(async () => resolve({ id: "late", uri: "file:///cache/late.mp4" }));
    await waitFor(() => expect(release).toHaveBeenCalledWith("late"));
    expect(ui.queryByTestId("motion-hold")).toBeNull();
    ui.unmount();
  } finally {
    Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true, value: old });
  }
});
