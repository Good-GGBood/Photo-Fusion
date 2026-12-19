/**
 * App-side wiring for the sync orchestrator. Binds the pure job handlers to the
 * real api-client source, the user's favorite_min_rating, the expo device/upload
 * seams — and mirrors queue progress into the sync UI store. This module imports
 * the app singletons (apiClient, secure-store, expo-file-system), so it is NEVER
 * imported by the Node unit tests; those drive the orchestrator core directly
 * against a fake source.
 *
 * Each seam below is one *job's worth* of work, not one pipeline stage: a scan
 * chunk, a hash batch, a single upload. The queue decides what runs next.
 */
import { endpoints } from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { serverAddress } from "@/lib/apiClient";
import { tokenStorage } from "@/lib/tokenStorage";
import i18n from "@/i18n";
import { UPLOAD_ERROR_KEYS } from "./upload/resumable";
import { useSettingsStore } from "@/stores/settings";
import { useSyncStore } from "@/stores/sync";
import { getBackupConfig } from "@/db/queries/backup";
import {
  repairSync,
  syncAll,
  resumeQueuedSync,
  syncBackupOnly,
  type SyncAllOptions,
  type SyncReason,
  type SyncResult,
} from "./orchestrator";
import { createApiSyncSource, type RemoteSyncSource } from "./remote/source";
import { replayOutbox } from "./outbox/executor";
import { prefetchNewThumbs, type ThumbCursor } from "./thumb-prefetch";
import { syncDeviceMedia } from "./device/media-sync";
import { runHashPass } from "./device/hasher";
import { createExpoMediaProvider } from "./device/expo-media-provider";
import { createExpoAssetHasher } from "./device/expo-asset-hasher";
import type {
  MediaProvider,
  AssetHasher,
  AssetMaterializer,
} from "./device/types";
import { enqueueBackups, queueSummary } from "./upload/queue";
import { runUploadItem } from "./upload/worker";
import { makeUploadGate } from "./upload/gate";
import { createExpoUploadTransport } from "./upload/expo-transport";
import { createExpoDeviceProbe } from "./upload/expo-probe";
import { jobQueueSnapshot } from "./jobs/status";
import { runtimeYield, runtimeInteractionHoldMs } from "./runtime-yield";
import type { DeviceProbe } from "./upload/gate";
import { networkRequests } from "./network-requests";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { sameFileScope } from "@/mutations/files";
import { useAuthStore } from "@/stores/auth";
import { watchAccess } from "@/db/access-events";
import {
  createUploadAccess,
  observeUploadAccess,
  UploadPausedError,
} from "./upload/access";

function getSource(): RemoteSyncSource {
  const scope = currentFileScope();
  if (!scope) throw new Error("请先连接电脑图库");
  return createApiSyncSource(fusionFileClient(scope));
}

// Lazy app singletons for the device/upload seams (each pulls an expo native
// module, so they are created on first use, never at import time).
let mediaProvider: MediaProvider | null = null;
let assetHasher: (AssetHasher & AssetMaterializer) | null = null;
let deviceProbe: DeviceProbe | null = null;
function getMediaProvider(): MediaProvider {
  return (mediaProvider ??= createExpoMediaProvider());
}
function getAssetHasher(): AssetHasher & AssetMaterializer {
  return (assetHasher ??= createExpoAssetHasher());
}
function getDeviceProbe(): DeviceProbe {
  return (deviceProbe ??= createExpoDeviceProbe());
}

/** Push the current queue snapshot to the UI store after every job settles. */
function publishQueue(db: AppDatabase): void {
  useSyncStore.getState().setQueue(jobQueueSnapshot(db));
}

/**
 * The worker's between-jobs yield. Backs the pipeline off while the user is
 * touching the app and lets it run flat out when they are not — the difference
 * between "a scan is running" and "the app is unresponsive". One instance, so
 * every run (full sync, backup-only, repair) shares the same policy.
 */

