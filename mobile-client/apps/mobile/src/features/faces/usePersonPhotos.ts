import { useCallback, useMemo } from "react";
import { endpoints, FusionPersonPhotosPage, type PigPhoto } from "@librephotos/api-client";
import { useDb } from "@/db/provider";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { readSmartCache, writeSmartCache, forgetSmartCache } from "@/features/smart/cache";
import { useSmartFeed } from "@/features/smart/useSmartFeed";

const count = (page: FusionPersonPhotosPage) => page.photo_count;
export function usePersonPhotos(id: number) {
  const db = useDb(), owner = useAuthStore(state => state.userId), server = useSettingsStore(state => state.serverUrl);
  const scope = useMemo(() => owner && server ? currentFileScope() : null, [owner, server]);
  const client = useMemo(() => scope ? fusionFileClient(scope) : null, [scope]);
  const key = `fusion_person:${JSON.stringify([scope?.apiRoot ?? null, scope?.ownerId ?? null, id])}`;
  const read = useCallback(() => readSmartCache(db, key, FusionPersonPhotosPage, 10), [db, key]);
  const write = useCallback((pages: FusionPersonPhotosPage[]) => writeSmartCache(db, key, pages, 10), [db, key]);
  const forget = useCallback(() => forgetSmartCache(db, key), [db, key]);
  const load = useCallback((cursor: string | null, signal: AbortSignal) => {
    if (!client) return Promise.reject(new Error("fusion.smart.connection"));
    return endpoints.fetchFusionPersonPhotos(client, id, cursor, signal);
  }, [client, id]);
  return { ...useSmartFeed<PigPhoto, FusionPersonPhotosPage>(key, load, read, write, forget, count), client };
}
