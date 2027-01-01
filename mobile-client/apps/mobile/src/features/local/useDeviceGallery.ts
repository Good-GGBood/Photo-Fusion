import { useCallback, useEffect, useMemo, useState } from "react";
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
  let generation = 0;
  let firstPage: Snapshot | undefined;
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
    const request = generation;
    update({ busy: true });
    try {
      const next = await provider.getAssets({
        albumId, first: 120, after: cursor,
        ...(browse.ascending ? { ascending: true } : {}),
        ...(browse.field === "added" ? { byAddedTime: true } : {}),
        ...(browse.filter === "image" || browse.filter === "video" ? { mediaType: browse.filter } : {}),
      });
      if (stopped || generation !== request) return;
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
      firstPage ??= current;
    } catch {
      if (generation !== request) return;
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
    snapshot: () => current,
    first: () => firstPage,
    next() {
      if (!current.busy && current.more) return page();
    },
    interrupt() {
      // Invalidate a pending append without consuming its cursor.
      generation++;
      if (current.busy) current = { ...current, busy: false };
    },
    stop() {
      stopped = true;
    },
  };
}

const resumeWindow = 30 * 60_000;

function sameItems(a: DeviceItem[], b: DeviceItem[]) {
  return a.length === b.length && a.every((item, i) => {
    const other = b[i];
    return item.key === other.key && item.revision === other.revision &&
      item.localUri === other.localUri && item.sortTime === other.sortTime &&
      item.fileName === other.fileName && item.type === other.type &&
      item.live === other.live && item.durationMs === other.durationMs;
  });
}

// Owned by a single mounted gallery and sort/filter scope. Nothing is saved
// to disk or carried into another account. Keep the list and pager mounted
// while a separate reader validates the grant and the loaded range.
function gallerySession(
  albumId: string | undefined, folders: boolean, browse: Browse,
  publish: (value: Snapshot) => void, suspend: (value: boolean) => void, reset: () => void,
) {
  type Reader = ReturnType<typeof reader>;
  let active: Reader | undefined;
  let checking: Reader | undefined;
  let away: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changes: { remove(): void } | undefined;
  let dirty = false;
  let holding = false;
  let deferred = false;
  let append = false;
  let focused = false;

  function next() {
    if (!focused || away != null) return;
    if (checking) append = true;
    else void active?.next();
  }

  function changed() {
    dirty = true;
    clearTimeout(timer);
    if (focused && away == null) timer = setTimeout(() => void check(), 500);
  }

  async function check(restart = false) {
    if (!focused || away != null) return;
    clearTimeout(timer);
    checking?.stop();
    if (active?.snapshot().busy) append = true;
    active?.interrupt();
    if (restart) {
      changes?.remove();
      changes = undefined;
      active?.stop();
      active = undefined;
      reset();
      publish(empty);
      append = false;
    }
    const old = active?.snapshot();
    const previous = active?.first();
    const probe = reader(device, albumId, folders, value => {
      if (active === probe) publish(value);
      if (!changes && readable(value.access)) {
        try {
          changes = device.addChangeListener(changed);
        } catch {
          // Foreground and manual checks also work without a change feed.
          changes = { remove() {} };
        }
      }
    }, browse);
    checking = probe;
    const verifyRange = dirty;
    dirty = false;
    await probe.start();
    if (checking !== probe) return;
    let result = probe.snapshot();
    const accessible = readable(result.access) && !result.failed;
    const full = accessible && old?.access?.accessPrivileges === "all" &&
      result.access?.accessPrivileges === "all";
    // An unchanged first page and no OS event let us keep even a deep
    // pagination cursor. Limited grants can change membership silently.
    let reuse = full && !verifyRange && !old?.failed && !!previous &&
      previous.total === result.total && previous.more === result.more &&
      sameItems(previous.items, result.items);
    deferred = false;
    if (!reuse && old && accessible && !folders && readable(old.access) &&
        old.access?.accessPrivileges === result.access?.accessPrivileges) {
      // Fetch enough to include the old tail even if a camera burst was
      // inserted at the front. Never publish an intermediate, shorter list.
      const target = old.items.length ? old.items.length + Math.max(0, result.total - old.total) : 0;
      while (result.more && result.items.length < target) {
        await probe.next();
        if (checking !== probe) return;
        result = probe.snapshot();
      }
      if (!result.failed && !old.failed) {
        const unchanged = sameItems(old.items, result.items);
        reuse = unchanged && old.total === result.total && old.more === result.more;
        if (!unchanged && holding) {
          const keys = new Set(result.items.map(item => item.key));
          if (full && old.items.every(item => keys.has(item.key))) {
            // Do not move a pager or selection under the user's finger.
            deferred = reuse = true;
          } else reset();
        }
      }
    }
    if (reuse && old) {
      probe.stop();
      publish(old);
    } else {
      if (old && (!accessible || result.failed ||
          old.access?.accessPrivileges !== result.access?.accessPrivileges)) reset();
      active?.stop();
      active = probe;
      publish(result);
      if (!readable(result.access)) {
        changes?.remove();
        changes = undefined;
      }
    }
    checking = undefined;
    suspend(false);
    if (append) {
      append = false;
      next();
    }
  }

  function pause() {
    away ??= Date.now();
    clearTimeout(timer);
    if (checking || deferred) dirty = true;
    checking?.stop();
    checking = undefined;
    if (active?.snapshot().busy) append = true;
    active?.interrupt();
    suspend(true);
  }

  return {
    next,
    refresh: () => { void check(true); },
    hold(value: boolean) {
      holding = value;
      if (!value && deferred) {
        dirty = true;
        void check();
      }
    },
    focus() {
      focused = true;
      const resume = () => {
        const elapsed = away == null ? 0 : Date.now() - away;
        away = undefined;
        void check(!active || elapsed < 0 || elapsed >= resumeWindow);
      };
      const app = AppState.addEventListener("change", state => {
        if (state !== "active") pause();
        else if (away != null) resume();
      });
      if (AppState.currentState === "background" || AppState.currentState === "inactive") pause();
      else resume();
      return () => {
        focused = false;
        app.remove();
        pause();
        changes?.remove();
        changes = undefined;
      };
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
  holding = false,
) {
  const [snapshot, setSnapshot] = useState(empty);
  const [suspended, setSuspended] = useState(false);
  const session = useMemo(() => gallerySession(albumId, folders, browse, setSnapshot, setSuspended, onReset),
    [albumId, folders, browse, onReset]);
  useEffect(() => session.hold(holding), [holding, session]);
  useFocusEffect(useCallback(() => enabled ? session.focus() : undefined, [enabled, session]));

  // Search past the visible page without starting a whole-library scan on launch.
  useEffect(() => {
    if (!enabled || suspended || !searching || snapshot.busy || !snapshot.more) return;
    const timer = setTimeout(session.next, 60);
    return () => clearTimeout(timer);
  }, [enabled, suspended, searching, snapshot, session]);
  return { ...snapshot, suspended, refresh: session.refresh, next: session.next };
}
export const requestAccess = () => device.requestPermissions();
export async function albumCover(albumId: string) {
  const [asset] = (await device.getAssets({ albumId, first: 1 })).assets;
  return asset ? toItem(asset)?.localUri : null;
}
