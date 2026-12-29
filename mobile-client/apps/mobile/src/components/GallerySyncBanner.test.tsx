import { Text } from "react-native";
import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { DbProvider, type DbChangeSubscribe } from "@/db/provider";
import { createTestDb } from "@/db/test-db";
import { upsertSyncState } from "@/db/queries/sync-state";
import { claimNextJob, enqueueJob, failJob, getJob } from "@/sync/jobs/queue";
import { renderWithDb, mockRouter } from "@/test/test-utils";
import { useSyncStore } from "@/stores/sync";
import i18n from "@/i18n";
import { GallerySyncBanner, ProfileSyncNotice } from "./GallerySyncBanner";

beforeEach(() => {
  mockRouter().push.mockClear();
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
    expect(mockRouter().push).toHaveBeenCalledWith("/profile/sync", { withAnchor: true });
    expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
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

function withFailure() {
  const t = createTestDb();
  upsertSyncState(t.db, "photo", { status: "done" });
  const id = enqueueJob(t.db, { kind: "remote_delta", payload: { entity: "person" } });
  if (id == null) throw new Error("Missing fixture");
  failJob(t.db, { id, attempts: 7 }, "fixture error", 1000, 7);
  const ui = renderWithDb(<GallerySyncBanner><Text>Gallery</Text></GallerySyncBanner>, t.db);
  return { t, ui, id };
}

it.each(["gallery-sync-dismiss", "gallery-sync-close", "gallery-tab-content"])(
  "dismisses the notice from %s without navigating or changing the job", target => {
    const { t, ui, id } = withFailure();
    try {
      const gallery = ui.getByText("Gallery");
      expect(ui.getByText(i18n.t("fusion.syncNeedsAttention"))).toBeTruthy();
      if (target === "gallery-tab-content") fireEvent(ui.getByTestId(target), "touchEnd");
      else fireEvent.press(ui.getByTestId(target));
      expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
      expect(ui.getByText("Gallery")).toBe(gallery);
      expect(mockRouter().push).not.toHaveBeenCalled();
      expect(getJob(t.db, id)?.state).toBe("failed");
      act(() => useSyncStore.setState({ running: false }));
      expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
    } finally {
      ui.unmount();
      t.close();
    }
  },
);

it("expires a notice after eight seconds even if the sync runner updates", () => {
  jest.useFakeTimers();
  const { t, ui } = withFailure();
  try {
    act(() => { jest.advanceTimersByTime(5000); });
    act(() => useSyncStore.setState({ running: false }));
    act(() => { jest.advanceTimersByTime(2999); });
    expect(ui.getByTestId("gallery-sync-banner")).toBeTruthy();
    act(() => { jest.advanceTimersByTime(1); });
    expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
    expect(mockRouter().push).not.toHaveBeenCalled();
  } finally {
    ui.unmount();
    t.close();
    jest.useRealTimers();
  }
});

it("ignores progress ticks after dismissal but shows a newly failed job", async () => {
  const t = createTestDb();
  let notify: (table?: string) => void = () => {};
  const subscribe: DbChangeSubscribe = listener => {
    notify = listener;
    return () => { notify = () => {}; };
  };
  upsertSyncState(t.db, "photo", { status: "running", progress_current: 2, progress_total: 10 });
  const ui = renderWithDb(
    <DbProvider db={t.db} subscribe={subscribe}><GallerySyncBanner /></DbProvider>, t.db,
  );
  try {
    fireEvent.press(ui.getByTestId("gallery-sync-close"));
    upsertSyncState(t.db, "photo", { status: "running", progress_current: 9, progress_total: 10 });
    await act(async () => {
      notify("sync_state");
      await new Promise(resolve => setTimeout(resolve, 160));
    });
    expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
    for (const entity of ["person", "photo"] as const) {
      const id = enqueueJob(t.db, { kind: "remote_delta", payload: { entity } });
      if (id == null) throw new Error("Missing fixture");
      failJob(t.db, { id, attempts: 7 }, "fixture error", 1000, 7);
      notify("job_queue");
      expect(await ui.findByText(i18n.t("fusion.syncNeedsAttention"))).toBeTruthy();
      fireEvent.press(ui.getByTestId("gallery-sync-dismiss"));
      expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
    }
  } finally {
    ui.unmount();
    t.close();
  }
});

it("keeps the active notice in Profile after closing the banner, until the queue recovers", () => {
  const t = createTestDb();
  upsertSyncState(t.db, "photo", { status: "running", progress_current: 1, progress_total: 9 });
  const ui = renderWithDb(<GallerySyncBanner><ProfileSyncNotice /></GallerySyncBanner>, t.db);
  try {
    fireEvent.press(ui.getByTestId("gallery-sync-close"));
    expect(ui.queryByTestId("gallery-sync-banner")).toBeNull();
    fireEvent.press(ui.getByTestId("profile-sync-notice"));
    expect(mockRouter().push).toHaveBeenCalledWith("/profile/sync");
    expect(ui.getByTestId("profile-sync-notice")).toBeTruthy();
    upsertSyncState(t.db, "photo", { status: "done" });
    ui.rerender(<ProfileSyncNotice />);
    expect(ui.queryByTestId("profile-sync-notice")).toBeNull();
  } finally {
    ui.unmount();
    t.close();
  }
});

it("keeps the retry visible in Profile while a worker is retrying", () => {
  const t = createTestDb();
  upsertSyncState(t.db, "photo", { status: "done" });
  const id = enqueueJob(t.db, { kind: "remote_delta", payload: { entity: "person" } });
  if (id == null) throw new Error("Missing test job");
  failJob(t.db, { id, attempts: 1 }, "fixture error", 1000, 7);
  expect(claimNextJob(t.db, Date.now() + 60000)?.id).toBe(id);
  const ui = renderWithDb(<ProfileSyncNotice />, t.db);
  try {
    expect(ui.getByText(i18n.t("fusion.syncRetrying"))).toBeTruthy();
  } finally {
    ui.unmount();
    t.close();
  }
});
