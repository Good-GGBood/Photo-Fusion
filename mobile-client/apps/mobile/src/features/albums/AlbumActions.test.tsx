import { renderWithDb } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import { upsertUserAlbums } from "@/db/writers";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { rememberAccountPermissions } from "./accountPermissions";
import { AlbumDetailScreen } from "./AlbumDetailScreen";
import { AlbumPickerSheet } from "@/components/AlbumPickerSheet";

let t: TestDb;
const scope = JSON.stringify(["https://test.local", 1]);
beforeEach(() => {
  t = createTestDb();
  useAuthStore.setState({ userId: 1, status: "authenticated" });
  useSettingsStore.setState({ serverUrl: "https://test.local" });
  rememberAccountPermissions(t.db, scope, {
    upload: false,
    edit: true,
    delete: false,
    share: true,
  });
  upsertUserAlbums(t.db, [
    {
      id: 1,
      title: "Desktop root",
      locked: true,
      ownerId: 1,
      shared: false,
      favorited: false,
      coverHash: null,
      photoCount: 0,
      createdOn: 1,
      lastModified: 1,
    },
    {
      id: 2,
      title: "My collection",
      locked: false,
      ownerId: 1,
      shared: false,
      favorited: false,
      coverHash: null,
      photoCount: 0,
      createdOn: 1,
      lastModified: 1,
    },
  ]);
});
afterEach(() => t.close());
it("hides native-directory rename while retaining sharing explicitly granted by the computer", () => {
  const view = renderWithDb(
    <AlbumDetailScreen
      title="Root"
      album={{ id: 1, kind: "user" }}
      query={() => []}
    />,
    t.db,
  );
  expect(view.queryByTestId("album-rename-button")).toBeNull();
  expect(view.getByTestId("album-share-button")).toBeTruthy();
  expect(view.getByTestId("album-read-only")).toBeTruthy();
});
it("hides collection editing and sharing for a read-only account", () => {
  rememberAccountPermissions(t.db, scope, {
    upload: false,
    edit: false,
    delete: false,
    share: false,
  });
  const view = renderWithDb(
    <AlbumDetailScreen
      title="Collection"
      album={{ id: 2, kind: "user" }}
      query={() => []}
    />,
    t.db,
  );
  expect(view.queryByTestId("album-rename-button")).toBeNull();
  expect(view.queryByTestId("album-share-button")).toBeNull();
});
it("allows collection rename and filters locked directories from the membership picker", () => {
  const detail = renderWithDb(
    <AlbumDetailScreen
      title="Collection"
      album={{ id: 2, kind: "user" }}
      query={() => []}
    />,
    t.db,
  );
  expect(detail.getByTestId("album-rename-button")).toBeTruthy();
  detail.unmount();
  const picker = renderWithDb(
    <AlbumPickerSheet
      visible
      onPick={() => {}}
      onCreate={() => {}}
      onCancel={() => {}}
    />,
    t.db,
  );
  expect(picker.queryByTestId("album-pick-1")).toBeNull();
  expect(picker.getByTestId("album-pick-2")).toBeTruthy();
});
