/** @jest-environment node */
import { sql } from "drizzle-orm";
import { AppState } from "react-native";
import { addNetworkStateListener, NetworkStateType } from "expo-network";
import { createTestDb, type TestDb } from "@/db/test-db";
import { registerSyncTriggers } from "../triggers";
import { runSync } from "../run";
import { enqueueJob, claimNextJob, getJob } from "../jobs/queue";
import { cancelSync, waitForSyncIdle } from "../orchestrator";
import { networkRequests } from "../network-requests";

jest.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));
jest.mock("expo-network", () => ({
  addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })),
  NetworkStateType: { WIFI: "WIFI", NONE: "NONE" },
}));
jest.mock("../run", () => ({ runSync: jest.fn(async () => null) }));
jest.mock("../orchestrator", () => ({
  cancelSync: jest.fn(),
  waitForSyncIdle: jest.fn(async () => {}),
}));

let t: TestDb;
beforeEach(() => {
  jest.clearAllMocks();
  t = createTestDb();
});
afterEach(() => t.close());

it("a second foreground within the minute schedules a real trailing trigger", async () => {
  jest.useFakeTimers();
  const unregister = registerSyncTriggers({ db: t.db, getUserId: () => 7 });
  try {
    const listener = jest.mocked(AppState.addEventListener).mock.calls[0][1];
    listener("active"); await Promise.resolve(); expect(runSync).toHaveBeenCalledTimes(1);
    listener("background"); listener("active"); await Promise.resolve(); expect(runSync).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60_000); await Promise.resolve(); expect(runSync).toHaveBeenCalledTimes(2);
    expect(runSync).toHaveBeenLastCalledWith(t.db, { userId: 7, reason: "foreground" });
  } finally { unregister(); jest.useRealTimers(); }
});

it("wakes a persisted gated upload on first available connection after an offline cold start", async () => {
  const now = Date.now();
  const id = enqueueJob(
    t.db,
    {
      kind: "upload_asset",
      payload: { assetId: "phone-1" },
      notBefore: now + 60000,
    },
    now,
  );
  if (id === null) throw new Error("Expected a new upload job");
  t.db.run(sql`UPDATE job_queue SET attempts=2 WHERE id=${id}`);
  expect(claimNextJob(t.db, now)).toBeNull();
  const unregister = registerSyncTriggers({ db: t.db, getUserId: () => 7 });
  const listener = jest.mocked(addNetworkStateListener).mock.calls[0][0];
  // No initial offline event: this was the real Android cold-start failure.
  listener({
    type: NetworkStateType.WIFI,
    isConnected: true,
    isInternetReachable: true,
  });
  await Promise.resolve();
  expect(runSync).toHaveBeenCalledTimes(1);
  const ready = claimNextJob(t.db, Date.now());
  expect(ready?.id).toBe(id);
  expect(ready?.attempts).toBe(3);
  listener({
    type: NetworkStateType.WIFI,
    isConnected: true,
    isInternetReachable: true,
  });
  expect(runSync).toHaveBeenCalledTimes(1);
  unregister();
});

it("does not revive terminal failures or discard their retry history on reconnection", async () => {
  const now = Date.now();
  const id = enqueueJob(
    t.db,
    { kind: "upload_asset", payload: { assetId: "bad-file" } },
    now,
  );
  if (id === null) throw new Error("Expected a new upload job");
  t.db.run(
    sql`UPDATE job_queue SET state='failed',attempts=5,last_error='checksum' WHERE id=${id}`,
  );
  const unregister = registerSyncTriggers({ db: t.db, getUserId: () => 7 });
  const listener = jest.mocked(addNetworkStateListener).mock.calls[0][0];
  listener({
    type: NetworkStateType.NONE,
    isConnected: false,
    isInternetReachable: false,
  });
  listener({
    type: NetworkStateType.WIFI,
    isConnected: true,
    isInternetReachable: true,
  });
  await Promise.resolve();
  expect(getJob(t.db, id)).toMatchObject({
    state: "failed",
    attempts: 5,
    last_error: "checksum",
  });
  unregister();
});

it("waits for a disconnected worker to release its job before starting a LAN-only reconnect", async () => {
  let release = () => {};
  jest.mocked(waitForSyncIdle).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const unregister = registerSyncTriggers({ db: t.db, getUserId: () => 7 });
  const listener = jest.mocked(addNetworkStateListener).mock.calls[0][0];
  listener({ type: NetworkStateType.NONE, isConnected: false });
  expect(cancelSync).toHaveBeenCalledTimes(1);
  expect(networkRequests.isOffline()).toBe(true);
  listener({
    type: NetworkStateType.WIFI,
    isConnected: true,
    isInternetReachable: false,
  });
  expect(runSync).not.toHaveBeenCalled();
  release();
  await Promise.resolve();
  expect(runSync).toHaveBeenCalledTimes(1);
  expect(networkRequests.isOffline()).toBe(false);
  unregister();
});

it("does not run a stale reconnection after another disconnect or session unsubscribe", async () => {
  let release = () => {};
  jest.mocked(waitForSyncIdle).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const unregister = registerSyncTriggers({ db: t.db, getUserId: () => 7 });
  const listener = jest.mocked(addNetworkStateListener).mock.calls[0][0];
  listener({ type: NetworkStateType.WIFI, isConnected: true });
  listener({ type: NetworkStateType.NONE, isConnected: false });
  release();
  await Promise.resolve();
  expect(runSync).not.toHaveBeenCalled();
  listener({ type: NetworkStateType.WIFI, isConnected: true });
  unregister();
  await Promise.resolve();
  expect(runSync).not.toHaveBeenCalled();
  expect(networkRequests.isOffline()).toBe(false);
});
