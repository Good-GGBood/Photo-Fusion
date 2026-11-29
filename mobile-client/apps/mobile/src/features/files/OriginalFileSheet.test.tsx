import { act, cleanupAsync, fireEvent, waitFor, type RenderResult } from "@testing-library/react-native";
import { Profiler, StrictMode } from "react";
import { addNetworkStateListener, NetworkStateType } from "expo-network";
import { sql } from "drizzle-orm";
import {
  createApiClient,
  type FusionFileSource,
  type FusionFileRequest,
} from "@librephotos/api-client";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { renderWithDb, fakeTokens, jsonResponse } from "@/test/test-utils";
import { fusionFileClient, currentFileScope } from "@/lib/fusionFileClient";
import { FileOperationPayload } from "@/mutations/types";
import { rememberFileSource, rememberFileFolders } from "@/mutations/files";
import { notifyOutboxWrite } from "@/sync/triggers";
import { parseJson } from "@/lib/guards";
import { OriginalFileSheet } from "./OriginalFileSheet";

jest.mock("@/lib/fusionFileClient", () => ({
  currentFileScope: jest.fn(),
  fusionFileClient: jest.fn(),
}));
jest.mock("@/sync/triggers", () => ({ notifyOutboxWrite: jest.fn() }));
const scope = { apiRoot: "http://computer:8000/api", ownerId: 1 };
const photoId = "afafafaf-1111-4111-8111-111111111111";
const source: FusionFileSource = {
  photo_id: photoId,
  position: {
    name: "原片.jpg",
    folder: "pf-folder:1",
    trashed: false,
    incarnation: "a".repeat(32),
    stat: { device: "1", inode: "2", size: "3", mtime_ns: "4" },
  },
};
let t: TestDb;
let calls: { url: string; method: string; body: unknown }[];
beforeEach(() => {
  t = createTestDb();
  calls = [];
  seedRemotePhotos(t.db, [remotePhoto({ id: photoId, imageHash: "hashA" })]);
  globalThis.__mockNetworkConnected = true;
  jest.mocked(currentFileScope).mockReturnValue(scope);
  jest.mocked(fusionFileClient).mockReturnValue(
    createApiClient({
      baseUrl: "http://computer:8000",
      tokens: fakeTokens(null, null),
      async fetch(input, init) {
        const url = String(input),
          method = init?.method ?? "GET";
        const body: unknown = init?.body ? parseJson(String(init.body)) : null;
        calls.push({ url, method, body });
        if (url.includes("/source/")) return jsonResponse(source);
        if (url.includes("/folders/"))
          return jsonResponse({
            path: url.includes("folder=pf-folder") ? "pf-folder:2" : null,
            folders: url.includes("folder=pf-folder")
              ? []
              : [{ name: "旅行", path: "pf-folder:2", has_subfolders: false }],
            truncated: false,
          });
        if (url.includes("/preview/"))
          return jsonResponse({
            skipped: false,
            unchanged: false,
            resources: 2,
            position: {
              name: "新名字.jpg",
              folder: "pf-folder:1",
              trashed: false,
            },
          });
        return jsonResponse({}, 500);
      },
    }),
  );
});
afterEach(async () => {
  await cleanupAsync();
  t.close();
  jest.clearAllMocks();
});
function queued(): FusionFileRequest {
  const row = t.db.get<{ payload: string }>(
    sql`SELECT payload FROM outbox WHERE kind='file_operation'`,
  );
  if (!row) throw new Error("No queued original-file operation");
  return FileOperationPayload.parse(parseJson(row.payload)).request;
}

