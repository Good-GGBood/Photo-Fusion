import { useCallback, useEffect, useMemo, useState } from "react";
import { browseKey, initialBrowse } from "@/features/layout/browse";
import { useDeviceGallery } from "@/features/local/useDeviceGallery";
import { useSource } from "@/features/local/SourceSwitch";
import { combine } from "./combine";
import { useVerifiedHashes } from "./useVerifiedHashes";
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
    sortTime: r.sortTime,
    fileName: r.file_name,
    location: r.search_location,
    favorite: r.is_favorite === 1,
    localUri: r.local_uri,
    day: r.bucket_day,
  };
}

export function useMirrorTimeline(browse = initialBrowse, reset: () => void) {
  const key = browseKey(browse);
  const source = useSource();
  const scope = source?.scope ?? "library";
  const [page, setPage] = useState({ key, limit: PAGE });
  const limit = key === page.key ? page.limit : PAGE;
  const device = useDeviceGallery(undefined, false, false, reset, browse, !!source && browse.filter !== "favorite");
  const computer = useReactiveQuery(
    (db) => timelinePage(db, { limit, browse, computerOnly: true }).rows.map(rowToItem),
    [limit, key], ["remote_photo"],
  );
  const phone = device.items;
  const together = scope === "both" && browse.filter !== "favorite";
  const hashes = useVerifiedHashes(phone, together);
  const remoteMore = computer.length >= limit;
  const combined = useMemo(() => together
    ? combine(computer, phone, hashes, { ascending: browse.ascending, remoteMore, phoneMore: device.more })
    : computer, [together, computer, phone, hashes, browse.ascending, remoteMore, device.more]);
  const items = scope === "phone" ? phone : combined;
  const { next, more } = device;
  const loadMore = useCallback(() => {
    if (scope !== "library" && more) next();
    if (scope !== "phone" && remoteMore) setPage({ key, limit: limit + PAGE });
  }, [scope, more, next, remoteMore, limit, key]);
  const hasMore = (scope !== "library" && more) || (scope !== "phone" && remoteMore);
  useEffect(() => {
    // Filtering or merging may consume an entire page without producing a
    // visible row. In that case there is no list to signal onEndReached.
    if (!hasMore || items.length || device.busy) return;
    const timer = setTimeout(loadMore, 60);
    return () => clearTimeout(timer);
  }, [hasMore, items.length, device.busy, loadMore]);
  return { items, device, loadMore, scope, more: hasMore };
}
