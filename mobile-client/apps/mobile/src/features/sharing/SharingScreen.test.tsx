import { fireEvent, waitFor } from "@testing-library/react-native";
import { SharingScreen } from "./SharingScreen";
import { renderWithProviders, makeMockClient, jsonResponse } from "@/test/test-utils";
import fixture from "../../../../../packages/api-client/src/__tests__/fixtures/fusion-sharing.json";

beforeEach(() => { globalThis.__mockNetworkConnected = true; });
it("shows native shares, opens a bounded read-only gallery and switches to incoming shares", async () => {
  const calls: string[] = [];
  const client = makeMockClient(async url => {
    calls.push(url);
    if (url.includes("/capabilities/")) return jsonResponse({ can_create: true, enabled: true });
    if (url.includes("/photos/")) return jsonResponse(fixture.photos);
    if (url.includes("/fusion-shares/")) return jsonResponse({ ...fixture.list, results: [fixture.share] });
    return jsonResponse({}, 404);
  });
  const ui = renderWithProviders(<SharingScreen />, client);
  await waitFor(() => expect(ui.getByTestId(`share-open-${fixture.share.id}`)).toBeTruthy());
  fireEvent.press(ui.getByTestId(`share-open-${fixture.share.id}`));
  await waitFor(() => expect(ui.getByTestId("shared-photo-0")).toBeTruthy());
  fireEvent.press(ui.getByTestId("shared-photo-0"));
  await waitFor(() => expect(ui.getByTestId("shared-image")).toBeTruthy());
  expect(ui.queryByTestId("viewer-favorite")).toBeNull(); expect(ui.queryByTestId("viewer-delete")).toBeNull();
  fireEvent.press(ui.getByTestId("shared-viewer-close"));fireEvent.press(ui.getByTestId("shared-gallery-back"));
  fireEvent.press(ui.getByTestId("sharing-tab-withMe"));
  await waitFor(() => expect(calls.some(url => url.includes("tab=with_me"))).toBe(true));
  expect(ui.queryByTestId(`share-revoke-${fixture.share.id}`)).toBeNull();
  expect(calls.some(url => url.includes("/photos/shared/") || url.includes("/media/photos/"))).toBe(false);
});
it("renders a request error instead of reporting an empty share list", async () => {
  const client = makeMockClient(async () => jsonResponse({ detail: "unavailable" }, 503));
  const ui = renderWithProviders(<SharingScreen />, client);
  await waitFor(() => expect(ui.getByTestId("sharing-error")).toBeTruthy());
});