/** Build the seams shared by every app-side run. */
async function appSeams(
  db: AppDatabase,
  userId: number | null | undefined,
): Promise<SyncAllOptions> {
  const scope = currentFileScope();
  if (!scope) throw new Error("请先连接电脑图库");
  const client = fusionFileClient(scope),
    base = serverAddress();
  if (userId !== scope.ownerId)
    throw new UploadPausedError("connection_changed");
  const scopedToken = async () => {
    const before = currentFileScope();
    if (!before || !sameFileScope(scope, before))
      throw new Error("图库连接已变化");
    const token = await tokenStorage.getAccessToken();
    const after = currentFileScope();
    if (!after || !sameFileScope(scope, after))
      throw new Error("图库连接已变化");
    return token;
  };
  const accountScope = JSON.stringify([base, scope.ownerId]);
  // Reset on a new sync. A restarted run skips already cached files in SQL.
  let thumbCursor: ThumbCursor | undefined;
  let favoriteMinRating: number | null = null;
  const access = createUploadAccess({
    db,
    scope: accountScope,
    userId: scope.ownerId,
    currentScope: () =>
      useAuthStore.getState().status === "authenticated" &&
      sameFileScope(currentFileScope(), scope)
        ? JSON.stringify([serverAddress(), useAuthStore.getState().userId])
        : null,
    loadProfile: async () => {
      const user = await endpoints.fetchUserSelfDetails(client, scope.ownerId);
      favoriteMinRating = user.favorite_min_rating;
      return user;
    },
  });
  try {
    await access.refresh();
  } catch (error) {
    if (getBackupConfig(db).enabled)
      useSyncStore.getState().setGate({
        allowed: false,
        reason:
          error instanceof UploadPausedError
            ? error.reason
            : "upload_verification",
      });
  }
  const backupAllowed = () => {
    try {
      access.check();
      return true;
    } catch {
      return false;
    }
  };
  const uploadToken = async () => {
    access.check();
    const token = await scopedToken();
    access.check();
    return token;
  };
  const scopedUpload = createExpoUploadTransport({
    serverAddress: () => base,
    getAccessToken: uploadToken,
    apiClient: client,
    assertAllowed: access.check,
    errorText: (message) =>
      UPLOAD_ERROR_KEYS[message] ? i18n.t(UPLOAD_ERROR_KEYS[message]) : message,
  });
  return {
    yield: runtimeYield,
    onProgress: (p) => useSyncStore.getState().setProgress(p),
    getFavoriteMinRating:
      userId != null ? async () => favoriteMinRating : undefined,

    replayOutbox: (ctx, budget) =>
      replayOutbox(ctx.db, {
        client,
        signal: ctx.signal,
        log: ctx.log,
        maxRows: budget,
      }),

    // One chunk of the camera roll. `maxAssetsPerRun` is what makes it a chunk:
    // the scan stores an ascending per-album watermark, so a truncated pass
    // resumes exactly where it stopped on the next job instead of re-walking the
    // library from the start (which is what used to make a reload fatal).
    scanChunk: async (ctx, budget) => {
      const started = Date.now();
      const heldBefore = runtimeInteractionHoldMs();
      try {
        const result = await syncDeviceMedia(ctx.db, getMediaProvider(), {
          signal: ctx.signal,
          log: ctx.log,
          maxAssetsPerRun: budget,
          yield: runtimeYield,
          onProgress: (p) => useSyncStore.getState().setDeviceProgress(p),
        });
        const interactionWaitMs = Math.max(0, runtimeInteractionHoldMs() - heldBefore);
        return {
          complete: result.complete,
          added: result.added,
          scanned: result.scanned,
          interactionWaitMs,
          workDurationMs: Math.max(0, Date.now() - started - interactionWaitMs),
        };
      } finally {
        useSyncStore.getState().setDeviceProgress(null);
      }
    },

    // One batch of md5s over new/changed images (videos are hashed lazily at
    // upload time). Enqueuing uploads is the job handler's business, not ours.
    hashBatch: async (ctx, budget) => {
      if (userId == null) return { hashed: 0, failed: 0, more: false };
      const started = Date.now();
      const heldBefore = runtimeInteractionHoldMs();
      const result = await runHashPass(ctx.db, getAssetHasher(), {
        userId,
        signal: ctx.signal,
        log: ctx.log,
        maxAssets: budget,
        batchSize: budget,
        yield: runtimeYield,
      });
      // Materialise upload_queue rows for whatever just became hashable; the
      // handler then opens an upload window over them. iCloud-deferred assets
      // are queued too — unhashed and sorted last — because the upload path is
      // the only place allowed to fetch their bytes, and it hashes them on the
      // way out.
      if (backupAllowed()) enqueueBackups(ctx.db);
      const interactionWaitMs = Math.max(0, runtimeInteractionHoldMs() - heldBefore);
      return {
        hashed: result.hashed,
        failed: result.failed,
        deferred: result.deferred,
        more: result.more === true,
        interactionWaitMs,
        workDurationMs: Math.max(0, Date.now() - started - interactionWaitMs),
      };
    },

    uploadAsset: async (ctx, assetId) => {
      if (userId == null) return { uploaded: false, skipped: true };
      const config = getBackupConfig(ctx.db);
      if (!config.enabled)
        return {
          uploaded: false,
          skipped: false,
          failed: false,
          gated: "backup_disabled",
        };

      const lease = observeUploadAccess(
        access.check,
        (listener) => {
          const offDb = watchAccess(ctx.db, listener);
          const offAuth = useAuthStore.subscribe(listener);
          const offSettings = useSettingsStore.subscribe(listener);
          return () => {
            offDb();
            offAuth();
            offSettings();
          };
        },
        ctx.signal,
      );
      try {
        access.check();
        const gate = makeUploadGate(
          { wifiOnly: config.wifiOnly, chargingOnly: config.chargingOnly },
          getDeviceProbe(),
        );
        // Publish the gate decision so the Backup screen can name the blocker
        // ("Waiting for Wi-Fi") instead of showing a stalled queue with no reason.
        const decision = await gate.check();
        useSyncStore.getState().setGate(decision);
        if (!decision.allowed)
          return { uploaded: false, skipped: false, gated: decision.reason };

        const result = await runUploadItem(ctx.db, assetId, {
          userId,
          transport: scopedUpload,
          // The single sanctioned iCloud download. It is reached only here, i.e.
          // only with backup on and the gate satisfied, and it returns the md5 of
          // the bytes it fetched so nothing downloads twice.
          materialize: (asset) => getAssetHasher().materialize(asset),
          signal: lease.signal,
          assertAllowed: access.check,
          log: ctx.log,
          onProgress: (id, sent, total) =>
            useSyncStore.getState().setProgress({
              entity: "photo",
              current: sent,
              total: Math.max(total, 1),
              phase: "delta",
            }),
        });
        if (result.gated)
          useSyncStore
            .getState()
            .setGate({ allowed: false, reason: result.gated });
        // `failed` must survive this hop. Dropping it is how a 403 on
        // /api/upload/complete/ used to report a *done* job with applied=0 — a
        // queue that believed it had succeeded and therefore never retried.
        return {
          uploaded: result.uploaded,
          skipped: result.skipped,
          gated: result.gated,
          failed: result.failed,
          error: result.error,
        };
      } catch (error) {
        if (!(error instanceof UploadPausedError)) throw error;
        useSyncStore
          .getState()
          .setGate({ allowed: false, reason: error.reason });
        return {
          uploaded: false,
          skipped: false,
          failed: false,
          gated: error.reason,
        };
      } finally {
        lease.dispose();
      }
    },

    prefetchThumbs: async (ctx, limit) => {
      const token = await scopedToken();
      const { fetched, next } = await prefetchNewThumbs(ctx.db, {
        serverAddress: base,
        accessToken: token,
        after: thumbCursor,
        refreshAccess: async () => {
          // The scoped client refreshes the same session on expiration.
          await endpoints.fetchUserSelfDetails(client, scope.ownerId);
          return scopedToken();
        },
        capBytes: useSettingsStore.getState().thumbCapBytes,
        limit,
        signal: ctx.signal,
      });
      thumbCursor = next;
      return { fetched, more: next != null };
    },

    backupEnabled: () => backupAllowed(),
  };
}

