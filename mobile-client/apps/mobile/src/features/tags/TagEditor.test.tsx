import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { Pressable, Text, View } from "react-native";
import { ApiError, type FusionPhotoTags } from "@librephotos/api-client";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "@/db/test-db";
import { grantTestAccount } from "@/test/grants";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { jsonResponse, makeMockClient, renderWithDb } from "@/test/test-utils";
import { fusionFileClient, currentFileScope } from "@/lib/fusionFileClient";
import {
  rememberPhotoTags,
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
afterEach(() => {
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
function Harness({ reviewId }: { reviewId?: number }) {
  const state = useTagEditor(photoId, "hashA", reviewId);
  return (
    <View>
      <Text testID="base">{JSON.stringify(state.base)}</Text>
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
  ui.unmount();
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
function StatusHarness() {
  const status = usePhotoTags(photoId, false);
  return <Text testID="needs-review">{String(status.needsReview)}</Text>;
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
