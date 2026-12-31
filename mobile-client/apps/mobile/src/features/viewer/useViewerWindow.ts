/**
 * The viewer's pager context: a *window* of the timeline around the tapped
 * photo, not the timeline itself.
 *
 * The old shape was `timelinePage(db, { limit: 500 })` in a live query, run
 * synchronously on mount. Three separate costs came out of that:
 *
 *  1. the merged timeline query had no limit inside its UNION arms, so SQLite
 *     read and sorted the whole library to hand back 500 rows (see
 *     `db/queries/timeline.ts`);
 *  2. 500 rows were marshalled into JS objects and 500 filmstrip tiles mounted,
 *     all before the first frame;
 *  3. it was reactive, so every database commit during a camera-roll scan re-ran
 *     the lot underneath a finger that was trying to swipe.
 *
 * All three are gone. The window is anchored on the tapped photo with a keyset
 * cursor, holds ~40 slides, extends by a page when a swipe approaches either
 * edge, and is *not* reactive — a viewer is opened at one photo and paged from
 * there, so the pager context is deliberately frozen for the life of the screen.
 * Photo-level state (favourite, rating, caption) stays live; only the list of
 * slides is fixed.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useDb } from "@/db/provider";
import { viewerSlideById, type ViewerSlide } from "@/db/queries/detail";
import {
  timelineCursorFor,
  timelinePage,
  timelineRowKey,
  type TimelineCursor,
} from "@/db/queries/timeline";
import type { MergedTimelineRow } from "@/db/types";
import { parseBrowse } from "@/features/layout/browse";
import { computerWindow, HALF_WINDOW as HALF, viewerContext } from "./context";

/** Slides added each time a swipe approaches an edge. */
const EXTEND = 20;
/** How close to an edge a swipe gets before the window extends. */
const EDGE = 6;

export type ViewerWindow = {
  slides: ViewerSlide[];
  /** True once the newest / oldest end of the timeline is in the window. */
  atStart: boolean;
  atEnd: boolean;
  /**
   * Set when slides were added *before* the current one, which shifts every
   * index. The pager must re-anchor to this index and then call `restored`.
   */
  restoreIndex: number | null;
  restored: () => void;
};

type State = {
  slides: ViewerSlide[];
  /** Keyset cursor for loading further towards the newest photo. */
  head: TimelineCursor | null;
  /** Keyset cursor for loading further into the past. */
  tail: TimelineCursor | null;
  atStart: boolean;
  atEnd: boolean;
  restoreIndex: number | null;
};

export function rowToSlide(r: MergedTimelineRow): ViewerSlide {
  return {
    key: timelineRowKey(r),
    remote_id: r.remote_id,
    local_id: r.local_id,
    image_hash: r.image_hash,
    local_uri: r.local_uri,
    type: r.type,
    aspectRatio: r.aspect_ratio,
    timestamp: r.timestamp,
    fileName: r.file_name,
  };
}

// A sync can move a row past an already consumed cursor. Keep the existing
// frame in place and advance the cursor over the full database page.
function additionalSlides(slides: ViewerSlide[], rows: MergedTimelineRow[]) {
  const seen = new Set(slides.map(slide => slide.key));
  const added: ViewerSlide[] = [];
  for (const row of rows) {
    const key = timelineRowKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(rowToSlide(row));
  }
  return added;
}

/** Does this slide answer to the given route param? */
export function matchesId(slide: ViewerSlide, id: string): boolean {
  return (
    slide.key === id ||
    slide.remote_id === id ||
    slide.local_id === id ||
    slide.image_hash === id
  );
}

