import type { ViewerSlide } from "@/db/queries/detail";
import type { TimelineCursor } from "@/db/queries/timeline";
import { browseKey, type Browse } from "@/features/layout/browse";
import type { ViewerSeedSource } from "./route";

// Only an opaque token travels through navigation. Clear snapshots together on
// account changes, including the short-lived computer timeline windows.
export const HALF_WINDOW = 20;
type Paging = {
  head: TimelineCursor | null;
  tail: TimelineCursor | null;
  index: number;
  browse: string;
};
type Snapshot = { slides: ViewerSlide[]; paging?: Paging };
const contexts = new Map<string, Snapshot>();
const MAX_CONTEXTS = 8;
let serial = 0;

export function clearViewerContexts() { contexts.clear(); }

function remember(snapshot: Snapshot): string {
  const token = [Date.now().toString(36), (++serial).toString(36), Math.random().toString(36).slice(2)].join("-");
  contexts.set(token, snapshot);
  if (contexts.size > MAX_CONTEXTS) {
    const oldest = contexts.keys().next();
    if (!oldest.done) contexts.delete(oldest.value);
  }
  return token;
}

function toSlide(item: ViewerSeedSource): ViewerSlide {
  return {
    key: item.photoId ?? item.key,
    remote_id: item.photoId ?? null,
    local_id: !item.photoId && item.localUri ? item.key : null,
    image_hash: item.imageHash ?? null,
    local_uri: item.localUri ?? null,
    type: item.type ?? null,
    deviceId: item.deviceId, revision: item.revision, live: item.live,
    aspectRatio: item.aspectRatio, timestamp: item.timestamp, fileName: item.fileName,
  };
}

export function createViewerContext(items: readonly ViewerSeedSource[]): string {
  const seen = new Set<string>();
  const slides: ViewerSlide[] = [];
  for (const item of items) {
    const key = item.photoId ?? item.key;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    slides.push(toSlide(item));
  }
  return remember({ slides });
}

export function viewerContext(token: string, id: string): ViewerSlide[] | null {
  const snapshot = contexts.get(token);
  if (!snapshot || snapshot.paging) return null;
  const { slides } = snapshot;
  if (!slides.some(s => [s.key, s.remote_id, s.local_id, s.image_hash].includes(id))) return null;
  return slides.map(s => ({ ...s }));
}

type ComputerTile = ViewerSeedSource & { sortTime?: number | null };

// A computer grid is an ordered prefix. Keep just the neighbours and the two
// continuation cursors, so opening the last loaded tile still allows paging.
export function createComputerWindow(
  items: readonly ComputerTile[], selected: ComputerTile, browse: Browse, more: boolean,
): string | undefined {
  const index = items.findIndex(item => item.photoId === selected.photoId);
  if (index < 0 || !selected.photoId) return;
  const first = Math.max(0, index - HALF_WINDOW);
  const rows = items.slice(first, index + HALF_WINDOW + 1);
  const cursor = (row: ComputerTile): TimelineCursor | null => {
    const timestamp = browse.field === "added" ? row.sortTime : row.timestamp;
    return row.photoId && timestamp != null ? { timestamp, sortId: row.photoId } : null;
  };
  const hasTail = more || first + rows.length < items.length;
  const head = first > 0 ? cursor(rows[0]) : null;
  const tail = hasTail ? cursor(rows[rows.length - 1]) : null;
  if ((first > 0 && !head) || (hasTail && !tail)) return;
  return remember({
    slides: rows.map(toSlide),
    paging: { head, tail, index: index - first, browse: browseKey(browse) },
  });
}

export function computerWindow(token: string, id: string, browse: Browse) {
  const snapshot = contexts.get(token);
  if (!snapshot?.paging || snapshot.paging.browse !== browseKey(browse)) return null;
  const { slides, paging: { index, head, tail } } = snapshot;
  const tapped = slides[index];
  if (tapped.remote_id !== id && tapped.image_hash !== id) return null;
  return { slides, head, tail, restoreIndex: index, atStart: !head, atEnd: !tail };
}
