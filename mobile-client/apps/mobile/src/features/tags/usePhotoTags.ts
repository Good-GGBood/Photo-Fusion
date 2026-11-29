import { useEffect, useMemo, useState } from "react";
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
  const scope = useMemo(() => owner && server ? currentFileScope() : null, [owner, server]);
  const source = useReactiveQuery(
    (d) => (scope && photoId ? photoTagSnapshot(d, scope, photoId) : null),
    [scope?.apiRoot, scope?.ownerId, photoId],
    ["app_meta"],
  );
  const rawPending = useReactiveQuery(
    (d) => (photoId ? pendingTagSet(d, photoId) : null),
    [photoId],
    ["outbox"],
  );
  const pending =
    rawPending && sameFileScope(scope, rawPending.payload.scope)
      ? rawPending
      : null;
  const pendingId = pending?.row.id,
    pendingState = pending?.row.state;
  const [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (
      !scope ||
      !photoId ||
      !active ||
      !online ||
      pendingState === "inflight"
    ) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void endpoints
      .fetchFusionPhotoTags(fusionFileClient(scope), photoId, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          rememberPhotoTags(db, scope, value);
          setError("");
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          const message =
            err instanceof ApiError
              ? (err.serverMessage ?? "fusion.tags.loadFailed")
              : "fusion.tags.loadFailed";
          setError(t(message, { defaultValue: message }));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [db, scope, photoId, active, online, pendingId, pendingState, t]);
  return {
    source,
    tags: pending?.payload.request.tags ?? source?.tags ?? null,
    pending: !!pending,
    loading,
    error,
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
