import { fireEvent, waitFor } from "@testing-library/react-native";
import { sql } from "drizzle-orm";
import { SettingsScreen } from "./SettingsScreen";
import { renderWithDb, makeMockClient, jsonResponse } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toasts";
import SELF_USER from "../../../../../packages/api-client/src/__tests__/fixtures/user.json";
import { grantTestAccount } from "@/test/grants";

// Avoid pulling the expo-native sync chain (and real network) into the test.
jest.mock("@/sync/run", () => ({ runSync: jest.fn<void, unknown[]>() }));

function client(onPatch?: (body: unknown) => void) {
  return makeMockClient(async (url, init) => {
    if (url.includes("/user/1/") && init?.method === "PATCH") {
      onPatch?.(JSON.parse(String(init.body)));
      return jsonResponse({ ...SELF_USER, favorite_min_rating: 2 });
    }
    if (url.includes("/user/1/"))
      return jsonResponse({ ...SELF_USER, favorite_min_rating: 4 });
    return jsonResponse({}, 404);
  });
}

describe("SettingsScreen", () => {
  let t: TestDb;
  beforeEach(() => {
    t = createTestDb();
    grantTestAccount(t.db);
    useToastStore.setState({ toasts: [] });
    useSettingsStore.setState({
      theme: "system",
      locale: "en",
      thumbCapBytes: 2 * 1024 * 1024 * 1024,
    });
    globalThis.__mockNetworkConnected = true;
  });
  afterEach(() => t.close());

  it("switches the theme preference", async () => {
    const { getByTestId } = renderWithDb(<SettingsScreen />, t.db, client());
    fireEvent.press(getByTestId("theme-dark"));
    expect(useSettingsStore.getState().theme).toBe("dark");
  });

  it("changes the UI language", async () => {
    const { getByTestId } = renderWithDb(<SettingsScreen />, t.db, client());
    fireEvent.press(getByTestId("settings-language"));
    await waitFor(() => expect(getByTestId("language-zh-Hans")).toBeTruthy());
    fireEvent.press(getByTestId("language-zh-Hans"));
    await waitFor(() =>
      expect(useSettingsStore.getState().locale).toBe("zh-Hans"),
    );
  });

  it("sets the thumb cache cap and clears the cache", async () => {
    t.db.run(
      sql`INSERT INTO thumb_cache (photo_id, file_path, size_bytes, last_used) VALUES ('p', '/x', 1000, 1)`,
    );
    const { getByTestId } = renderWithDb(<SettingsScreen />, t.db, client());
    fireEvent.press(getByTestId("cap-5"));
    expect(useSettingsStore.getState().thumbCapBytes).toBe(
      5 * 1024 * 1024 * 1024,
    );

    fireEvent.press(getByTestId("clear-cache"));
    const row = t.db.get(sql`SELECT COUNT(*) AS c FROM thumb_cache`) as {
      c: number;
    };
    expect(row.c).toBe(0);
  });

  it("toggles a backup rule", async () => {
    const { getByTestId } = renderWithDb(<SettingsScreen />, t.db, client());
    fireEvent(getByTestId("toggle-charging"), "valueChange", true);
    const row = t.db.get(
      sql`SELECT value FROM app_meta WHERE key = 'backup_charging_only'`,
    ) as { value: string };
    expect(row.value).toBe("1");
  });

  it("does not expose or change the server rating threshold in Photo Fusion", () => {
    let body: unknown;
    const { queryByTestId } = renderWithDb(
      <SettingsScreen />,
      t.db,
      client((b) => (body = b)),
    );
    expect(queryByTestId("fav-rating-2")).toBeNull();
    expect(body).toBeUndefined();
  });

  it("uses desktop account/AI management instructions instead of unsupported phone password and scan requests", async () => {
    let body: unknown;
    const ui = renderWithDb(
      <SettingsScreen />,
      t.db,
      client((b) => (body = b)),
    );
    expect(ui.queryByTestId("change-password")).toBeNull();
    expect(ui.queryByTestId("settings-scan")).toBeNull();
    expect(ui.queryByTestId("password-prompt")).toBeNull();
    expect(
      ui.getByTestId("settings-account-management").props.children,
    ).toContain("Mobile connection");
    expect(
      ui.getByTestId("settings-analysis-management").props.children,
    ).toContain("Smart library");
    expect(ui.getByTestId("settings-computer-address").props.children).toBe(
      "https://test.local",
    );
    await waitFor(() =>
      expect(ui.getByTestId("settings-account-name").props.children).toBe(
        SELF_USER.username,
      ),
    );
    expect(body).toBeUndefined();
  });
});
