import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";
import { useVideoPlayer } from "expo-video";
import { createApiClient } from "@librephotos/api-client";
import { RemoteVideoSlide } from "./RemoteVideoSlide";
import { RemotePhotoSlide } from "./RemotePhotoSlide";
import { prepareMedia } from "./prepareMedia";
import { renderWithProviders, makeMockClient, jsonResponse } from "@/test/test-utils";
import { tokenStorage } from "@/lib/tokenStorage";
import { useSettingsStore } from "@/stores/settings";
import fixture from "../../../../../packages/api-client/src/__tests__/fixtures/photoDetail.json";
const base = "https://test.local";
const detail = (video: boolean) => ({ ...fixture, image_hash: "hashA", video, hidden: false, in_trashcan: false, removed: false });
const props = { base, hash: "hashA", width: 390, height: 844, top: 99, onTap: jest.fn() };
const video = () => <RemoteVideoSlide {...props} uri={base + "/media/videos/hashA.mp4"} posterUri={base + "/media/thumbnails_big/hashA.webp"} headers={{ Authorization: "Bearer stale" }} />;
const photo = (active = true) => <RemotePhotoSlide {...props} active={active} testID="image" source={{ uri: base + "/media/thumbnails_big/hashA.webp", headers: { Authorization: "Bearer stale" } }} />;
function lastPlayer() {
  const result = jest.mocked(useVideoPlayer).mock.results.slice(-1)[0];
  if (!result || result.type !== "return") throw new Error("No player");
  return result.value as ReturnType<typeof useVideoPlayer>;
}
beforeEach(async () => {
  jest.mocked(useVideoPlayer).mockClear(); AppState.currentState = "active";
  useSettingsStore.setState({ serverUrl: base });
  await tokenStorage.setTokens("fresh", "refresh");
});
afterEach(() => jest.restoreAllMocks());
it("preflights only the visible video, freezes headers during playback, and retries a native failure near its previous position", async () => {
  const ui = renderWithProviders(video(), makeMockClient(async () => jsonResponse(detail(true))));
  await waitFor(() => expect(lastPlayer().play).toHaveBeenCalledTimes(1));
  const first = lastPlayer(); first.currentTime = 3.25;
  await act(async () => { await tokenStorage.setAccessToken("next-refresh"); });
  expect(lastPlayer()).toBe(first);
  act(() => first.emit("statusChange", { status: "error" }));
  expect(ui.getByTestId("viewer-media-error")).toBeTruthy();
  expect(first.release).toHaveBeenCalledTimes(1);
  fireEvent.press(ui.getByTestId("viewer-media-retry"));
  await waitFor(() => expect(lastPlayer()).not.toBe(first));
  expect(lastPlayer().currentTime).toBe(3.25);
  expect(jest.mocked(useVideoPlayer).mock.lastCall?.[0]).toMatchObject({ headers: { Authorization: "Bearer next-refresh" } });
});
it("renders cached photos immediately and exposes bounded manual retry with refreshed headers", async () => {
  const fetcher = jest.fn(async () => jsonResponse(detail(false)));
  const ui = renderWithProviders(photo(), makeMockClient(fetcher));
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent(ui.getByTestId("image"), "error", { error: "HTTP401" });
  expect(ui.getByTestId("viewer-media-error")).toBeTruthy();
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.press(ui.getByTestId("viewer-media-retry"));
  await waitFor(() => expect(ui.getByTestId("image").props.source).toMatchObject({ headers: { Authorization: "Bearer fresh" } }));
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("keeps a retry available on network failure without clearing credentials or looping", async () => {
  const fetcher = jest.fn(async () => { throw new TypeError("offline"); });
  const ui = renderWithProviders(video(), makeMockClient(fetcher));
  await waitFor(() => expect(ui.getByTestId("viewer-media-error")).toBeTruthy());
  expect(useVideoPlayer).not.toHaveBeenCalled(); expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await tokenStorage.getRefreshToken()).toBe("refresh");
});
it("invalidates preparation on route exit and background without starting a late player", async () => {
  let finish!: (response: Response) => void;
  const app = jest.spyOn(AppState, "addEventListener");
  const ui = renderWithProviders(video(), makeMockClient(() => new Promise(r => { finish = r; })));
  await waitFor(() => expect(typeof finish).toBe("function"));
  act(() => app.mock.calls.filter(c => c[0] === "change").forEach(c => c[1]("background")));
  await act(async () => finish(jsonResponse(detail(true))));
  expect(useVideoPlayer).not.toHaveBeenCalled();
  expect(ui.getByTestId("viewer-media-retry")).toBeTruthy();
  ui.unmount();
});
it("releases a playing video on background and resumes only on explicit request", async () => {
  const app = jest.spyOn(AppState, "addEventListener");
  const ui = renderWithProviders(video(), makeMockClient(async () => jsonResponse(detail(true))));
  await waitFor(() => expect(lastPlayer().play).toHaveBeenCalledTimes(1));
  const first = lastPlayer(); first.currentTime = 2;
  act(() => app.mock.calls.filter(c => c[0] === "change").forEach(c => c[1]("background")));
  expect(first.release).toHaveBeenCalledTimes(1);
  act(() => app.mock.calls.filter(c => c[0] === "change").forEach(c => c[1]("active")));
  expect(lastPlayer()).toBe(first);
  fireEvent.press(ui.getByTestId("viewer-media-retry"));
  await waitFor(() => expect(lastPlayer()).not.toBe(first));
  expect(lastPlayer().currentTime).toBe(2);
});
it("allows retry again after leaving the page during an unfinished photo retry", async () => {
  let finish!: (response: Response) => void;
  const ui = renderWithProviders(photo(), makeMockClient(() => new Promise(r => { finish = r; })));
  const image = ui.getByTestId("image");
  fireEvent(image, "error", { error: "offline" });
  fireEvent.press(ui.getByTestId("viewer-media-retry"));
  await waitFor(() => expect(typeof finish).toBe("function"));
  ui.rerender(photo(false));
  expect(ui.queryByTestId("viewer-media-retry")).toBeNull();
  ui.rerender(photo());
  await act(async () => finish(jsonResponse(detail(false))));
  expect(ui.getByTestId("viewer-media-error")).toBeTruthy();
  expect(ui.getByTestId("viewer-media-retry")).toBeEnabled();
  expect(ui.getByTestId("image") === image).toBe(true);
});

it("discards an image retry response after closing the viewer", async () => {
  let finish!: (response: Response) => void;
  const ui = renderWithProviders(photo(), makeMockClient(() => new Promise(r => { finish = r; })));
  fireEvent(ui.getByTestId("image"), "error", { error: "offline" });
  fireEvent.press(ui.getByTestId("viewer-media-retry"));
  await waitFor(() => expect(typeof finish).toBe("function"));
  ui.unmount();
  await act(async () => finish(jsonResponse(detail(false))));
  expect(useVideoPlayer).not.toHaveBeenCalled();
});
it("rejects removed/hidden media, wrong photo identity/type and server/account changes", async () => {
  for (const override of [{ hidden: true }, { in_trashcan: true }, { removed: true }, { image_hash: "wrong" }, { video: false }]) {
    await expect(prepareMedia(makeMockClient(async () => jsonResponse({ ...detail(true), ...override })), base, "hashA", true)).rejects.toThrow();
  }
  await expect(prepareMedia(makeMockClient(async () => {
    await tokenStorage.setTokens("other", "other-refresh"); return jsonResponse(detail(true));
  }), base, "hashA", true)).rejects.toThrow();
  useSettingsStore.setState({ serverUrl: "https://other.local" });
  const request = jest.fn(async () => jsonResponse(detail(true)));
  await expect(prepareMedia(makeMockClient(request), base, "hashA", true)).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
});
it("uses actual transport single-flight JWT refresh for concurrent image/video preparation", async () => {
  const jwt = (exp: number) => `e30.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.sig`;
  await tokenStorage.setTokens(jwt(1), "refresh"); const fresh = jwt(Math.floor(Date.now() / 1000) + 3600);
  const fetcher = jest.fn(async (input: RequestInfo | URL) => String(input).includes("token/refresh") ? jsonResponse({ access: fresh }) : jsonResponse(detail(true)));
  const client = createApiClient({ baseUrl: base, tokens: tokenStorage, fetch: fetcher as typeof fetch });
  const results = await Promise.all([prepareMedia(client, base, "hashA", true), prepareMedia(client, base, "hashA", true)]);
  expect(results).toEqual([{ Authorization: `Bearer ${fresh}` }, { Authorization: `Bearer ${fresh}` }]);
  expect(fetcher.mock.calls.filter(call => String(call[0]).includes("token/refresh"))).toHaveLength(1);
});
