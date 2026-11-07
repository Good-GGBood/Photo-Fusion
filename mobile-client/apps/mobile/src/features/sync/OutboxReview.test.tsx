import { fireEvent, waitFor } from "@testing-library/react-native";
import { sql } from "drizzle-orm";
import { ApiError } from "@librephotos/api-client";
import * as Clipboard from "expo-clipboard";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { putPhotoDetail } from "@/db/queries/detail";
import {
  captionPhoto,
  createAlbum,
  renameAlbum,
  renamePerson,
} from "@/mutations/actions";
import { parkOutbox } from "@/mutations/conflicts";
import type { OutboxRow } from "@/mutations/types";
import { renderWithDb } from "@/test/test-utils";
import { useSyncStore } from "@/stores/sync";
import { useAuthStore } from "@/stores/auth";
import { resumeAfterReview } from "./reviewSync";
import { OutboxReview } from "./OutboxReview";
import { rememberPhotoTags, queuePhotoTags } from "@/mutations/tags";
import { currentFileScope } from "@/lib/fusionFileClient";
jest.mock("@/lib/fusionFileClient", () => ({ currentFileScope: jest.fn() }));
jest.mock("./reviewSync", () => ({
  resumeAfterReview: jest.fn(async () => {}),
}));
jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(async () => {}),
}));
it.each(["phone", "computer"] as const)(
  "shows both person names and applies the %s conflict choice",
  async (choice) => {
    t.db.run(
      sql`INSERT INTO person(id,name,face_count) VALUES(5,'Original',2)`,
    );
    const result = renamePerson(t.db, { personId: 5, name: "Phone name" });
    const pending = t.db.get(
      sql`SELECT * FROM outbox WHERE id=${result.outboxId}`,
    ) as OutboxRow;
    parkOutbox(
      t.db,
      pending,
      new ApiError(
        409,
        "/persons/5/",
        "conflict",
        {
          errors: [{ code: "fusion_metadata_conflict", message: "changed" }],
          conflicts: [
            {
              person_id: 5,
              field: "person_name",
              base: "Original",
              current: "Computer name",
              requested: "Phone name",
            },
          ],
        },
        "changed",
      ),
    );
    const screen = renderWithDb(<OutboxReview />, t.db);
    expect(screen.getByText(/Computer name/)).toBeTruthy();
    expect(screen.getByText(/Phone name/)).toBeTruthy();
    fireEvent.press(screen.getByTestId(`outbox-${choice}-${result.outboxId}`));
    await waitFor(() =>
      expect(resumeAfterReview).toHaveBeenCalledWith(t.db, 1),
    );
    if (choice === "computer")
      expect(t.db.get(sql`SELECT name FROM person WHERE id=5`)).toEqual({
        name: "Computer name",
      });
    else
      expect(
        JSON.parse(
          (
            t.db.get(
              sql`SELECT payload FROM outbox WHERE id=${result.outboxId}`,
            ) as { payload: string }
          ).payload,
        ),
      ).toMatchObject({ name: "Phone name", base: "Computer name" });
  },
);
let t: TestDb, id: number;
beforeEach(() => {
  t = createTestDb();
  globalThis.__mockNetworkConnected = true;
  useSyncStore.setState({ running: false });
  useAuthStore.setState({ userId: 1 });
  jest
    .mocked(currentFileScope)
    .mockReturnValue({ apiRoot: "https://test.local/api", ownerId: 1 });
  seedRemotePhotos(t.db, [remotePhoto({ id: "one", imageHash: "hashA" })]);
  putPhotoDetail(
    t.db,
    "one",
    JSON.stringify({ captions_json: { user_caption: "original" } }),
    1,
  );
  id = captionPhoto(t.db, {
    imageHash: "hashA",
    caption: "saved on phone",
  }).outboxId;
  const row = t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`) as OutboxRow;
  parkOutbox(
    t.db,
    row,
    new ApiError(
      409,
      "/photosedit/savecaption/",
      "conflict",
      {
        errors: [{ code: "fusion_metadata_conflict", message: "changed" }],
        conflicts: [
          {
            image_hash: "hashA",
            field: "comments",
            base: "original",
            current: "saved on computer",
            requested: "saved on phone",
          },
        ],
      },
      "changed",
    ),
  );
});
it("masks another connection's tag evidence, names and thumbnail and offers local dismissal only", async () => {
  t.db.run(sql`DELETE FROM outbox`);
  const scope = { apiRoot: "https://other.local/api", ownerId: 2 },
    photoId = "11111111-1111-4111-8111-111111111111";
  seedRemotePhotos(t.db, [
    remotePhoto({ id: photoId, imageHash: "otherHash" }),
  ]);
  const base = {
    photo_id: photoId,
    incarnation: "a".repeat(32),
    revision: "1",
    tags: [],
  };
  rememberPhotoTags(t.db, scope, base);
  const tagId = queuePhotoTags(t.db, scope, "otherHash", base, [
    { name: "Private other account tag" },
  ]);
  const row = t.db.get<OutboxRow>(sql`SELECT * FROM outbox WHERE id=${tagId}`);
  if (!row) throw new Error("Missing scoped fixture");
  parkOutbox(
    t.db,
    row,
    new ApiError(
      409,
      "/photo-tags/",
      "private",
      {
        code: "fusion_tag_conflict",
        context: {
          base,
          current: base,
          requested: [{ name: "Private other account tag" }],
        },
      },
      "Private remote evidence",
    ),
  );
  const ui = renderWithDb(<OutboxReview />, t.db);
  expect(ui.getByTestId(`outbox-other-connection-${tagId}`)).toBeTruthy();
  expect(ui.queryByText(/Private/)).toBeNull();
  expect(ui.queryByTestId(`outbox-tag-edit-${tagId}`)).toBeNull();
  expect(ui.queryByTestId(`outbox-copy-${tagId}`)).toBeNull();
  fireEvent.press(ui.getByTestId(`outbox-computer-${tagId}`));
  await waitFor(() =>
    expect(
      t.db.get(sql`SELECT * FROM outbox WHERE id=${tagId}`),
    ).toBeUndefined(),
  );
});
afterEach(() => {
  t.close();
  jest.clearAllMocks();
});
it("shows both saved versions and copies the phone text without exposing payload internals", async () => {
  const ui = renderWithDb(<OutboxReview />, t.db);
  expect(ui.getAllByText(/saved on computer/)).toHaveLength(1);
  expect(ui.getAllByText(/saved on phone/)).toHaveLength(1);
  fireEvent.press(ui.getByTestId(`outbox-copy-${id}`));
  await waitFor(() =>
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("saved on phone"),
  );
});
it("the keep-phone button requeues the saved caption with the current computer base", async () => {
  const ui = renderWithDb(<OutboxReview />, t.db);
  fireEvent.press(ui.getByTestId(`outbox-phone-${id}`));
  await waitFor(() => expect(resumeAfterReview).toHaveBeenCalledWith(t.db, 1));
  const row = t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`) as OutboxRow;
  expect(row.state).toBe("pending");
  const payload: unknown = JSON.parse(row.payload ?? "");
  expect(payload).toHaveProperty("base", {
    hashA: "saved on computer",
  });
});
it("the use-computer button cancels only this saved edit and requests authoritative refresh", async () => {
  const ui = renderWithDb(<OutboxReview />, t.db);
  fireEvent.press(ui.getByTestId(`outbox-computer-${id}`));
  await waitFor(() => expect(resumeAfterReview).toHaveBeenCalledWith(t.db, 1));
  expect(t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`)).toBeUndefined();
});
it("explains and cancels queued temporary album actions without deleting photos", async () => {
  t.db.run(sql`DELETE FROM outbox`);
  const created = createAlbum(t.db, { title: "Queued album", photoIds: [] });
  renameAlbum(t.db, { albumId: created.tempId, title: "Queued rename" });
  const saved = t.db.get(
    sql`SELECT * FROM outbox WHERE id=${created.outboxId}`,
  ) as OutboxRow;
  parkOutbox(t.db, saved, new ApiError(403, "/albums/user/edit/", "Denied"));
  const ui = renderWithDb(<OutboxReview />, t.db);
  expect(ui.getByText(/temporary album|暂存的相册/)).toBeTruthy();
  fireEvent.press(ui.getByTestId(`outbox-computer-${created.outboxId}`));
  await waitFor(() => expect(resumeAfterReview).toHaveBeenCalledWith(t.db, 1));
  expect(
    t.db.get(sql`SELECT id FROM user_album WHERE id=${created.tempId}`),
  ).toBeUndefined();
  expect(t.db.all(sql`SELECT * FROM outbox`)).toHaveLength(0);
  expect(t.db.get(sql`SELECT id FROM remote_photo WHERE id='one'`)).toEqual({
    id: "one",
  });
});

it("allows review while unrelated sync work is running", async () => {
  useSyncStore.setState({ running: true });
  const ui = renderWithDb(<OutboxReview />, t.db);
  fireEvent.press(ui.getByTestId(`outbox-phone-${id}`));
  await waitFor(() => expect(resumeAfterReview).toHaveBeenCalledWith(t.db, 1));
  expect(
    (
      t.db.get(sql`SELECT state FROM outbox WHERE id=${id}`) as {
        state: string;
      }
    ).state,
  ).toBe("pending");
});

it.each(["computer", "phone"] as const)(
  "renders and resolves a shared album name using the %s choice",
  async (choice) => {
    t.db.run(sql`DELETE FROM outbox`);
    t.db.run(
      sql`INSERT INTO user_album(id,title,locked,photo_count,shared,favorited) VALUES(10,'Original',0,0,0,0)`,
    );
    const albumId = renameAlbum(t.db, {
      albumId: 10,
      title: "Phone album",
    }).outboxId;
    const saved = t.db.get(
      sql`SELECT * FROM outbox WHERE id=${albumId}`,
    ) as OutboxRow;
    parkOutbox(
      t.db,
      saved,
      new ApiError(
        409,
        "/albums/user/10/",
        "conflict",
        {
          errors: [{ code: "fusion_metadata_conflict", message: "changed" }],
          conflicts: [
            {
              album_id: 10,
              field: "title",
              base: "Original",
              current: "Computer album",
              requested: "Phone album",
            },
          ],
        },
        "changed",
      ),
    );
    const ui = renderWithDb(<OutboxReview />, t.db);
    expect(ui.getAllByText(/Computer album/)).toHaveLength(1);
    expect(ui.getAllByText(/Phone album/)).toHaveLength(1);
    fireEvent.press(ui.getByTestId(`outbox-${choice}-${albumId}`));
    await waitFor(() =>
      expect(resumeAfterReview).toHaveBeenCalledWith(t.db, 1),
    );
    if (choice === "computer") {
      expect(t.db.get(sql`SELECT title FROM user_album WHERE id=10`)).toEqual({
        title: "Computer album",
      });
      expect(
        t.db.get(sql`SELECT * FROM outbox WHERE id=${albumId}`),
      ).toBeUndefined();
    } else {
      const pending = t.db.get(
        sql`SELECT * FROM outbox WHERE id=${albumId}`,
      ) as OutboxRow;
      expect(pending.state).toBe("pending");
      expect(JSON.parse(pending.payload ?? "{}")).toMatchObject({
        title: "Phone album",
        base: "Computer album",
      });
    }
  },
);
