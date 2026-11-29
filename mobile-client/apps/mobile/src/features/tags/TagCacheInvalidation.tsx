import { useEffect, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { photoGridKeys, photoKeys, tagKeys } from "@librephotos/api-client";
import { useReactiveQuery } from "@/db/provider";
import { currentFileScope } from "@/lib/fusionFileClient";
import { tagSyncMarker } from "@/mutations/tags";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";

/** Complete tags even if their editor/viewer closed before the outbox drained. */
export function TagCacheInvalidation() {
  const queryClient = useQueryClient(),
    owner = useAuthStore((s) => s.userId),
    server = useSettingsStore((s) => s.serverUrl);
  const scope = useMemo(() => owner && server ? currentFileScope() : null, [owner, server]);
  const marker = useReactiveQuery(
    (d) => (scope ? tagSyncMarker(d, scope) : null),
    [scope?.apiRoot, scope?.ownerId],
    ["app_meta"],
  );
  useEffect(() => {
    if (!marker) return;
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: tagKeys.all }),
      queryClient.invalidateQueries({
        queryKey: photoGridKeys.kind("tagAlbum"),
      }),
      queryClient.invalidateQueries({ queryKey: photoKeys.all }),
    ]);
  }, [marker, queryClient]);
  return null;
}
