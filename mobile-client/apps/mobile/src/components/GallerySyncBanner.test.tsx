import { fireEvent, waitFor } from "@testing-library/react-native";
import { createTestDb } from "@/db/test-db";
import { upsertSyncState } from "@/db/queries/sync-state";
import { enqueueJob, failJob } from "@/sync/jobs/queue";
import { renderWithDb, mockRouter } from "@/test/test-utils";
import { useSyncStore } from "@/stores/sync";
import i18n from "@/i18n";
import { GallerySyncBanner } from "./GallerySyncBanner";

beforeEach(() => {
  globalThis.__mockNetworkConnected = true;
  useSyncStore.setState({ running: true });
});
it("shows ongoing first sync on any tab and opens diagnostics without starting another sync", async () => {
  const t = createTestDb();
  upsertSyncState(t.db, "photo", {
    status: "running",
    progress_current: 100,
    progress_total: 3006,
  });
  const ui = renderWithDb(<GallerySyncBanner />, t.db);
  try {
    await waitFor(() =>
      expect(
        ui.getByText(
          i18n.t("fusion.syncProgress", { current: 100, total: 3006 }),
        ),
      ).toBeTruthy(),
    );
    fireEvent.press(ui.getByTestId("gallery-sync-banner"));
    expect(mockRouter().push).toHaveBeenCalledWith("/profile/sync");
  } finally {
    ui.unmount();
    t.close();
  }
});
it("shows a retry explanation even after the photo seed has completed", async () => {
  const t = createTestDb();
  upsertSyncState(t.db, "photo", {
    status: "done",
    progress_current: 100,
    progress_total: 100,
  });
  const id = enqueueJob(t.db, {
    kind: "remote_delta",
    payload: { entity: "person" },
  });
  if (id == null) throw new Error("Missing test job");
  failJob(
    t.db,
    { id, attempts: 7 },
    "connection failed",
    1000,
    Number.POSITIVE_INFINITY,
  );
  const ui = renderWithDb(<GallerySyncBanner />, t.db);
  try {
    await waitFor(() =>
      expect(ui.getByText(i18n.t("fusion.syncRetrying"))).toBeTruthy(),
    );
  } finally {
    ui.unmount();
    t.close();
  }
});
it("hides after successful sync and shows offline state before a seed", async () => {
  const t = createTestDb();
  upsertSyncState(t.db, "photo", {
    status: "done",
    progress_current: 100,
    progress_total: 100,
  });
  const ui = renderWithDb(<GallerySyncBanner />, t.db);
  expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
  ui.unmount();
  globalThis.__mockNetworkConnected = false;
  upsertSyncState(t.db, "photo", { status: "running" });
  const offline = renderWithDb(<GallerySyncBanner />, t.db);
  try {
    await waitFor(() =>
      expect(offline.getByText(i18n.t("fusion.syncOffline"))).toBeTruthy(),
    );
  } finally {
    offline.unmount();
    t.close();
  }
});