it("never commits the parent directory's cached listing while navigating offline", async () => {
  globalThis.__mockNetworkConnected = false;
  rememberFileSource(t.db, scope, source);
  rememberFileFolders(t.db, scope, photoId, { path: null, folders: [{ name: "Parent", path: "pf-folder:2", has_subfolders: true }], truncated: false });
  rememberFileFolders(t.db, scope, photoId, { path: "pf-folder:2", folders: [{ name: "Child", path: "pf-folder:3", has_subfolders: false }], truncated: false });
  let ui: RenderResult | undefined;
  const snapshots: { parent: boolean; child: boolean }[] = [];
  const observe = () => {
    if (!ui) return;
    snapshots.push({ parent: !!ui.queryByTestId("original-folder-pf-folder:2"), child: !!ui.queryByTestId("original-folder-pf-folder:3") });
  };
  ui = renderWithDb(<Profiler id="offline-folders" onRender={observe}><OriginalFileSheet photoId={photoId} imageHash="hashA" onClose={jest.fn()} /></Profiler>, t.db);
  const view = ui;
  await act(async () => {});
  await waitFor(() => expect(view.getByTestId("original-file-move")).toBeEnabled());
  fireEvent.press(view.getByTestId("original-file-move"));
  await waitFor(() => expect(view.getByTestId("original-folder-pf-folder:2")).toBeTruthy());
  snapshots.length = 0;
  fireEvent.press(view.getByTestId("original-folder-pf-folder:2"));
  expect(snapshots.length).toBeGreaterThan(0);
  expect(snapshots.every(value => !value.parent && value.child)).toBe(true);
});

it("keeps actions disabled until both overlapping folder and source refreshes finish", async () => {
  globalThis.__mockNetworkConnected = false;
  rememberFileSource(t.db, scope, source);
  rememberFileFolders(t.db, scope, photoId, { path: null, folders: [], truncated: false });
  let block = false;
  let sourceReply: ((response: Response) => void) | undefined;
  let folderReply: ((response: Response) => void) | undefined;
  jest.mocked(fusionFileClient).mockReturnValue(createApiClient({
    baseUrl: "http://computer:8000", tokens: fakeTokens(null, null),
    async fetch(input) {
      if (!block) return jsonResponse(source);
      return new Promise<Response>(resolve => {
        if (String(input).includes("/source/")) sourceReply = resolve;
        else folderReply = resolve;
      });
    },
  }));
  const ui = renderWithDb(<OriginalFileSheet photoId={photoId} imageHash="hashA" onClose={jest.fn()} />, t.db);
  await waitFor(() => expect(ui.getByTestId("original-file-move")).toBeEnabled());
  fireEvent.press(ui.getByTestId("original-file-move"));
  await waitFor(() => expect(ui.getByTestId("original-folder-collision")).toBeEnabled());
  const change = jest.mocked(addNetworkStateListener).mock.lastCall?.[0];
  if (!change) throw new Error("Missing connectivity listener");
  block = true;
  act(() => change({ type: NetworkStateType.WIFI, isConnected: true, isInternetReachable: true }));
  await waitFor(() => { expect(sourceReply).toBeDefined(); expect(folderReply).toBeDefined(); });
  await act(async () => { folderReply?.(jsonResponse({ path: null, folders: [{ name: "Fresh folder", path: "pf-folder:3", has_subfolders: false }], truncated: false })); });
  await waitFor(() => expect(ui.getByTestId("original-folder-pf-folder:3")).toBeTruthy());
  expect(ui.getByTestId("original-folder-collision")).toBeDisabled();
  await act(async () => { sourceReply?.(jsonResponse(source)); });
  await waitFor(() => expect(ui.getByTestId("original-folder-collision")).toBeEnabled());
});

