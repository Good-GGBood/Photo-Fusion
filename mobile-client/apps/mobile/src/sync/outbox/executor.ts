/**
 * App wiring for outbox replay: builds a real {@link OutboxExecutor} over the
 * api-client mutation endpoints and exposes `replayOutbox` for the
 * `outbox_replay` job seam. Imports the app api-client singleton, so this module
 * is never pulled into the Node test project — the pure `drainOutbox` core in
 * ./replay is what the unit tests exercise.
 */
import { endpoints, type ApiClient } from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { apiClient } from "@/lib/apiClient";
import { useToastStore } from "@/stores/toasts";
import {
  drainOutbox,
  type DrainOptions,
  type OutboxExecutor,
  type OutboxReplayResult,
} from "./replay";

export function createApiOutboxExecutor(client = apiClient): OutboxExecutor {
  return {
    setCaptureTime: async (p, signal) => {
      const { fusionFileClient } = await import("@/lib/fusionFileClient");
      return endpoints.setFusionCaptureTime(fusionFileClient(p.scope), p.photoId, p.request, signal);
    },
    setPhotoTags: async (p, signal) => {
      const { fusionFileClient } = await import("@/lib/fusionFileClient");
      return endpoints.setFusionPhotoTags(
        fusionFileClient(p.scope),
        p.request,
        signal,
      );
    },
    fileScope: async () =>
      (await import("@/lib/fusionFileClient")).currentFileScope(),
    fileOperation: async (p, signal) => {
      const { fusionFileClient } = await import("@/lib/fusionFileClient");
      return p.serverJobId === undefined
        ? endpoints.submitFusionFile(
            fusionFileClient(p.scope),
            p.request,
            signal,
          )
        : endpoints.fetchFusionFileJob(
            fusionFileClient(p.scope),
            p.serverJobId,
            signal,
          );
    },
    favorite: async (p) => {
      await endpoints.setPhotosFavorite(
        client,
        p.imageHashes,
        p.favorite,
        undefined,
        p.base ?? null,
      );
    },
    hide: async (p) => {
      await endpoints.setPhotosHidden(
        client,
        p.imageHashes,
        p.hidden,
        undefined,
        p.base ?? null,
      );
    },
    trash: async (p) => {
      await endpoints.setPhotosDeleted(
        client,
        p.imageHashes,
        p.deleted,
        undefined,
        p.base ?? null,
      );
    },
    rating: async (p) => {
      await endpoints.setPhotoRating(client, p.imageHash, p.rating);
    },
    caption: async (p) => {
      await endpoints.savePhotoCaption(
        client,
        p.imageHash,
        p.caption,
        p.base ?? null,
      );
    },
    albumAdd: async (p) => {
      await endpoints.addPhotosToUserAlbumById(client, p.albumId, p.photoIds);
    },
    albumRemove: async (p) => {
      await endpoints.removePhotosFromUserAlbum(
        client,
        p.albumId,
        p.imageHashes,
      );
    },
    albumCreate: async (p) => {
      const res = await endpoints.createUserAlbum(
        client,
        p.title,
        p.photoIds,
        undefined,
        p.operationId,
      );
      return { id: res.id };
    },
    albumRename: async (p) => {
      await endpoints.renameUserAlbum(
        client,
        p.albumId,
        p.title,
        typeof p.base === "string" ? { title: p.base } : null,
      );
    },
    personRename: async (p) => {
      await endpoints.renamePerson(client, p.personId, p.name, { baseName: p.base ?? null });
    },
  };
}

/**
 * The `outbox_replay` job's body — drain a bounded slice of the outbox through
 * the real endpoints. Bounded because the job contract is "finish well under a
 * second"; the handler re-enqueues while rows remain.
 */
export async function replayOutbox(
  db: AppDatabase,
  opts: Pick<DrainOptions, "signal" | "log" | "maxRows"> & { client?: ApiClient } = {},
): Promise<OutboxReplayResult> {
  const { client = apiClient, ...options } = opts;
  return drainOutbox(db, createApiOutboxExecutor(client), {
    ...options,
    onToast: (t) =>
      useToastStore.getState().push({ level: t.level, message: t.message }),
  });
}