/** Live upload-queue summary for the Backup screen header. */
export function backupQueueSummary(db: AppDatabase) {
  return queueSummary(db);
}

/**
 * Subscribe to camera-roll changes; a change nudges a foreground sync while the
 * app is open (doc 03 §4). Returns an unsubscribe handle. App-only.
 */
export function registerDeviceMediaListener(
  db: AppDatabase,
  getUserId: () => number | null,
): () => void {
  const sub = getMediaProvider().addChangeListener(() => {
    void runSync(db, { userId: getUserId(), reason: "foreground" });
  });
  return () => sub.remove();
}

export type RunSyncOptions = {
  userId?: number | null;
  reason: SyncReason;
  signal?: AbortSignal;
  /**
   * Cap on jobs processed in this drain. The OS background window is short and
   * unpredictable, so the background task passes one: whatever prefix completes
   * is durable, and the rest stays queued for the next window.
   */
  maxJobs?: number;
  resumePending?: boolean;
};

/** Run a full sync (single-flight in the orchestrator), updating the UI store. */
export async function runSync(
  db: AppDatabase,
  opts: RunSyncOptions,
): Promise<SyncResult | null> {
  if (networkRequests.isOffline()) return null;
  useSyncStore.getState().setRunning(true, opts.reason);
  try {
    const result = await (opts.resumePending ? resumeQueuedSync : syncAll)(
      db,
      getSource(),
      {
        ...(await appSeams(db, opts.userId)),
        reason: opts.reason,
        signal: opts.signal,
        maxJobs: opts.maxJobs,
        onWorkerProgress: () => publishQueue(db),
      },
    );
    useSyncStore.getState().setResult(result);
    return result;
  } catch (err) {
    useSyncStore
      .getState()
      .setError(err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    publishQueue(db);
    useSyncStore.getState().setRunning(false);
  }
}

/**
 * Backup-only run for the Backup tab: device scan → hash → upload, skipping the
 * heavy remote delta pull (that's what "Sync now" is for). Uploads that land
 * chain a photos delta so the merged-timeline badge flips. Returns the resulting
 * queue summary.
 */
export async function runBackupNow(
  db: AppDatabase,
  userId?: number | null,
  opts: { maxJobs?: number } = {},
) {
  useSyncStore.getState().setRunning(true, "manual");
  try {
    await syncBackupOnly(db, getSource(), {
      ...(await appSeams(db, userId)),
      reason: "manual",
      maxJobs: opts.maxJobs,
      onWorkerProgress: () => publishQueue(db),
    });
  } catch (err) {
    useSyncStore
      .getState()
      .setError(err instanceof Error ? err.message : String(err));
  } finally {
    publishQueue(db);
    useSyncStore.getState().setRunning(false);
  }
  return queueSummary(db);
}

/** Manual "Repair sync": wipe the mirror and reseed. */
export async function repair(
  db: AppDatabase,
  userId?: number | null,
): Promise<SyncResult | null> {
  useSyncStore.getState().setRunning(true, "manual");
  try {
    const result = await repairSync(db, getSource(), {
      ...(await appSeams(db, userId)),
      onWorkerProgress: () => publishQueue(db),
    });
    useSyncStore.getState().setResult(result);
    return result;
  } catch (err) {
    useSyncStore
      .getState()
      .setError(err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    publishQueue(db);
    useSyncStore.getState().setRunning(false);
  }
}