export function useViewerWindow({
  id,
  seed,
  currentIndex,
  context,
  computerOnly,
  windowToken,
  browseKey,
}: {
  id: string;
  /** What the tapping screen already knew — painted before any query runs. */
  seed: ViewerSlide | null;
  /** Index of the slide the user is on, so the window knows where to grow. */
  currentIndex: number;
  context?: string;
  computerOnly?: boolean;
  windowToken?: string;
  browseKey?: string;
}): ViewerWindow {
  const db = useDb();
  const [browse] = useState(() => parseBrowse(browseKey));

  // Both native lists mount with the tapped frame and its neighbours. An
  // expired album/search snapshot must stay scoped to the selected slide.
  // Only a computer timeline may fall back to reading its keyset from disk.
  const [initial] = useState<State | null>(() => {
    if (context !== undefined) {
      const slides = viewerContext(context, id);
      if (!slides?.length) return null;
      const index = seed ? slides.findIndex(s => s.key === seed.key && matchesId(s, id)) : -1;
      return {
        slides, head: null, tail: null, atStart: true, atEnd: true,
        restoreIndex: index < 0 ? slides.findIndex(s => matchesId(s, id)) : index,
      };
    }
    return computerOnly && windowToken ? computerWindow(windowToken, id, browse) : null;
  });
  const [state, setState] = useState<State>(() => {
    if (initial) return initial;
    const first = seed ?? (id ? viewerSlideById(db, id) : null);
    return {
      slides: first ? [first] : [],
      head: null,
      tail: null,
      atStart: context !== undefined,
      atEnd: context !== undefined,
      restoreIndex: null,
    };
  });

  // Guards the extension effect against re-entering with a cursor it has
  // already spent (React re-runs effects, and a page can arrive mid-swipe).
  const spent = useRef<Set<string>>(new Set());

  /* ---- deep links and evicted timeline windows ----------------------- */

  useEffect(() => {
    if (initial || context !== undefined) return;
    const frame = requestAnimationFrame(() => {
      const identity = seed?.remote_id ?? seed?.local_id ?? id;
      const anchor = identity ? timelineCursorFor(db, identity, browse) : null;
      if (!anchor) {
        // Not in the timeline at all: a hidden photo, a trashed one, a deep link
        // to something outside the visible set. One slide is the whole context.
        setState((s) => ({ ...s, atStart: true, atEnd: true }));
        return;
      }
      const older = timelinePage(db, {
        computerOnly,
        browse,
        limit: HALF + 1,
        cursor: anchor,
        direction: "older",
        inclusive: true,
      });
      const newer = timelinePage(db, {
        computerOnly,
        browse,
        limit: HALF,
        cursor: anchor,
        direction: "newer",
      });
      const slides = [...newer.rows, ...older.rows].map(rowToSlide);
      // A local asset can have a valid time but be excluded from the
      // timeline. Neighbours alone are never proof of a matching slide.
      const anchorIndex = slides.findIndex(s => matchesId(s, identity) && matchesId(s, id));
      if (anchorIndex < 0) {
        setState((s) => ({ ...s, atStart: true, atEnd: true }));
        return;
      }
      spent.current = new Set();
      setState({
        slides,
        head: newer.nextCursor,
        tail: older.nextCursor,
        atStart: newer.nextCursor == null,
        atEnd: older.nextCursor == null,
        restoreIndex: anchorIndex,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [db, id, seed?.local_id, seed?.remote_id, context, browse, computerOnly, initial]);

  /* ---- extension ------------------------------------------------------ */

  useEffect(() => {
    const { slides, tail, head, atEnd, atStart, restoreIndex } = state;
    if (slides.length === 0) return;
    // The pager has not acknowledged where it is yet (it still has to re-anchor
    // on `restoreIndex`), so `currentIndex` describes the *old* window. Growing
    // on it would extend from the wrong end — the window opens with the tapped
    // photo in the middle, but the pager reports index 0 until it has moved.
    if (restoreIndex != null) return;

    const frame = requestAnimationFrame(() => {
      const nearEnd = currentIndex >= slides.length - 1 - EDGE;
      const nearStart = currentIndex <= EDGE;

      if (nearEnd && !atEnd && tail && !spent.current.has(key("older", tail))) {
        spent.current.add(key("older", tail));
        const page = timelinePage(db, {
          computerOnly,
          browse,
          limit: EXTEND,
          cursor: tail,
          direction: "older",
        });
        setState((s) =>
          s.tail !== tail
            ? s
            : {
                ...s,
                slides: [...s.slides, ...additionalSlides(s.slides, page.rows)],
                tail: page.nextCursor,
                atEnd: page.nextCursor == null,
              },
        );
        return;
      }

      if (
        nearStart &&
        !atStart &&
        head &&
        !spent.current.has(key("newer", head))
      ) {
        spent.current.add(key("newer", head));
        const page = timelinePage(db, {
          computerOnly,
          browse,
          limit: EXTEND,
          cursor: head,
          direction: "newer",
        });
        const added = additionalSlides(slides, page.rows);
        setState((s) =>
          s.head !== head
            ? s
            : {
                ...s,
                slides: [...added, ...s.slides],
                head: page.nextCursor,
                atStart: page.nextCursor == null,
                // Only genuinely new rows shift the native position.
                restoreIndex: added.length ? currentIndex + added.length : s.restoreIndex,
              },
        );
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [db, state, currentIndex, browse, computerOnly]);

  const restored = useCallback(() => {
    setState((s) =>
      s.restoreIndex == null ? s : { ...s, restoreIndex: null },
    );
  }, []);

  return {
    slides: state.slides,
    atStart: state.atStart,
    atEnd: state.atEnd,
    restoreIndex: state.restoreIndex,
    restored,
  };
}

function key(direction: string, cursor: TimelineCursor): string {
  return `${direction}:${cursor.timestamp}:${cursor.sortId}`;
}
