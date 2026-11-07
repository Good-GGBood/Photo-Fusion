import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { SearchScreen } from "./SearchScreen";
import { createTestDb, type TestDb } from "@/db/test-db";
import { renderWithDb, makeMockClient, jsonResponse } from "@/test/test-utils";
import { useAuthStore } from "@/stores/auth";
import SELF_USER from "../../../../../packages/api-client/src/__tests__/fixtures/user.json";

const photo = { id: "11111111-1111-4111-8111-111111111111", image_hash: "status-photo", aspectRatio: 1, type: "image" };
function reply(reason: string | null) {
  return { results: [photo], fusion_search: { mode: reason ? "metadata" : "semantic", reason } };
}
function deferredResponse() {
  let resolve: (value: Response) => void = () => { throw new Error("Response not initialized"); };
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
let db: TestDb;
beforeEach(() => {
  db = createTestDb();
  globalThis.__mockNetworkConnected = true;
  useAuthStore.setState({ userId: null });
});
afterEach(() => {
  db.close();
  globalThis.__mockNetworkConnected = true;
  useAuthStore.setState({ userId: null });
});

it.each([null, "unsupported_language", "no_index", "native_unavailable"])("shows actual status %s alongside successful photo results", async reason => {
  const client = makeMockClient(async url => url.includes("/photos/searchlist/") ? jsonResponse(reply(reason)) : jsonResponse({}, 404));
  const view = renderWithDb(<SearchScreen />, db.db, client);
  fireEvent.changeText(view.getByTestId("search-input"), "query");
  await waitFor(() => expect(view.getByTestId(`search-status-${reason ?? "semantic"}`)).toBeTruthy());
  expect(view.getByTestId("search-server-grid")).toBeTruthy();
  expect(view.queryByTestId("search-server-grid-error")).toBeNull();
});

it("hides status immediately during debounce and ignores a late response for an older term", async () => {
  const old = deferredResponse(), latest = deferredResponse();
  const client = makeMockClient(async url => {
    if (url.includes("search=initial")) return jsonResponse(reply("no_index"));
    if (url.includes("search=old")) return old.promise;
    if (url.includes("search=latest")) return latest.promise;
    return jsonResponse({}, 404);
  });
  const view = renderWithDb(<SearchScreen />, db.db, client);
  fireEvent.changeText(view.getByTestId("search-input"), "initial");
  await waitFor(() => expect(view.getByTestId("search-status-no_index")).toBeTruthy());
  fireEvent.changeText(view.getByTestId("search-input"), "old");
  expect(view.queryByTestId("search-status-no_index")).toBeNull();
  await waitFor(() => expect(view.getByTestId("search-banner-online")).toHaveTextContent("Results for “old”"));
  fireEvent.changeText(view.getByTestId("search-input"), "latest");
  await waitFor(() => expect(view.getByTestId("search-banner-online")).toHaveTextContent("Results for “latest”"));
  await act(async () => { latest.resolve(jsonResponse(reply(null))); });
  await waitFor(() => expect(view.getByTestId("search-status-semantic")).toBeTruthy());
  await act(async () => { old.resolve(jsonResponse(reply("unsupported_language"))); });
  expect(view.getByTestId("search-status-semantic")).toBeTruthy();
  expect(view.queryByTestId("search-status-unsupported_language")).toBeNull();
  fireEvent.changeText(view.getByTestId("search-input"), "");
  expect(view.queryByTestId("search-status-semantic")).toBeNull();
});

it("hides the previous engine status while switching search mode", async () => {
  useAuthStore.setState({ userId: 1 });
  const patch = deferredResponse();
  let topk = 100;
  const client = makeMockClient(async (url, init) => {
    if (url.includes("/user/1/")) {
      if (init?.method === "PATCH") { topk = 0; return patch.promise; }
      return jsonResponse({ ...SELF_USER, semantic_search_topk: topk });
    }
    if (url.includes("/photos/searchlist/")) return jsonResponse(topk ? reply(null) : { results: [] });
    return jsonResponse({}, 404);
  });
  const view = renderWithDb(<SearchScreen />, db.db, client);
  await waitFor(() => expect(view.getByTestId("search-mode-text")).toBeEnabled());
  fireEvent.changeText(view.getByTestId("search-input"), "query");
  await waitFor(() => expect(view.getByTestId("search-status-semantic")).toBeTruthy());
  fireEvent.press(view.getByTestId("search-mode-text"));
  expect(view.queryByTestId("search-status-semantic")).toBeNull();
  await act(async () => { patch.resolve(jsonResponse({ ...SELF_USER, semantic_search_topk: 0 })); });
  await waitFor(() => expect(view.getByTestId("search-mode-text")).toBeEnabled());
  expect(view.queryByTestId("search-status-semantic")).toBeNull();
});

it("does not show an AI status for a failed server request", async () => {
  const client = makeMockClient(async () => jsonResponse(reply("native_unavailable"), 500));
  const view = renderWithDb(<SearchScreen />, db.db, client);
  fireEvent.changeText(view.getByTestId("search-input"), "query");
  await waitFor(() => expect(view.getByTestId("search-server-grid-error")).toBeTruthy());
  expect(view.queryByTestId("search-status-native_unavailable")).toBeNull();
});

it("keeps offline search explicitly separate from server-side fallback", async () => {
  globalThis.__mockNetworkConnected = false;
  const client = makeMockClient(async () => jsonResponse(reply("native_unavailable")));
  const view = renderWithDb(<SearchScreen />, db.db, client);
  fireEvent.changeText(view.getByTestId("search-input"), "query");
  await waitFor(() => expect(view.getByTestId("search-offline")).toBeTruthy());
  expect(view.queryByTestId("search-status-native_unavailable")).toBeNull();
});
