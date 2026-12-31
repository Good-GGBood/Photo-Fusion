import { Alert, NativeModules, Platform } from "react-native";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { renderWithDb } from "@/test/test-utils";
import { grantTestAccount } from "@/test/grants";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { TimelineScreen } from "@/features/timeline/TimelineScreen";
import { tokenStorage } from "@/lib/tokenStorage";
import { SendPhotos } from "./SendPhotos";

const mockProfile = jest.fn<
  Promise<{ id: number; fusion_permissions: { share: boolean } }>,
  [unknown, number]
>();
const mockDetail = jest.fn<
  Promise<{ image_hash: string; video: boolean; embedded_media: {id: string; type: string}[] }>,
  [string]
>();
jest.mock("@librephotos/api-client", () => {
  const api = jest.requireActual<typeof import("@librephotos/api-client")>("@librephotos/api-client");
  return {
    ...api,
    endpoints: {
      ...api.endpoints,
      fetchPhotoDetails: (_client: unknown, hash: string) => mockDetail(hash),
      fetchUserSelfDetails: (client: unknown, id: number) => mockProfile(client, id),
    },
  };
});

const os = Platform.OS;
const native = { finish: jest.fn(), prepare: jest.fn(), show: jest.fn(), cancel: jest.fn() };
const local = { localUri: "content://media/17", photoId: null, imageHash: null, type: "image" };
const remote = { photoId: "r", imageHash: "pf_2_3", type: "image" };
const host = "https://test.local";
let db: TestDb;

function mount(items: React.ComponentProps<typeof SendPhotos>["items"], allow = true) {
  return renderWithDb(<SendPhotos items={items} allowRemote={allow} />, db.db);
}

beforeEach(() => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  Object.defineProperty(NativeModules, "PhotoFusionSend", { configurable: true, value: native });
  native.prepare.mockReset().mockResolvedValue([]);
  native.finish.mockReset().mockResolvedValue(undefined);
  mockDetail.mockReset().mockImplementation(async hash => ({ image_hash: hash, video: false, embedded_media: [] }));
  native.show.mockReset().mockResolvedValue(undefined);
  native.cancel.mockReset();
  mockProfile.mockReset().mockImplementation(async (_client: unknown, id: number) =>
    ({ id, fusion_permissions: { share: true } }));
  jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
  jest.spyOn(tokenStorage, "getAccessToken").mockResolvedValue("fixture");
  useSettingsStore.setState({ serverUrl: host });
  useAuthStore.setState({ userId: 42, status: "authenticated" });
  db = createTestDb();
});
afterEach(() => {
  jest.restoreAllMocks();
  Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  delete NativeModules.PhotoFusionSend;
  db.close();
});

it("sends only the checked originals, in tap order, separately from link sharing", async () => {
  grantTestAccount(db.db);
  seedRemotePhotos(db.db, ["a","b","c"].map(id => remotePhoto({ id })));
  const ui = renderWithDb(<TimelineScreen />, db.db);
  fireEvent(ui.getByTestId("tile-b"), "longPress");
  fireEvent.press(ui.getByTestId("tile-a"));
  expect(ui.getByTestId("action-share-link")).toBeTruthy();
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalledTimes(1));
  expect(native.prepare).toHaveBeenCalledWith(expect.any(String),
    [host + "/media/photos/hash-b", host + "/media/photos/hash-a"], [false, false], host, "Bearer fixture");
  expect(native.show).toHaveBeenCalledWith(expect.any(String), "Send to another app");
});

it("needs account permission for every selection containing computer items", () => {
  const ui = mount([local, remote], false);
  expect(ui.queryByTestId("send-photos")).toBeNull();
  expect(native.prepare).not.toHaveBeenCalled();
});

it("uses the device copy without credentials or a server", async () => {
  useAuthStore.setState({ userId: null, status: "unauthenticated" });
  const ui = mount([local], false);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalledTimes(1));
  expect(native.prepare).toHaveBeenCalledWith(expect.any(String), [local.localUri], [false], null, null);
  expect(tokenStorage.getAccessToken).not.toHaveBeenCalled();
  expect(mockProfile).not.toHaveBeenCalled();
});

