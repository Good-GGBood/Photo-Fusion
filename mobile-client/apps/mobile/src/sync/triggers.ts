/**
 * Sync triggers (doc 03 §1). Wires the orchestrator to the runtime events that
 * should kick a sync:
 *
 *   - app foreground   → ≥1 min, with one trailing pull after a suppressed wake
 *   - connectivity     → regained network (expo-network listener)
 *   - outbox write     → after a local mutation (Phase 4 calls notifyOutboxWrite)
 *
 * Pull-to-refresh (forced) is triggered directly from the timeline screen, not
 * here. All runs go through the orchestrator's single-flight mutex, so
 * overlapping triggers coalesce onto one in-flight run.
 *
 * App-only: imports react-native AppState + expo-network. The Node unit tests
 * never import this module.
 */
import { AppState, type AppStateStatus } from "react-native";
import { addNetworkStateListener } from "expo-network";
import type { AppDatabase } from "@/db/types";
import { runSync } from "./run";
import { cancelSync, waitForSyncIdle, type SyncReason } from "./orchestrator";
import { FOREGROUND_THROTTLE_MS } from "./throttle";
import { createForegroundWakeup } from "./foreground";
import { clearInteraction, noteInteraction } from "./activity";
import { wakePendingNetworkJobs } from "./jobs/queue";
import { networkRequests } from "./network-requests";

export { FOREGROUND_THROTTLE_MS };

export type TriggerDeps = {
  db: AppDatabase;
  /** Current signed-in user id (null when logged out). */
  getUserId: () => number | null;
};

function fire(deps: TriggerDeps, reason: SyncReason): void {
  void runSync(deps.db, { userId: deps.getUserId(), reason });
}

/**
 * Register the foreground + connectivity triggers. Returns an unsubscribe fn.
 * Idempotent per subscription — mount once (e.g. from the authed layout).
 */
export function registerSyncTriggers(deps: TriggerDeps): () => void {
  let active = true;
  let inForeground = AppState.currentState === "active";
  const userId = deps.getUserId();
  const foreground = createForegroundWakeup({
    isAllowed: () => active && inForeground && userId != null && deps.getUserId() === userId && !networkRequests.isOffline(),
    waitForIdle: waitForSyncIdle,
    fire: () => fire(deps, "foreground"),
  });
  const appStateSub = AppState.addEventListener(
    "change",
    (state: AppStateStatus) => {
      inForeground = state === "active";
      if (state !== "active") {
        foreground.pause();
        // Nobody is looking: drop any stale touch so the queue spends its short
        // background window working rather than waiting one out.
        clearInteraction();
        return;
      }
      // The user just came back to the app and is about to touch something. Treat
      // the transition itself as interaction so the first moments after a resume
      // belong to them, not to a scan that woke up with them.
      noteInteraction();
      foreground.request();
    },
  );

  // Some Android versions do not emit an initial offline event after a cold
  // start. The first available connection must still wake the durable queue.
  let wasConnected = false;
  let connectionEpoch = 0;
  const netSub = addNetworkStateListener(({ isConnected }) => {
    if (typeof isConnected !== "boolean") return;
    const connected = isConnected;
    if (!connected) {
      foreground.pause();
      connectionEpoch += 1;
      // First stop claiming work, then abort the actual native requests. A
      // connectivity interruption refunds the job rather than exhausting it.
      cancelSync();
    }
    networkRequests.setConnected(connected);
    if (connected && !wasConnected) {
      const epoch = ++connectionEpoch;
      void (async () => {
        // A reconnect can arrive before an aborted XHR has unwound its worker.
        // Starting then would join the cancelled run and lose this wake-up.
        await waitForSyncIdle();
        if (!active || epoch !== connectionEpoch || networkRequests.isOffline())
          return;
        wakePendingNetworkJobs(deps.db);
        fire(deps, "connectivity");
      })();
    }
    wasConnected = connected;
  });

  return () => {
    active = false;
    foreground.dispose();
    appStateSub.remove();
    netSub.remove();
    // The signed-out login form has no session listener. An old offline event
    // must not prevent it from contacting a server after the network changes.
    networkRequests.forgetConnection();
  };
}

/**
 * Trigger a sync after an outbox write (Phase 4). Replay-first ordering means
 * the orchestrator pushes the mutation before the next pull.
 */
export function notifyOutboxWrite(deps: TriggerDeps): void {
  fire(deps, "outbox");
}
