import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { grantTestAccount } from "@/test/grants";
import { bindMutations } from "@/mutations/useMutations";
import { useSettingsStore } from "@/stores/settings";
import { useAuthStore } from "@/stores/auth";
import { useToastStore } from "@/stores/toasts";
import type { AppDatabase } from "@/db/types";

jest.mock("@/sync/triggers", () => ({
  notifyOutboxWrite: jest.fn<void, unknown[]>(),
}));
let t: TestDb;
const readonly = { upload: false, edit: false, delete: false, share: false };
beforeEach(() => {
  t = createTestDb();
  grantTestAccount(t.db);
  seedRemotePhotos(t.db, [remotePhoto({ id: "p", imageHash: "h" })]);
  t.db.run(
    sql`INSERT INTO user_album(id,title,owner_id,locked) VALUES(1,'Collection',1,0)`,
  );
  t.db.run(sql`INSERT INTO person(id,name) VALUES(1,'Ada')`);
  useToastStore.setState({ toasts: [] });
});
afterEach(() => t.close());
function snapshot() {
  return [
    "remote_photo",
    "remote_photo_detail",
    "user_album",
    "user_album_photo",
    "person",
    "outbox",
  ].map((table) => t.db.all(sql.raw(`SELECT * FROM ${table} ORDER BY 1`)));
}
it("rejects every unauthorized optimistic edit without touching photo data, albums, people or outbox", () => {
  grantTestAccount(t.db, readonly);
  const notify = jest.fn<void, [AppDatabase]>();
  const actions = bindMutations(t.db, notify);
  const before = snapshot();
  expect(actions.favorite(["h"], true)).toBeNull();
  expect(actions.hide(["h"], true)).toBeNull();
  expect(actions.trash(["h"], true)).toBeNull();
  expect(actions.rate("h", 4)).toBeNull();
  expect(actions.caption("h", "Must not save")).toBeNull();
  expect(actions.addToAlbum(1, "Collection", ["p"], ["h"])).toBeNull();
  expect(actions.removeFromAlbum(1, "Collection", ["p"], ["h"])).toBeNull();
  expect(actions.createAlbum("Must not create", [])).toBeNull();
  expect(actions.renameAlbum(1, "Must not rename")).toBeNull();
  expect(actions.renamePerson(1, "Must not rename")).toBeNull();
  expect(snapshot()).toEqual(before);
  expect(notify).not.toHaveBeenCalled();
  expect(useToastStore.getState().toasts.length).toBeGreaterThan(0);
});
it("keeps editing and deletion independent, including offline optimistic changes", () => {
  const notify = jest.fn<void, [AppDatabase]>();
  const actions = bindMutations(t.db, notify);
  grantTestAccount(t.db, { ...readonly, edit: true });
  actions.favorite(["h"], true);
  expect(actions.trash(["h"], true)).toBeNull();
  expect(
    t.db.get(
      sql`SELECT is_favorite,in_trashcan FROM remote_photo WHERE id='p'`,
    ),
  ).toEqual({ is_favorite: 1, in_trashcan: 0 });
  grantTestAccount(t.db, { ...readonly, delete: true });
  expect(actions.hide(["h"], true)).toBeNull();
  actions.trash(["h"], true);
  expect(
    t.db.get(sql`SELECT hidden,in_trashcan FROM remote_photo WHERE id='p'`),
  ).toEqual({ hidden: 0, in_trashcan: 1 });
  expect(t.db.get(sql`SELECT COUNT(*) AS c FROM outbox`)).toEqual({ c: 2 });
  expect(notify).toHaveBeenCalledTimes(2);
});
it("rechecks cached rights at invocation rather than trusting a callback created before revocation", () => {
  const notify = jest.fn<void, [AppDatabase]>();
  const saved = bindMutations(t.db, notify).favorite;
  grantTestAccount(t.db, readonly);
  const before = snapshot();
  expect(saved(["h"], true)).toBeNull();
  expect(snapshot()).toEqual(before);
  expect(notify).not.toHaveBeenCalled();
});
it("refuses an old account's binder after computer/user switch and retains existing queued intent", () => {
  const actions = bindMutations(t.db, () => {});
  expect(actions.caption("h", "Offline intent")).not.toBeNull();
  expect(t.db.get(sql`SELECT COUNT(*) AS c FROM outbox`)).toEqual({ c: 1 });
  const before = snapshot();
  useSettingsStore.setState({ serverUrl: "https://another.local" });
  expect(actions.favorite(["h"], true)).toBeNull();
  useSettingsStore.setState({ serverUrl: "https://test.local" });
  useAuthStore.setState({ userId: 2 });
  expect(actions.trash(["h"], true)).toBeNull();
  expect(snapshot()).toEqual(before);
});