it("does not fall back to a partial batch or a thumbnail on an error", async () => {
  native.prepare.mockRejectedValueOnce({ code: "network" });
  const ui = mount([local, remote]);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
  expect(native.cancel).toHaveBeenCalled();
  expect(native.show).not.toHaveBeenCalled();
});

it("cancels pending copies and ignores late completion after cancellation", async () => {
  let finish = () => {};
  native.prepare.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const ui = mount([local]);
  fireEvent.press(ui.getByTestId("send-photos"));
  fireEvent.press(ui.getByTestId("cancel-send"));
  await act(async () => finish());
  expect(native.cancel).toHaveBeenCalledTimes(1);
  expect(native.show).not.toHaveBeenCalled();
});

it("does not hand off files when the account changed during preparation", async () => {
  native.prepare.mockImplementationOnce(async () => { useAuthStore.setState({ userId: 88 }); });
  const ui = mount([remote]);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.cancel).toHaveBeenCalled());
  expect(native.show).not.toHaveBeenCalled();
});

it.each([
  [{ ...local, localUri: "https://not-local.invalid/file" }],
  [{ ...remote, imageHash: "../other" }],
  Array.from({ length: 101 }, () => local),
].map(items => ({ items })))("rejects unsupported input before copying %#", ({ items }) => {
  const ui = mount(items);
  fireEvent.press(ui.getByTestId("send-photos"));
  expect(Alert.alert).toHaveBeenCalled();
  expect(native.prepare).not.toHaveBeenCalled();
});

it("checks for a renewed session before requesting the original", async () => {
  mockProfile.mockImplementationOnce(async () => {
    jest.mocked(tokenStorage.getAccessToken).mockResolvedValue("refreshed");
    return { id: 42, fusion_permissions: { share: true } };
  });
  const ui = mount([remote]);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalled());
  expect(native.prepare).toHaveBeenCalledWith(expect.any(String),
    [host + "/media/photos/pf_2_3"], [false], host, "Bearer refreshed");
});

it("honors revoked computer permission even when the cached grant allowed sharing", async () => {
  mockProfile.mockResolvedValueOnce({ id: 42, fusion_permissions: { share: false } });
  const ui = mount([remote]);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
  expect(native.prepare).not.toHaveBeenCalled();
  expect(native.show).not.toHaveBeenCalled();
});

const video = { ...local, type: "video", localUri: "content://media/18" };

it("offers sending from a video viewer and streams the actual video", async () => {
  const ui = renderWithDb(<SendPhotos items={[video]} iconOnly />, db.db);
  expect(ui.queryByTestId("send-live")).toBeNull();
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalled());
  expect(native.prepare).toHaveBeenCalledWith(expect.any(String), [video.localUri], [true], null, null);
  expect(native.finish).toHaveBeenCalledWith(expect.any(String), false, [""], null, null);
});

it("keeps mixed media in tap order and does not fetch video details", async () => {
  const ui = mount([video, local, { ...remote, type: "video" }]);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalled());
  expect(native.prepare).toHaveBeenCalledWith(expect.any(String),
    [video.localUri, local.localUri, host + "/media/photos/pf_2_3.mp4"], [true, false, true], host, "Bearer fixture");
  expect(mockDetail).not.toHaveBeenCalled();
});

it.each([false, true])("sends mixed media directly using the inline motion checkbox, include=%s", async include => {
  native.prepare.mockResolvedValue([1]);
  const ui = mount([video, local], false);
  const box = ui.getByTestId("send-live");
  expect(box).not.toBeChecked();
  if (include) fireEvent.press(box);
  expect(native.prepare).not.toHaveBeenCalled();
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalledTimes(1));
  expect(ui.queryByTestId("confirm-send")).toBeNull();
  expect(ui.getByTestId("send-live")).not.toBeChecked();
  expect(native.finish).toHaveBeenCalledWith(expect.any(String), include, ["", ""], null, null);
  expect(mockProfile).not.toHaveBeenCalled();
});

