import { fireEvent, waitFor } from "@testing-library/react-native";
import { ProfileScreen } from "./ProfileScreen";
import { mockRouter, renderWithDb, makeMockClient, jsonResponse } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import { seedRemotePhotos, remotePhoto } from "@/db/__tests__/fixtures";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import SELF_USER from "../../../../../packages/api-client/src/__tests__/fixtures/user.json";

function client(isSuperuser: boolean) {
  return makeMockClient(async (url) => {
    if (url.includes("/user/1/"))
      return jsonResponse({ ...SELF_USER, is_superuser: isSuperuser });
    return jsonResponse({}, 404);
  });
}

describe("ProfileScreen", () => {
  let t: TestDb;
  beforeEach(() => {
    t = createTestDb();
    useAuthStore.setState({ userId: 1 });
    useSettingsStore.setState({ serverUrl: "https://demo.local" });
  });
  afterEach(() => t.close());

  it("renders identity, stats, and navigation rows", async () => {
    seedRemotePhotos(t.db, [remotePhoto({ id: "p1", imageHash: "h1" })]);
    const { getByTestId } = renderWithDb(
      <ProfileScreen />,
      t.db,
      client(false),
    );

    await waitFor(() => {
      expect(getByTestId("profile-username")).toBeTruthy();
      expect(getByTestId("stats-card")).toBeTruthy();
      expect(getByTestId("profile-settings-link")).toBeTruthy();
      expect(getByTestId("profile-faces-link")).toBeTruthy();
    });
  });

  it("keeps backup and sync separate, offers phone settings and shows connection help inline", () => {
    const ui = renderWithDb(<ProfileScreen />, t.db, client(false));
    for (const [id, path] of [
      ["profile-backup", "/profile/backup"], ["sync-status-link", "/profile/sync"],
      ["profile-fusion-transfer", "/fusion-transfer"], ["profile-appearance", "/profile/settings"],
      ["profile-sharing-link", "/sharing"], ["profile-licenses", "/licenses"],
    ] as const) {
      fireEvent.press(ui.getByTestId(id));
      expect(mockRouter().push).toHaveBeenLastCalledWith(path);
    }
    expect(ui.getByTestId("profile-backup")).toHaveStyle({ flex: 1, alignItems: "center" });
    expect(ui.getByTestId("sync-status-link")).toHaveStyle({ flex: 1 });
    expect(ui.getByTestId("profile-fusion-transfer")).toHaveStyle({ flex: 1 });
    expect(ui.getByTestId("local-permissions")).toHaveStyle({ flexDirection: "row" });
    expect(ui.queryByTestId("local-account")).toBeNull();
    const help = ui.getByTestId("local-help");
    fireEvent.press(help);
    expect(help).toHaveProp("accessibilityState", { expanded: true });
    fireEvent.press(help);
    expect(help).toHaveProp("accessibilityState", { expanded: false });
  });

  it("offers read-only computer analysis jobs to both normal and superuser accounts", async () => {
    const { getByTestId, queryByTestId } = renderWithDb(
      <ProfileScreen />,
      t.db,
      client(true),
    );
    await waitFor(() =>
      expect(getByTestId("profile-server-link")).toBeTruthy(),
    );

    const nonAdmin = renderWithDb(<ProfileScreen />, t.db, client(false));
    await waitFor(() =>
      expect(nonAdmin.getByTestId("profile-username")).toBeTruthy(),
    );
    expect(nonAdmin.getByTestId("profile-server-link")).toBeTruthy();
    void queryByTestId;
  });
});
