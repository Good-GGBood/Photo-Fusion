import { useCallback, useMemo } from "react";
import { endpoints, FusionSmartAlbumsPage, FusionSmartPhotosPage, type FusionSmartAlbumSummary, type PigPhoto } from "@librephotos/api-client";
import { useDb } from "@/db/provider";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { smartCacheKey, readSmartCache, writeSmartCache, forgetSmartCache } from "./cache";
import { useSmartFeed } from "./useSmartFeed";

function useConnection(albumId?: number) {
  const db = useDb(), owner = useAuthStore(state => state.userId), server = useSettingsStore(state => state.serverUrl);
  const scope = useMemo(() => owner && server ? currentFileScope() : null, [owner, server]);
  const client = useMemo(() => scope ? fusionFileClient(scope) : null, [scope]);
  return { db, client, key: smartCacheKey(scope, albumId) };
}
const listCount = (page: FusionSmartAlbumsPage) => page.count;
const photoCount = (page: FusionSmartPhotosPage) => page.photo_count;
export function useSmartAlbums() {
  const { db, client, key } = useConnection();
  const read = useCallback(() => readSmartCache(db, key, FusionSmartAlbumsPage, 100), [db, key]);
  const write = useCallback((pages: FusionSmartAlbumsPage[]) => writeSmartCache(db, key, pages, 100), [db, key]);
  const forget = useCallback(() => forgetSmartCache(db, key), [db, key]);
  const load = useCallback((cursor: string | null, signal: AbortSignal) => {
    if (!client) return Promise.reject(new Error("fusion.smart.connection"));
    return endpoints.fetchFusionSmartAlbums(client, cursor, 10, signal);
  }, [client]);
  return useSmartFeed<FusionSmartAlbumSummary, FusionSmartAlbumsPage>(key, load, read, write, forget, listCount);
}
export function useSmartPhotos(id: number) {
  const { db, client, key } = useConnection(id);
  const read = useCallback(() => readSmartCache(db, key, FusionSmartPhotosPage, 10), [db, key]);
  const write = useCallback((pages: FusionSmartPhotosPage[]) => writeSmartCache(db, key, pages, 10), [db, key]);
  const forget = useCallback(() => forgetSmartCache(db, key), [db, key]);
  const load = useCallback((cursor: string | null, signal: AbortSignal) => {
    if (!client) return Promise.reject(new Error("fusion.smart.connection"));
    return endpoints.fetchFusionSmartPhotos(client, id, cursor, 100, signal);
  }, [client, id]);
  return useSmartFeed<PigPhoto, FusionSmartPhotosPage>(key, load, read, write, forget, photoCount);
}
