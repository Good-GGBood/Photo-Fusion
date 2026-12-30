import { timelinePage, timelineRowKey, type TimelineCursor } from "@/db/queries/timeline";
import type { AppDatabase, MergedTimelineRow } from "@/db/types";
import type { Browse } from "@/features/layout/browse";
import { warmThumbPaths } from "@/sync/thumbs";
import type { TimelineItem } from "@/components/TimelineList";

export const PAGE = 120;

export function rowToItem(r: MergedTimelineRow): TimelineItem {
  return {
    key: timelineRowKey(r),
    photoId: r.remote_id,
    imageHash: r.image_hash,
    type: r.type,
    durationMs: r.video_length_ms,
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

export type ComputerPage = { items: TimelineItem[]; cursor: TimelineCursor | null };

export function computerPage(db: AppDatabase, browse: Browse, previous?: ComputerPage, limit = PAGE): ComputerPage {
  if (previous && !previous.cursor) return previous;
  const page = timelinePage(db, { limit, browse, computerOnly: true, cursor: previous?.cursor });
  const added = page.rows.map(rowToItem);
  warmThumbPaths(db, added.flatMap(row => row.photoId ?? []));
  return {
    items: previous ? previous.items.concat(added) : added,
    cursor: page.nextCursor,
  };
}
