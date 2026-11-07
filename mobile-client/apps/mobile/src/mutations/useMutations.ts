/**
 * App-facing offline-mutation actions. Each callback runs the pure optimistic
 * write (./actions) against the shared mirror DB — live queries re-fire on
 * commit so the UI updates instantly — then calls `notifyOutboxWrite()` so the
 * orchestrator replays the row (before the next delta pull) as soon as there's
 * connectivity. Screens/components call these; the pure functions stay
 * Node-tested and free of any expo/network import.
 */
import { useMemo } from "react";
import { useDb } from "@/db/provider";
import { useAuthStore } from "@/stores/auth";
import { notifyOutboxWrite } from "@/sync/triggers";
import type { AppDatabase } from "@/db/types";
import * as actions from "./actions";
import { cachedAccountPermissions } from "@/features/albums/accountPermissions";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toasts";
import i18n from "@/i18n";

export function useMutations() {
  const db = useDb();
  return useMemo(() => bindMutations(db), [db]);
}

/** Testable binder: wraps each action with the outbox-write trigger. */
export function bindMutations(
  db: AppDatabase,
  notify: (db: AppDatabase) => void = defaultNotify,
) {
  const apply = <T>(
    permission: "edit" | "delete",
    action: () => T,
  ): T | null => {
    const auth = useAuthStore.getState();
    const scope = JSON.stringify([
      useSettingsStore.getState().serverUrl,
      auth.userId,
    ]);
    if (
      auth.status !== "authenticated" ||
      !cachedAccountPermissions(db, scope)[permission]
    ) {
      useToastStore.getState().push({
        level: "error",
        message: i18n.t("fusion.operationNotAllowed"),
      });
      return null;
    }
    const result = action();
    notify(db);
    return result;
  };
  return {
    favorite: (imageHashes: string[], favorite: boolean) =>
      apply("edit", () =>
        actions.favoritePhotos(db, { imageHashes, favorite }),
      ),
    hide: (imageHashes: string[], hidden: boolean) =>
      apply("edit", () => actions.hidePhotos(db, { imageHashes, hidden })),
    trash: (imageHashes: string[], deleted: boolean) =>
      apply("delete", () => actions.trashPhotos(db, { imageHashes, deleted })),
    rate: (imageHash: string, rating: number) =>
      apply("edit", () => actions.ratePhoto(db, { imageHash, rating })),
    caption: (imageHash: string, caption: string) =>
      apply("edit", () => actions.captionPhoto(db, { imageHash, caption })),
    addToAlbum: (
      albumId: number,
      title: string,
      photoIds: string[],
      imageHashes: string[],
    ) =>
      apply("edit", () =>
        actions.addPhotosToAlbum(db, { albumId, title, photoIds, imageHashes }),
      ),
    removeFromAlbum: (
      albumId: number,
      title: string,
      photoIds: string[],
      imageHashes: string[],
    ) =>
      apply("edit", () =>
        actions.removePhotosFromAlbum(db, {
          albumId,
          title,
          photoIds,
          imageHashes,
        }),
      ),
    createAlbum: (title: string, photoIds: string[]) =>
      apply("edit", () =>
        actions.createAlbum(db, {
          title,
          photoIds,
          ownerId: useAuthStore.getState().userId,
        }),
      ),
    renameAlbum: (albumId: number, title: string) =>
      apply("edit", () => actions.renameAlbum(db, { albumId, title })),
    renamePerson: (personId: number, name: string) =>
      apply("edit", () => actions.renamePerson(db, { personId, name })),
  };
}

export type MutationActions = ReturnType<typeof bindMutations>;

function defaultNotify(db: AppDatabase): void {
  notifyOutboxWrite({ db, getUserId: () => useAuthStore.getState().userId });
}
