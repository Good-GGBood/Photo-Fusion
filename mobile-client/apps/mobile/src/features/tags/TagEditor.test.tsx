import { act, cleanupAsync, fireEvent, waitFor } from "@testing-library/react-native";
import { useLayoutEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { ApiError, type FusionPhotoTags } from "@librephotos/api-client";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "@/db/test-db";
import { grantTestAccount } from "@/test/grants";
import { makeQueryClient } from "@/providers/AppProviders";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { jsonResponse, makeMockClient, renderWithDb } from "@/test/test-utils";
import { fusionFileClient, currentFileScope } from "@/lib/fusionFileClient";
import {
  rememberPhotoTags,
  photoTagSnapshot,
  pendingTagSet,
  queuePhotoTags,
} from "@/mutations/tags";
import { parkOutbox } from "@/mutations/conflicts";
import type { OutboxRow } from "@/mutations/types";
import { notifyOutboxWrite } from "@/sync/triggers";
import { TagEditor } from "./TagEditor";
import { useTagEditor } from "./useTagEditor";
import { usePhotoTags } from "./usePhotoTags";
jest.mock("@/lib/fusionFileClient", () => ({
  currentFileScope: jest.fn(),
  fusionFileClient: jest.fn(),
}));
jest.mock("@/sync/triggers", () => ({ notifyOutboxWrite: jest.fn() }));
const scope = { apiRoot: "https://test.local/api", ownerId: 1 },
  photoId = "11111111-1111-4111-8111-111111111111";
const tag = { id: 9, name: "Existing tag", incarnation: "a".repeat(32) };
const source: FusionPhotoTags = {
  photo_id: photoId,
  incarnation: "b".repeat(32),
  revision: "9",
  tags: [tag],
};
let db: TestDb;
beforeEach(() => {
  db = createTestDb();
  grantTestAccount(db.db);
  globalThis.__mockNetworkConnected = true;
  seedRemotePhotos(db.db, [remotePhoto({ id: photoId, imageHash: "hashA" })]);
  jest.mocked(currentFileScope).mockReturnValue(scope);
  jest
    .mocked(fusionFileClient)
    .mockReturnValue(
      makeMockClient(async (url) =>
        jsonResponse(
          url.includes("/choices/")
            ? {
                results: [{ ...tag, group_name: "Default", photo_count: 1 }],
                next_cursor: null,
              }
            : source,
        ),
      ),
    );
});
afterEach(async () => {
  await cleanupAsync();
  db.close();
  jest.clearAllMocks();
});
it("uses the native snapshot, removes membership, adds a typed name and persists intent before notifying sync", async () => {
  const onClose = jest.fn();
  const ui = renderWithDb(
    <TagEditor photoId={photoId} imageHash="hashA" onClose={onClose} />,
    db.db,
  );
  await waitFor(() => expect(ui.getByTestId("tag-selected-0")).toBeTruthy());
  fireEvent.press(ui.getByTestId("tag-selected-0"));
  fireEvent.changeText(ui.getByTestId("tag-editor-search"), "New phone tag");
  fireEvent.press(ui.getByTestId("tag-editor-by-name"));
  await waitFor(() => expect(ui.getByTestId("tag-selected-0")).toBeTruthy());
  fireEvent.press(ui.getByTestId("tag-editor-save"));
  expect(pendingTagSet(db.db, photoId)?.payload.request).toMatchObject({
    base: [tag],
    tags: [{ name: "New phone tag" }],
  });
  expect(notifyOutboxWrite).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});
function Harness({ reviewId, subjectId = photoId, imageHash = "hashA" }: { reviewId?: number; subjectId?: string; imageHash?: string }) {
  const state = useTagEditor(subjectId, imageHash, reviewId);
  return (
    <View>
      <Text testID="base">{JSON.stringify(state.base)}</Text>
      <Text testID="selection">{state.selected.map(tag => tag.name).join(",")}</Text>
      <Text testID="choices">{state.choices.map((t) => t.name).join(",")}</Text>
      <Text testID="can-save">{String(state.canSave)}</Text>
      <Pressable
        testID="dirty"
        onPress={() => state.toggle({ name: "Phone draft" })}
      />
      <Pressable testID="refresh" onPress={state.refresh} />
      <Pressable
        testID="more"
        onPress={() => {
          void state.more();
        }}
      />
      <Pressable testID="query" onPress={() => state.setQuery("new")} />
      <Pressable
        testID="save"
        onPress={() => {
          state.save();
        }}
      />
    </View>
  );
}
it("queues with an observed offline base and refuses an unknown offline source", async () => {
  globalThis.__mockNetworkConnected = false;
  rememberPhotoTags(db.db, scope, source);
  const client = makeMockClient(async () => {
    throw new TypeError("offline");
  });
  jest.mocked(fusionFileClient).mockReturnValue(client);
  const ui = renderWithDb(<Harness />, db.db);
  await waitFor(() =>
    expect(ui.getByTestId("can-save").props.children).toBe("true"),
  );
  fireEvent.press(ui.getByTestId("dirty"));
  fireEvent.press(ui.getByTestId("save"));
  expect(pendingTagSet(db.db, photoId)?.payload.request.base).toEqual([tag]);
  await ui.unmountAsync();
  db.close();
  db = createTestDb();
  seedRemotePhotos(db.db, [remotePhoto({ id: photoId, imageHash: "hashA" })]);
  const unknown = renderWithDb(<Harness />, db.db);
  await waitFor(() =>
    expect(unknown.getByTestId("can-save").props.children).toBe("false"),
  );
});
it("refresh does not silently replace the base after the user edits a selection", async () => {
  let latest = source;
  jest
    .mocked(fusionFileClient)
    .mockReturnValue(
      makeMockClient(async (url) =>
        jsonResponse(
          url.includes("/choices/")
            ? { results: [], next_cursor: null }
            : latest,
        ),
      ),
    );
  const ui = renderWithDb(<Harness />, db.db);
  await waitFor(() =>
    expect(ui.getByTestId("can-save").props.children).toBe("true"),
  );
  fireEvent.press(ui.getByTestId("dirty"));
  latest = { ...source, revision: "10", tags: [] };
  fireEvent.press(ui.getByTestId("refresh"));
  await waitFor(() =>
    expect(ui.getByTestId("can-save").props.children).toBe("true"),
  );
  fireEvent.press(ui.getByTestId("save"));
  expect(pendingTagSet(db.db, photoId)?.payload.request.base).toEqual([tag]);
});
it("explicit review reads the fresh base and creates a new operation even for the same requested names", async () => {
  rememberPhotoTags(db.db, scope, source);
  const id = queuePhotoTags(db.db, scope, "hashA", source, [
    { name: "Retained" },
  ]);
  const saved = db.db.get<OutboxRow>(sql`SELECT * FROM outbox WHERE id=${id}`);
  if (!saved) throw new Error("Missing fixture request");
  const before = pendingTagSet(db.db, photoId)?.payload.request.operation_id;
  parkOutbox(db.db, saved, new ApiError(409, "/photo-tags/", "changed"));
  const current = { ...source, revision: "12", tags: [] };
  jest
    .mocked(fusionFileClient)
    .mockReturnValue(
      makeMockClient(async (url) =>
        jsonResponse(
          url.includes("/choices/")
            ? { results: [], next_cursor: null }
            : current,
        ),
      ),
    );
  const ui = renderWithDb(<Harness reviewId={id} />, db.db);
  await waitFor(() =>
    expect(ui.getByTestId("can-save").props.children).toBe("true"),
  );
  fireEvent.press(ui.getByTestId("save"));
  const after = pendingTagSet(db.db, photoId)?.payload.request;
  expect(after?.operation_id).not.toBe(before);
  expect(after?.base).toEqual([]);
  expect(after?.tags).toEqual([{ name: "Retained" }]);
});
it("late pagination for an old search cannot append rows to the new query", async () => {
  let reply: ((response: Response) => void) | undefined;
  jest.mocked(fusionFileClient).mockReturnValue(
    makeMockClient(async (url) => {
      if (!url.includes("/choices/")) return jsonResponse(source);
      if (url.includes("cursor=1"))
        return new Promise<Response>((resolve) => {
          reply = resolve;
        });
      return jsonResponse({
        results: [
          {
            ...tag,
            name: url.includes("q=new") ? "New query" : "Old query",
            group_name: "",
            photo_count: 0,
          },
        ],
        next_cursor: url.includes("q=new") ? null : 1,
      });
    }),
  );
  const ui = renderWithDb(<Harness />, db.db);
  await waitFor(() =>
    expect(ui.getByTestId("choices").props.children).toBe("Old query"),
  );
  fireEvent.press(ui.getByTestId("more"));
  await waitFor(() => expect(reply).toBeDefined());
  fireEvent.press(ui.getByTestId("query"));
  await waitFor(() =>
    expect(ui.getByTestId("choices").props.children).toBe("New query"),
  );
  await act(async () => {
    reply?.(
      jsonResponse({
        results: [
          {
            ...tag,
            id: 10,
            name: "Late old page",
            group_name: "",
            photo_count: 0,
          },
        ],
        next_cursor: null,
      }),
    );
  });
  expect(ui.getByTestId("choices").props.children).toBe("New query");
});
type StatusCommit = { subject: string; source: string | null; tags: string[]; pending: boolean };
function StatusHarness({ active = false, subjectId = photoId, onCommit }: { active?: boolean; subjectId?: string; onCommit?: (value: StatusCommit) => void }) {
  const status = usePhotoTags(subjectId, active);
  useLayoutEffect(() => { onCommit?.({ subject: subjectId, source: status.source?.photo_id ?? null, tags: status.tags?.map(tag => tag.name ?? "") ?? [], pending: status.pending }); }, [onCommit, subjectId, status.source, status.tags, status.pending]);
  return <View><Text testID="needs-review">{String(status.needsReview)}</Text><Text testID="status-revision">{status.source?.revision ?? ""}</Text></View>;
}
it.each([
  { state: "failed", attempts: 1, review: false },
  { state: "failed", attempts: 8, review: true },
  { state: "conflict", attempts: 1, review: true },
])("shows review only for retained conflicts or exhausted attempts: $state/$attempts", ({ state, attempts, review }) => {
  rememberPhotoTags(db.db, scope, source);
  const id = queuePhotoTags(db.db, scope, "hashA", source, [{ name: "Retained" }]);
  db.db.run(sql`UPDATE outbox SET state=${state},attempts=${attempts} WHERE id=${id}`);
  const ui = renderWithDb(<StatusHarness />, db.db);
  expect(ui.getByTestId("needs-review").props.children).toBe(String(review));
});

it("never commits the previous photo's offline tags or pending selection after a subject change", async () => {
  globalThis.__mockNetworkConnected = false;
  const otherId = "22222222-2222-4222-8222-222222222222";
  seedRemotePhotos(db.db, [remotePhoto({ id: otherId, imageHash: "hashB" })]);
  rememberPhotoTags(db.db, scope, source);
  rememberPhotoTags(db.db, scope, { ...source, photo_id: otherId, tags: [{ ...tag, id: 10, name: "Other photo" }] });
  queuePhotoTags(db.db, scope, "hashA", source, [{ name: "Old pending selection" }]);
  const committed = jest.fn<void, [StatusCommit]>();
  const ui = renderWithDb(<StatusHarness onCommit={committed} />, db.db);
  await act(async () => {});
  committed.mockClear();
  ui.rerender(<StatusHarness subjectId={otherId} onCommit={committed} />);
  const snapshots = committed.mock.calls.map(([value]) => value).filter(value => value.subject === otherId);
  expect(snapshots.length).toBeGreaterThan(0);
  expect(snapshots.every(value => value.source === otherId && !value.pending && value.tags.join(",") === "Other photo")).toBe(true);
});

it("refreshes authoritative metadata on mount despite the app's five-minute query cache", async () => {
  let latest = source;
  const client = makeMockClient(async () => jsonResponse(latest));
  jest.mocked(fusionFileClient).mockReturnValue(client);
  const queries = makeQueryClient("fixture");
  const ui = renderWithDb(<View><StatusHarness key="first" active /></View>, db.db, client, queries);
  await waitFor(() => expect(ui.getByTestId("status-revision")).toHaveTextContent("9"));
  latest = { ...source, revision: "10" };
  ui.rerender(<View><StatusHarness key="first" active /><StatusHarness key="second" active /></View>);
  await waitFor(() => {
    const revisions = ui.getAllByTestId("status-revision");
    expect(revisions).toHaveLength(2);
    for (const node of revisions) expect(node).toHaveTextContent("10");
  });
});

it("clears an edited base and selection before a different photo finishes loading", async () => {
  const otherId = "22222222-2222-4222-8222-222222222222";
  seedRemotePhotos(db.db, [remotePhoto({ id: otherId, imageHash: "hashB" })]);
  let reply: ((response: Response) => void) | undefined;
  const client = makeMockClient(async (url) => {
    if (url.includes("/choices/")) return jsonResponse({ results: [], next_cursor: null });
    if (url.includes(otherId)) return new Promise<Response>(resolve => { reply = resolve; });
    return jsonResponse(source);
  });
  jest.mocked(fusionFileClient).mockReturnValue(client);
  const queries = makeQueryClient("fixture");
  queries.setDefaultOptions({ queries: { ...queries.getDefaultOptions().queries, placeholderData: (previous: unknown) => previous } });
  const ui = renderWithDb(<Harness />, db.db, client, queries);
  await waitFor(() => expect(ui.getByTestId("can-save")).toHaveTextContent("true"));
  fireEvent.press(ui.getByTestId("dirty"));
  expect(ui.getByTestId("selection")).toHaveTextContent(/Phone draft/);
  ui.rerender(<Harness subjectId={otherId} imageHash="hashB" />);
  expect(ui.getByTestId("base")).toHaveTextContent("null");
  expect(ui.getByTestId("selection")).toHaveTextContent("");
  expect(ui.getByTestId("can-save")).toHaveTextContent("false");
  await waitFor(() => expect(reply).toBeDefined());
  await act(async () => { reply?.(jsonResponse({ ...source, photo_id: otherId, tags: [] })); });
  await waitFor(() => expect(ui.getByTestId("can-save")).toHaveTextContent("true"));
  expect(ui.getByTestId("base")).toHaveTextContent(new RegExp(otherId));
  expect(ui.getByTestId("selection")).not.toHaveTextContent(/Phone draft/);
});

it("cancels hidden tag reads and ignores a late response instead of writing it to the cache", async () => {
  let signal: AbortSignal | null | undefined;
  let reply: ((response: Response) => void) | undefined;
  jest.mocked(fusionFileClient).mockReturnValue(makeMockClient(async (_url, init) => {
    signal = init?.signal;
    return new Promise<Response>(resolve => { reply = resolve; });
  }));
  const ui = renderWithDb(<StatusHarness active />, db.db);
  await waitFor(() => expect(signal).toBeDefined());
  expect(signal?.aborted).toBe(false);
  ui.rerender(<StatusHarness />);
  expect(signal?.aborted).toBe(true);
  await act(async () => { reply?.(jsonResponse(source)); });
  expect(photoTagSnapshot(db.db, scope, photoId)).toBeNull();
});
