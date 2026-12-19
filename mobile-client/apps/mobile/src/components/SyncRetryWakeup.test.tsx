import { act } from "@testing-library/react-native";
import { AppState } from "react-native";
import { sql } from "drizzle-orm";
import { claimNextJob, enqueueJob, pendingJobCount } from "@/sync/jobs/queue";
import { createTestDb, type TestDb } from "@/db/test-db";
import { enqueueOutbox, failOutboxRow } from "@/mutations/outbox";
import { renderWithDb } from "@/test/test-utils";
import { useAuthStore } from "@/stores/auth";
import { useSyncStore } from "@/stores/sync";
import { runSync } from "@/sync/run";
import { SyncRetryWakeup } from "./SyncRetryWakeup";
jest.mock("@/sync/run", () => ({ runSync: jest.fn(async () => null) }));
let t: TestDb;
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(1000);
  jest.clearAllMocks();
  t = createTestDb();
  globalThis.__mockNetworkConnected = true;
  useAuthStore.setState({ userId: 7 });
  useSyncStore.setState({ running: false });
  const id = enqueueOutbox(t.db, "caption", {
    imageHash: "hashA",
    caption: "saved",
  });
  failOutboxRow(t.db, id, "offline", 1000);
});
afterEach(() => {
  t.close();
  jest.useRealTimers();
  jest.restoreAllMocks();
});
it("wakes an expired foreground outbox retry without another connectivity event or user action", async () => {
  const ui = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  expect(runSync).not.toHaveBeenCalled();
  await act(async () => {
    jest.advanceTimersByTime(30000);
  });
  expect(runSync).toHaveBeenCalledWith(t.db, {
    userId: 7,
    reason: "foreground",
    resumePending: true,
  });
  ui.unmount();
});
it("does not retry offline and cancels its deadline when the app goes to the background", async () => {
  const subscription = jest.spyOn(AppState, "addEventListener");
  globalThis.__mockNetworkConnected = false;
  const ui = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  await act(async () => {
    jest.advanceTimersByTime(30000);
  });
  expect(runSync).not.toHaveBeenCalled();
  ui.unmount();
  globalThis.__mockNetworkConnected = true;
  const second = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  const call = subscription.mock.calls.filter((c) => c[0] === "change").at(-1);
  if (!call) throw new Error("Missing AppState subscription");
  act(() => call[1]("background"));
  await act(async () => {
    jest.advanceTimersByTime(30000);
  });
  expect(runSync).not.toHaveBeenCalled();
  second.unmount();
});
it("schedules a due edit ahead of more photo work without starting another sync", async () => {
  useSyncStore.setState({ running: true });
  enqueueJob(t.db, { kind: "hash_batch" });
  const ui = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  await act(async () => { jest.advanceTimersByTime(1000); });
  expect(pendingJobCount(t.db)).toBe(1);
  await act(async () => { jest.advanceTimersByTime(29000); });
  expect(pendingJobCount(t.db)).toBe(2);
  expect(claimNextJob(t.db)?.kind).toBe("outbox_replay");
  expect(claimNextJob(t.db)?.kind).toBe("hash_batch");
  expect(runSync).not.toHaveBeenCalled();
  ui.unmount();
});

it("prioritizes new favorites during prefetch and keeps a single replay job", async () => {
  useSyncStore.setState({ running: true });
  enqueueOutbox(t.db, "favorite", { imageHashes: ["p1"], favorite: true });
  enqueueJob(t.db, { kind: "thumb_prefetch" });
  const ui = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  await act(async () => { jest.advanceTimersByTime(1200); });
  expect(pendingJobCount(t.db)).toBe(2);
  ui.unmount();
  const again = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => { jest.advanceTimersByTime(1500); });
  expect(pendingJobCount(t.db)).toBe(2);
  expect(claimNextJob(t.db)?.kind).toBe("outbox_replay");
  expect(runSync).not.toHaveBeenCalled();
  again.unmount();
});

it("does not enqueue a stale or offline edit in an active sync", async () => {
  useSyncStore.setState({ running: true });
  globalThis.__mockNetworkConnected = false;
  const ui = renderWithDb(<SyncRetryWakeup />, t.db);
  // Allow the async network snapshot to settle before advancing the clock.
  await act(async () => {});
  await act(async () => { jest.advanceTimersByTime(31000); });
  expect(pendingJobCount(t.db)).toBe(0);
  ui.unmount();
  globalThis.__mockNetworkConnected = true;
  const online = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  t.db.run(sql`DELETE FROM outbox`);
  await act(async () => { jest.advanceTimersByTime(1300); });
  expect(pendingJobCount(t.db)).toBe(0);
  expect(runSync).not.toHaveBeenCalled();
  online.unmount();
});

it("clears the timer when the signed-in session unmounts", async () => {
  const ui = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  ui.unmount();
  await act(async () => {
    jest.advanceTimersByTime(60000);
  });
  expect(runSync).not.toHaveBeenCalled();
});
