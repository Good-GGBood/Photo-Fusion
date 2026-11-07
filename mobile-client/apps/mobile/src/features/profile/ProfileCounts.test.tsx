import { act, waitFor } from "@testing-library/react-native";
import { sql } from "drizzle-orm";
import { DbProvider, type DbChangeSubscribe } from "@/db/provider";
import { createTestDb, type TestDb } from "@/db/test-db";
import { seedRemotePhotos, remotePhoto } from "@/db/__tests__/fixtures";
import {
  renderWithProviders,
  makeMockClient,
  jsonResponse,
} from "@/test/test-utils";
import { useAuthStore } from "@/stores/auth";
import { ProfileScreen } from "./ProfileScreen";
import i18n from "@/i18n";
import SELF_USER from "../../../../../packages/api-client/src/__tests__/fixtures/user.json";

let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  useAuthStore.setState({ userId: 1, status: "authenticated" });
});
afterEach(() => t.close());
it("keeps header image/video counts live through directory trash and restore instead of using cached server totals", async () => {
  seedRemotePhotos(t.db, [
    remotePhoto({ id: "a" }),
    remotePhoto({ id: "b" }),
    remotePhoto({ id: "c" }),
    remotePhoto({ id: "v", type: "video" }),
  ]);
  const listeners = new Set<Parameters<DbChangeSubscribe>[0]>();
  const subscribe: DbChangeSubscribe = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const client = makeMockClient(async () =>
    jsonResponse({ ...SELF_USER, photo_count: 900 }),
  );
  const view = renderWithProviders(
    <DbProvider db={t.db} subscribe={subscribe}>
      <ProfileScreen />
    </DbProvider>,
    client,
  );
  const expectCounts = async (photos: number) =>
    waitFor(() =>
      expect(view.getByTestId("profile-storage").props.children).toBe(
        i18n.t("profile.storage", { photos, videos: 1 }),
      ),
    );
  await expectCounts(3);
  act(() => {
    t.db.run(sql`UPDATE remote_photo SET in_trashcan=1 WHERE id IN ('a','b')`);
    listeners.forEach((listener) => listener("remote_photo"));
  });
  await expectCounts(1);
  act(() => {
    t.db.run(sql`UPDATE remote_photo SET in_trashcan=0 WHERE id IN ('a','b')`);
    listeners.forEach((listener) => listener("remote_photo"));
  });
  await expectCounts(3);
});