it("resets the inline motion option on cancellation and sends the next still in one tap", async () => {
  let resume!: (indexes: number[]) => void;
  native.prepare.mockReturnValueOnce(new Promise<number[]>(resolve => { resume = resolve; }));
  const ui = renderWithDb(<SendPhotos items={[local]} iconOnly />, db.db);
  fireEvent.press(ui.getByTestId("send-live"));
  expect(ui.getByTestId("send-live")).toBeChecked();
  fireEvent.press(ui.getByTestId("send-photos"));
  fireEvent.press(ui.getByTestId("cancel-send"));
  await act(async () => resume([0]));
  expect(native.cancel).toHaveBeenCalled();
  expect(native.finish).not.toHaveBeenCalled();
  expect(ui.getByTestId("send-live")).not.toBeChecked();
  native.prepare.mockResolvedValueOnce([0]);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalledTimes(1));
  expect(native.finish).toHaveBeenCalledWith(expect.any(String), false, [""], null, null);
});

it.each([false, true])("only looks up a computer companion on explicit opt-in %s", async include => {
  mockDetail.mockResolvedValueOnce({ image_hash: remote.imageHash, video: false,
    embedded_media: [{ id: "actual_clip", type: "video" }] });
  const ui = mount([video, remote]);
  if (include) fireEvent.press(ui.getByTestId("send-live"));
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalled());
  expect(mockDetail).toHaveBeenCalledTimes(include ? 1 : 0);
  expect(native.finish).toHaveBeenCalledWith(expect.any(String), include,
    ["", include ? host + "/media/embedded_media/actual_clip" : ""], host, include ? "Bearer fixture" : null);
});

it.each([["pf_wrong","clip"], ["pf_2_3","../other"]])("refuses unrelated or invalid motion clips %s %s", async (hash, id) => {
  mockDetail.mockResolvedValueOnce({ image_hash: hash, video: false, embedded_media: [{ id, type: "video" }] });
  const ui = mount([remote]);
  fireEvent.press(ui.getByTestId("send-live"));
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.cancel).toHaveBeenCalled());
  expect(native.show).not.toHaveBeenCalled();
});

it("moves motion into the viewer send sheet and cancels without preparing files", async () => {
  const ui = renderWithDb(<SendPhotos items={[local]} viewerTint="#0670db" iconOnly motion />, db.db);
  expect(ui.queryByTestId("send-live")).toBeNull();
  fireEvent.press(ui.getByTestId("send-photos"));
  expect(ui.getByTestId("send-live")).not.toBeChecked();
  fireEvent.press(ui.getByTestId("send-live"));
  expect(ui.getByTestId("send-live")).toBeChecked();
  fireEvent.press(ui.getByTestId("close-send-options"));
  expect(ui.queryByTestId("send-options")).toBeNull();
  expect(native.prepare).not.toHaveBeenCalled();
  fireEvent.press(ui.getByTestId("send-photos"));
  expect(ui.getByTestId("send-live")).not.toBeChecked();
  fireEvent.press(ui.getByTestId("confirm-send"));
  await waitFor(() => expect(native.show).toHaveBeenCalledTimes(1));
  expect(native.finish).toHaveBeenCalledWith(expect.any(String), false, [""], null, null);
  expect(ui.queryByTestId("send-live")).toBeNull();
  fireEvent.press(ui.getByTestId("send-photos"));
  fireEvent.press(ui.getByTestId("send-live"));
  fireEvent.press(ui.getByTestId("confirm-send"));
  await waitFor(() => expect(native.show).toHaveBeenCalledTimes(2));
  expect(native.finish).toHaveBeenLastCalledWith(expect.any(String), true, [""], null, null);
});

it("opens the system chooser directly for an ordinary photo in the viewer", async () => {
  const ui = renderWithDb(<SendPhotos items={[local]} viewerTint="#0670db" iconOnly motion={false} />, db.db);
  fireEvent.press(ui.getByTestId("send-photos"));
  await waitFor(() => expect(native.show).toHaveBeenCalledTimes(1));
  expect(ui.queryByTestId("send-options")).toBeNull();
});