it("aborts an in-flight preview on close, including after StrictMode effect replay", async () => {
  let signal: AbortSignal | null | undefined;
  let finish: ((response: Response) => void) | undefined;
  jest.mocked(fusionFileClient).mockReturnValue(createApiClient({
    baseUrl: "http://computer:8000", tokens: fakeTokens(null, null),
    async fetch(input, init) {
      if (String(input).includes("/source/")) return jsonResponse(source);
      signal = init?.signal;
      return new Promise<Response>((resolve) => { finish = resolve; });
    },
  }));
  const ui = renderWithDb(<StrictMode><OriginalFileSheet photoId={photoId} imageHash="hashA" onClose={jest.fn()} /></StrictMode>, t.db);
  await waitFor(() => expect(ui.getByTestId("original-file-name")).toHaveTextContent("原片.jpg"));
  fireEvent.press(ui.getByTestId("original-file-rename"));
  fireEvent.changeText(ui.getByTestId("original-file-name-input"), "cancel.jpg");
  fireEvent.press(ui.getByTestId("original-file-preview"));
  await waitFor(() => expect(signal).toBeDefined());
  expect(signal?.aborted).toBe(false);
  await ui.unmountAsync();
  expect(signal?.aborted).toBe(true);
  await act(async () => { finish?.(jsonResponse({ skipped: false, unchanged: false, resources: 2, position: { name: "cancel.jpg", folder: "pf-folder:1", trashed: false } })); });
  expect(t.db.all(sql`SELECT * FROM outbox`)).toEqual([]);
  expect(notifyOutboxWrite).not.toHaveBeenCalled();
});
it("previews before confirmation and then persists the same id without calling the destructive endpoint", async () => {
  const ui = renderWithDb(
    <OriginalFileSheet
      photoId={photoId}
      imageHash="hashA"
      onClose={jest.fn()}
    />,
    t.db,
  );
  await waitFor(() =>
    expect(ui.getByTestId("original-file-name").props.children).toBe(
      "原片.jpg",
    ),
  );
  fireEvent.press(ui.getByTestId("original-file-rename"));
  fireEvent.changeText(
    ui.getByTestId("original-file-name-input"),
    "新名字.jpg",
  );
  fireEvent.press(ui.getByTestId("original-file-preview"));
  await waitFor(() =>
    expect(ui.getByTestId("original-file-confirmation")).toBeTruthy(),
  );
  expect(t.db.all(sql`SELECT * FROM outbox`)).toEqual([]);
  const preview = calls.find((c) => c.url.endsWith("/preview/"));
  fireEvent.press(ui.getByTestId("original-file-submit"));
  expect(queued()).toEqual(preview?.body);
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  expect(notifyOutboxWrite).toHaveBeenCalledTimes(1);
  expect(ui.queryByTestId("original-file-delete")).toBeNull();
});
it("cancelling a preview does not save or submit an original-file action", async () => {
  const ui = renderWithDb(
    <OriginalFileSheet
      photoId={photoId}
      imageHash="hashA"
      onClose={jest.fn()}
    />,
    t.db,
  );
  await waitFor(() =>
    expect(ui.getByTestId("original-file-name").props.children).toBe(
      "原片.jpg",
    ),
  );
  fireEvent.press(ui.getByTestId("original-file-rename"));
  fireEvent.changeText(
    ui.getByTestId("original-file-name-input"),
    "cancel.jpg",
  );
  fireEvent.press(ui.getByTestId("original-file-preview"));
  await waitFor(() =>
    expect(ui.getByTestId("original-file-confirmation")).toBeTruthy(),
  );
  fireEvent.press(ui.getByTestId("original-file-back"));
  expect(t.db.all(sql`SELECT * FROM outbox`)).toEqual([]);
  expect(notifyOutboxWrite).not.toHaveBeenCalled();
});
it("uses only a previously observed source and folder tree offline", async () => {
  globalThis.__mockNetworkConnected = false;
  rememberFileSource(t.db, scope, source);
  rememberFileFolders(t.db, scope, photoId, {
    path: null,
    folders: [{ name: "旅行", path: "pf-folder:2", has_subfolders: false }],
    truncated: false,
  });
  rememberFileFolders(t.db, scope, photoId, {
    path: "pf-folder:2",
    folders: [],
    truncated: false,
  });
  const ui = renderWithDb(
    <OriginalFileSheet
      photoId={photoId}
      imageHash="hashA"
      onClose={jest.fn()}
    />,
    t.db,
  );
  await act(async () => {});
  await waitFor(() =>
    expect(ui.getByTestId("original-file-move")).toBeEnabled(),
  );
  fireEvent.press(ui.getByTestId("original-file-move"));
  fireEvent.press(ui.getByTestId("original-folder-pf-folder:2"));
  await waitFor(() =>
    expect(ui.getByTestId("original-folder-select")).toBeEnabled(),
  );
  fireEvent.press(ui.getByTestId("original-folder-select"));
  await waitFor(() =>
    expect(ui.getByTestId("original-file-confirmation")).toBeTruthy(),
  );
  fireEvent.press(ui.getByTestId("original-file-submit"));
  expect(queued()).toMatchObject({
    operation: "move",
    target_folder: "pf-folder:2",
  });
  expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
});
it("does not enable file mutations offline when the original has never been read", async () => {
  globalThis.__mockNetworkConnected = false;
  const ui = renderWithDb(
    <OriginalFileSheet
      photoId={photoId}
      imageHash="hashA"
      onClose={jest.fn()}
    />,
    t.db,
  );
  await act(async () => {});
  expect(ui.getByTestId("original-file-rename")).toBeDisabled();
  expect(ui.getByTestId("original-file-move")).toBeDisabled();
  expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
});
