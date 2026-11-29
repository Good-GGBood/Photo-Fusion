import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { StrictMode } from "react";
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
afterEach(() => {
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
  ui.unmount();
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
