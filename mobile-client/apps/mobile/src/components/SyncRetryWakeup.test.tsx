import { act } from "@testing-library/react-native";
import { AppState } from "react-native";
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
it("clears the timer when the signed-in session unmounts", async () => {
  const ui = renderWithDb(<SyncRetryWakeup />, t.db);
  await act(async () => {});
  ui.unmount();
  await act(async () => {
    jest.advanceTimersByTime(60000);
  });
  expect(runSync).not.toHaveBeenCalled();
});
