import { fireEvent, waitFor } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import { ShareSheet } from "./ShareSheet";
import { renderWithProviders, makeMockClient, jsonResponse } from "@/test/test-utils";
import { useSettingsStore } from "@/stores/settings";
import fixture from "../../../../../packages/api-client/src/__tests__/fixtures/fusion-sharing.json";

beforeEach(() => { jest.clearAllMocks(); globalThis.__mockNetworkConnected = true; useSettingsStore.setState({ serverUrl: "https://demo.local" }); });
const preview = { preview_token: "reviewed-source-stamp", title: "Selected photos", photo_count: 2, dynamic: false, photos: [] };
it("reviews selected photos, creates a scoped link and copies only that link", async () => {
  const bodies: unknown[] = [];
  const client = makeMockClient(async (url, init) => {
    if (url.includes("/capabilities/")) return jsonResponse({ can_create: true, enabled: true });
    if (url.includes("/users/")) return jsonResponse({ results: [], count: 0, next: null, previous: null });
    if (url.includes("/preview/")) return jsonResponse(preview);
    if (url.endsWith("/fusion-shares/")) { const body: unknown = JSON.parse(String(init?.body)); bodies.push(body); return jsonResponse(fixture.share); }
    return jsonResponse({}, 404);
  });
  const ui = renderWithProviders(<ShareSheet visible imageHashes={["h1", "h2"]} onClose={() => {}} />, client);
  await waitFor(() => expect(ui.getByTestId("share-confirm")).toBeEnabled());
  fireEvent.press(ui.getByTestId("share-confirm")); await waitFor(() => expect(ui.getByTestId("share-preview")).toBeTruthy());
  fireEvent.press(ui.getByTestId("share-confirm")); await waitFor(() => expect(ui.getByTestId("share-saved")).toBeTruthy());
  expect(bodies[0]).toMatchObject({ photos: ["h1", "h2"], mode: "link", can_download: false, share_location: false, preview_token: preview.preview_token });
  fireEvent.press(ui.getByTestId("share-copy-link"));
  await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith("https://demo.local" + fixture.share.path));
});
it("keeps the exact confirmation and operation ID when a create reply is lost", async () => {
  const bodies: string[] = [];
  const client = makeMockClient(async (url, init) => {
    if (url.includes("/capabilities/")) return jsonResponse({ can_create: true, enabled: true });
    if (url.includes("/preview/")) return jsonResponse(preview);
    if (url.endsWith("/fusion-shares/")) { bodies.push(String(init?.body)); if (bodies.length === 1) throw new Error("lost reply"); return jsonResponse(fixture.share); }
    return jsonResponse({ results: [], count: 0, next: null, previous: null });
  });
  const ui = renderWithProviders(<ShareSheet visible imageHashes={["h1"]} onClose={() => {}} />, client);
  await waitFor(() => expect(ui.getByTestId("share-confirm")).toBeEnabled());
  fireEvent.press(ui.getByTestId("share-confirm")); await waitFor(() => expect(ui.getByTestId("share-preview")).toBeTruthy());
  fireEvent.press(ui.getByTestId("share-confirm")); await waitFor(() => expect(ui.getByTestId("share-error")).toBeTruthy());
  fireEvent.press(ui.getByTestId("share-confirm")); await waitFor(() => expect(ui.getByTestId("share-saved")).toBeTruthy());
  expect(bodies).toHaveLength(2); expect(bodies[0]).toBe(bodies[1]);
});
it("shows the desktop permission requirement and never previews or creates when sharing is denied", async () => {
  const calls: string[] = [];
  const client = makeMockClient(async url => { calls.push(url); return jsonResponse({ can_create: false, enabled: true }); });
  const ui = renderWithProviders(<ShareSheet visible imageHashes={["h1"]} onClose={() => {}} />, client);
  await waitFor(() => expect(ui.getByTestId("share-denied")).toBeTruthy());
  fireEvent.press(ui.getByTestId("share-confirm")); expect(calls.some(url => url.includes("/preview/"))).toBe(false);
});
it("uses an invited account with the original album source and private metadata defaults", async () => {
  let sent: unknown;
  const client = makeMockClient(async (url, init) => {
    if (url.includes("/capabilities/")) return jsonResponse({ can_create: true, enabled: true });
    if (url.includes("/users/")) return jsonResponse({ results: [{ id: 2, username: "phone2", first_name: "", last_name: "" }], count: 1, next: null, previous: null });
    if (url.includes("/preview/")) { sent = JSON.parse(String(init?.body)); return jsonResponse({ ...preview, dynamic: true }); }
    return jsonResponse({}, 404);
  });
  const ui = renderWithProviders(<ShareSheet visible albumId={7} onClose={() => {}} />, client);
  fireEvent.press(ui.getByTestId("share-mode-account")); fireEvent.press(ui.getByTestId("share-with-person"));
  await waitFor(() => expect(ui.getByTestId("user-pick-2")).toBeTruthy()); fireEvent.press(ui.getByTestId("user-pick-2"));
  await waitFor(() => expect(ui.getByTestId("share-confirm")).toBeEnabled());
  fireEvent.press(ui.getByTestId("share-confirm")); await waitFor(() => expect(ui.getByTestId("share-preview")).toBeTruthy());
  expect(sent).toMatchObject({ mode: "account", album_id: 7, recipient_id: 2, can_download: false, share_location: false });
});
