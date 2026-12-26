import { useCallback, useState } from "react";
import { browseKey, initialBrowse } from "@/features/layout/browse";
import { sql } from "drizzle-orm";
import { useReactiveQuery } from "@/db/provider";
import { timelinePage, timelineRowKey } from "@/db/queries/timeline";
import type { MergedTimelineRow } from "@/db/types";
import type { TimelineItem } from "@/components/TimelineList";

const PAGE = 120;

export function rowToItem(r: MergedTimelineRow): TimelineItem {
  return {
    key: timelineRowKey(r),
    photoId: r.remote_id,
    imageHash: r.image_hash,
    type: r.type,
    dominantColor: r.dominant_color,
    aspectRatio: r.aspect_ratio,
    timestamp: r.timestamp,
    fileName: r.file_name,
    location: r.search_location,
    favorite: r.is_favorite === 1,
    localUri: r.local_uri,
    day: r.bucket_day,
  };
}

/**
 * Reactive, growing-window timeline over the mirror. The visible window
 * (`limit`) re-queries from the top on every DB commit (live query) and grows
 * by a page on scroll. Keyset pagination is available in the query layer for a
 * future windowed refinement; a growing window keeps Phase 1 simple + reactive.
 */
/**
 * Without a selected album no local row can appear in the grid. Keep watching
 * selection changes, but don't rebuild every visible tile for every local hash.
 * A selection change immediately re-reads the page and switches subscriptions.
 */
const TIMELINE_TABLES = ["remote_photo", "local_asset", "local_album", "local_album_asset"] as const;

export function useMirrorTimeline(browse = initialBrowse) {
  const key = browseKey(browse);
  const [page, setPage] = useState({ key, limit: PAGE });
  const limit = key === page.key ? page.limit : PAGE;
  const includeLocal = useReactiveQuery(
    (db) => !!db.get(sql`SELECT 1 FROM local_album WHERE backup_selection = 1 LIMIT 1`),
    [],
    ["local_album"],
  );
  const items = useReactiveQuery(
    (db) => timelinePage(db, { limit, browse }).rows.map(rowToItem),
    [limit, includeLocal, key],
    includeLocal ? TIMELINE_TABLES : ["remote_photo"]
  );
  const loadMore = useCallback(() => {
    if (items.length >= limit) setPage({ key, limit: limit + PAGE });
  }, [items.length, limit, key]);
  return { items, loadMore };
}
