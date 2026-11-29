import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { endpoints, ApiError } from "@librephotos/api-client";
import { useTranslation } from "react-i18next";
import { useDb, useReactiveQuery } from "@/db/provider";
import {
  photoTagSnapshot,
  pendingTagSet,
  rememberPhotoTags,
  canEditQueuedTags,
} from "@/mutations/tags";
import { sameFileScope } from "@/mutations/files";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { useOnlineStatus } from "@/hooks/use-online-status";

/** Deferred, scoped native tag state; unsent selections remain visible over reads. */
export function usePhotoTags(photoId: string | undefined, active: boolean) {
  const db = useDb(),
    { t } = useTranslation(),
    online = useOnlineStatus();
  const owner = useAuthStore((s) => s.userId),
    server = useSettingsStore((s) => s.serverUrl);
  const scope = useMemo(
    () => (owner && server ? currentFileScope() : null),
    [owner, server],
  );
  const subject = JSON.stringify([scope?.apiRoot, scope?.ownerId, photoId]);
  const cachedState = useReactiveQuery(
    (d) => ({
      subject,
      value: scope && photoId ? photoTagSnapshot(d, scope, photoId) : null,
    }),
    [subject],
    ["app_meta"],
  );
  const pendingStateForPhoto = useReactiveQuery(
    (d) => ({ photoId, value: photoId ? pendingTagSet(d, photoId) : null }),
    [photoId],
    ["outbox"],
  );
  const rawPending =
    pendingStateForPhoto.photoId === photoId
      ? pendingStateForPhoto.value
      : photoId
        ? pendingTagSet(db, photoId)
        : null;
  const cached =
    cachedState.subject === subject
      ? cachedState.value
      : scope && photoId
        ? photoTagSnapshot(db, scope, photoId)
        : null;
  const pending =
    rawPending && sameFileScope(scope, rawPending.payload.scope)
      ? rawPending
      : null;
  const pendingId = pending?.row.id,
    pendingState = pending?.row.state;
  const query = useQuery({
    queryKey: [
      "fusion-photo-tags",
      scope,
      photoId,
      pendingId,
      pendingState,
      active,
      online,
    ],
    enabled:
      !!scope && !!photoId && active && online && pendingState !== "inflight",
    queryFn: async ({ signal }) => {
      if (!scope || !photoId) throw new Error("fusion.tags.refreshRequired");
      const value = await endpoints.fetchFusionPhotoTags(
        fusionFileClient(scope),
        photoId,
        signal,
      );
      if (!signal.aborted) rememberPhotoTags(db, scope, value);
      return value;
    },
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: "always",
    placeholderData: undefined,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const source = query.data ?? cached;
  const errorKey =
    query.error instanceof ApiError
      ? (query.error.serverMessage ?? "fusion.tags.loadFailed")
      : "fusion.tags.loadFailed";
  return {
    source,
    tags: pending?.payload.request.tags ?? source?.tags ?? null,
    pending: !!pending,
    loading: query.isFetching,
    error: query.error ? t(errorKey, { defaultValue: errorKey }) : "",
    canEdit:
      !!scope &&
      !!photoId &&
      (online || !!source) &&
      (!pending || canEditQueuedTags(pending)),
    needsReview:
      pendingState === "conflict" ||
      (pendingState === "failed" && (pending?.row.attempts ?? 0) >= 8),
  };
}
