import { useCallback, useEffect, useRef, useState } from "react";
import { initialBrowse, type Browse } from "@/features/layout/browse";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import type { GridItem } from "@/components/PhotoTile";
import { createExpoMediaProvider } from "@/sync/device/expo-media-provider";
import type { MediaAlbum, MediaPermission, MediaAsset, MediaProvider } from "@/sync/device/types";

export type DeviceItem = GridItem & { localUri: string; day: string; fileName: string; revision?: string };
export function toItem(asset: MediaAsset, added = false): DeviceItem | null {
  // Only handles returned by the OS library. Never treat a server path as local media.
  if (!/^(?:file|content|ph|assets-library):\/\//i.test(asset.uri)) return null;
  const taken = asset.creationTime || asset.modificationTime;
  const date = new Date((added && asset.addedTime) || taken);
  const pad = (n: number) => String(n).padStart(2, "0");
  const valid = Number.isFinite(date.getTime()) && date.getTime() > 0;
  return {
    key: "device-" + asset.id,
    revision: [asset.creationTime, asset.modificationTime, asset.width, asset.height].join("-"),
    photoId: null,
    imageHash: null,
    dominantColor: null,
    localUri: asset.uri,
    type: asset.type,
    durationMs: asset.type === "video" ? Math.round(asset.duration * 1000) : undefined,
    live: asset.live,
    deviceId: asset.id,
    fileName: asset.filename ?? "",
    aspectRatio: asset.height > 0 ? asset.width / asset.height : null,
    day: valid ? [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-") : "",
    sortTime: valid ? date.getTime() : null,
    timestamp: Number.isFinite(taken) && taken > 0 ? taken : null,
  };
}

export function matchLocal(items: DeviceItem[], query: string) {
  const needle = query.trim().toLowerCase();
  return needle
    ? items.filter(
        (item) =>
          item.fileName.toLowerCase().includes(needle) ||
          item.day.includes(needle.replace(/[./]/g, "-")),
      )
    : items;
}

const device = createExpoMediaProvider();
type Snapshot = {
  items: DeviceItem[];
  albums: MediaAlbum[];
  access: MediaPermission | null;
  total: number;
  more: boolean;
  busy: boolean;
  failed: boolean;
};
const empty: Snapshot = {
  items: [],
  albums: [],
  access: null,
  total: 0,
  more: false,
  busy: true,
  failed: false,
};
export const readable = (p: MediaPermission | null) =>
  !!p && (p.accessPrivileges === "limited" || (p.granted && p.accessPrivileges === "all"));

// A cursor belongs to one permission scope and one album. No SQLite mirror,
// account tokens, outbox, media hashes or background jobs are used here.
export function reader(
  provider: MediaProvider,
  albumId: string | undefined,
  folders: boolean,
  publish: (state: Snapshot) => void,
  browse: Browse = initialBrowse,
) {
  let current = empty;
  let stopped = false;
  let cursor: string | undefined;
  const seen = new Set<string>();
  const cursors = new Set<string>();
  function update(patch: Partial<Snapshot>) {
    if (stopped) return;
    current = { ...current, ...patch };
    publish(current);
  }
  async function page() {
    if (stopped || !readable(current.access)) return;
    update({ busy: true });
    try {
      const next = await provider.getAssets({
        albumId, first: 120, after: cursor,
        ...(browse.ascending ? { ascending: true } : {}),
        ...(browse.field === "added" ? { byAddedTime: true } : {}),
        ...(browse.filter === "image" || browse.filter === "video" ? { mediaType: browse.filter } : {}),
      });
      if (stopped) return;
      const fresh: DeviceItem[] = [];
      for (const asset of next.assets) {
        const item = toItem(asset, browse.field === "added");
        if (item && !seen.has(item.key)) {
          seen.add(item.key);
          fresh.push(item);
        }
      }
      const stalled = next.hasNextPage && (!next.endCursor || cursors.has(next.endCursor));
      cursor = next.endCursor;
      cursors.add(cursor);
      update({
        items: current.items.concat(fresh),
        more: next.hasNextPage && !stalled,
        total: next.totalCount,
        busy: false,
        failed: stalled,
      });
    } catch {
      update({ failed: true, busy: false, more: false });
    }
  }
  return {
    async start() {
      update(empty);
      try {
        const access = await provider.getPermissions();
        if (stopped) return;
        if (!readable(access)) {
          update({ access, busy: false });
          return;
        }
        update({ access });
        if (folders) {
          const albums = await provider.getAlbums();
          update({ albums: albums.filter((a) => !a.isSmart && a.assetCount > 0), busy: false });
        } else await page();
      } catch {
        update({ failed: true, busy: false });
      }
    },
    next() {
      if (!current.busy && current.more) void page();
    },
    stop() {
      stopped = true;
    },
  };
}

export function useDeviceGallery(
  albumId: string | undefined,
  folders: boolean,
  searching: boolean,
  onReset: () => void,
  browse = initialBrowse,
  enabled = true,
) {
  const [snapshot, setSnapshot] = useState(empty);
  const restart = useRef<(() => void) | null>(null);
  const active = useRef<ReturnType<typeof reader> | null>(null);
  const refresh = useCallback(() => restart.current?.(), []);
  const next = useCallback(() => active.current?.next(), []);
  useFocusEffect(
    useCallback(() => {
      if (!enabled) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let changes: { remove(): void } | undefined;
      const clear = () => {
        active.current?.stop();
        active.current = null;
        changes?.remove();
        changes = undefined;
        clearTimeout(timer);
        setSnapshot(empty);
        onReset();
      };
      const start = () => {
        clear();
        const session = reader(device, albumId, folders, (value) => {
          setSnapshot(value);
          if (!changes && readable(value.access)) {
            try {
              changes = device.addChangeListener(() => {
                clearTimeout(timer);
                timer = setTimeout(refresh, 500);
              });
            } catch {
              // Manual refresh and foreground permission checks still work without a change feed.
              changes = { remove() {} };
            }
          }
        }, browse);
        active.current = session;
        void session.start();
      };
      restart.current = start;
      start();
      const app = AppState.addEventListener("change", (state) => {
        if (state === "active") start();
        else clear();
      });
      return () => {
        restart.current = null;
        app.remove();
        clear();
      };
    }, [albumId, folders, onReset, refresh, browse, enabled]),
  );

  // Search past the visible page without starting a whole-library scan on launch.
  useEffect(() => {
    if (!searching || snapshot.busy || !snapshot.more) return;
    const timer = setTimeout(next, 60);
    return () => clearTimeout(timer);
  }, [searching, snapshot, next]);
  return { ...snapshot, refresh, next };
}
export const requestAccess = () => device.requestPermissions();
export async function albumCover(albumId: string) {
  const [asset] = (await device.getAssets({ albumId, first: 1 })).assets;
  return asset ? toItem(asset)?.localUri : null;
}
