import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { QueryClient } from "@tanstack/react-query";
import { SearchScreen } from "./SearchScreen";
import { renderWithDb, makeMockClient, jsonResponse } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import { getRecentSearches } from "@/db/queries/search";
import { useAuthStore } from "@/stores/auth";

const answer = (hash: string) => ({
  results: [{ id: "00000000-0000-4000-8000-000000000001", image_hash: hash, aspectRatio: 1, type: "image" }],
  fusion_search: { mode: "semantic", reason: null },
});
let db: TestDb;
beforeEach(() => { db = createTestDb(); globalThis.__mockNetworkConnected = true; useAuthStore.setState({ userId: null }); });
afterEach(() => { db.close(); globalThis.__mockNetworkConnected = true; });

it("refreshes the same fresh cached term once, hides old engine status while pending and labels a failed refresh", async () => {
  let reads = 0, finish: (response: Response) => void = () => { throw new Error("not pending"); };
  const client = makeMockClient(async () => {
    reads++;
    return reads === 1 ? jsonResponse(answer("first")) : new Promise<Response>(resolve => { finish = resolve; });
  });
  const ui = renderWithDb(<SearchScreen />, db.db, client);
  fireEvent.changeText(ui.getByTestId("search-input"), "red");
  await waitFor(() => expect(ui.getByTestId("search-status-semantic")).toBeTruthy());
  fireEvent.press(ui.getByTestId("search-refresh"));
  await waitFor(() => expect(reads).toBe(2));
  expect(ui.getByTestId("search-refresh")).toBeDisabled();
  expect(ui.queryByTestId("search-status-semantic")).toBeNull();
  fireEvent(ui.getByTestId("search-input"), "submitEditing");
  expect(reads).toBe(2);
  await act(async () => { finish(jsonResponse({ detail: "unavailable" }, 503)); });
  await waitFor(() => expect(ui.getByTestId("search-refresh-error")).toBeTruthy());
  expect(ui.getByTestId("search-server-grid")).toBeTruthy();
  expect(ui.queryByTestId("search-status-semantic")).toBeNull();
  expect(ui.getByTestId("search-refresh")).toBeEnabled();
});

it("keyboard submit uses the newest text before debounce and bypasses a cached destination", async () => {
  const terms: string[] = [];
  const client = makeMockClient(async url => { terms.push(new URL(url).searchParams.get("search") ?? ""); return jsonResponse(answer(`item-${terms.length}`)); });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const ui = renderWithDb(<SearchScreen />, db.db, client, cache);
  const input = ui.getByTestId("search-input");
  fireEvent.changeText(input, "red");
  await waitFor(() => expect(terms).toHaveLength(1));
  await waitFor(() => expect(ui.getByTestId("search-refresh")).toBeEnabled());
  fireEvent.changeText(input, "blue");
  fireEvent(input, "submitEditing");
  await waitFor(() => expect(terms).toHaveLength(2));
  expect(ui.getByTestId("search-banner-online")).toHaveTextContent("Results for “blue”");
  await waitFor(() => expect(ui.getByTestId("search-refresh")).toBeEnabled());
  fireEvent.changeText(input, "red");
  fireEvent(input, "submitEditing");
  await waitFor(() => expect(terms).toHaveLength(3));
  expect(terms).toEqual(["red", "blue", "red"]);
  expect(getRecentSearches(db.db)[0]).toBe("red");
});

it("offline explicit submit retains recent search and performs no HTTP request", async () => {
  globalThis.__mockNetworkConnected = false;
  let reads = 0;
  const ui = renderWithDb(<SearchScreen />, db.db, makeMockClient(async () => { reads++; return jsonResponse(answer("unused")); }));
  fireEvent.changeText(ui.getByTestId("search-input"), "offline term");
  fireEvent(ui.getByTestId("search-input"), "submitEditing");
  await waitFor(() => expect(ui.getByTestId("search-offline")).toBeTruthy());
  expect(reads).toBe(0);
  expect(getRecentSearches(db.db)[0]).toBe("offline term");
  expect(ui.queryByTestId("search-refresh")).toBeNull();
});
