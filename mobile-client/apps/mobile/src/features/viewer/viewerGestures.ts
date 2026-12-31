import { useMemo, type RefObject } from "react";
import { I18nManager, Platform, type FlatList, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";

type Scroll = NativeSyntheticEvent<NativeScrollEvent>;

// Android can report a negligible release velocity even after a clear flick.
// Only help a short drag starting on a settled page. Full drags, a pause,
// a reversal and native momentum already have their own destinations.
export function shortSwipeTarget(
  start: number, end: number, furthest: number, elapsed: number, width: number, count: number,
) {
  if (width <= 0 || elapsed < 0 || elapsed > 460) return;
  const page = Math.round(start / width);
  const delta = end - page * width;
  const distance = Math.abs(delta);
  if (Math.abs(start - page * width) > width * 0.06 || distance < width * 0.18 ||
      distance >= width * 0.5 || Math.abs(furthest - start) - Math.abs(end - start) > width * 0.06) return;
  const target = page + Math.sign(delta);
  if (target >= 0 && target < count) return target;
}

export function usePagerDrag<T>(
  list: RefObject<FlatList<T> | null>, width: number, items: readonly T[], disabled = false,
) {
  return useMemo(() => {
    if (Platform.OS !== "android" || I18nManager.isRTL || disabled) return {};
    // Changing the data, dimensions or viewer mode abandons the old gesture.
    let drag: { start: number; furthest: number; time: number } | undefined;
    return {
      onScrollBeginDrag(event: Scroll) {
        const start = event.nativeEvent.contentOffset.x;
        drag = { start, furthest: start, time: event.timeStamp };
      },
      onScroll(event: Scroll) {
        if (!drag) return;
        const x = event.nativeEvent.contentOffset.x;
        if (Math.abs(x - drag.start) > Math.abs(drag.furthest - drag.start)) drag.furthest = x;
      },
      onScrollEndDrag(event: Scroll) {
        if (!drag) return;
        const { start, furthest, time } = drag;
        drag = undefined;
        const target = shortSwipeTarget(start, event.nativeEvent.contentOffset.x, furthest,
          event.timeStamp - time, width, items.length);
        if (target != null) list.current?.scrollToIndex({ index: target, animated: true });
      },
    };
  }, [list, width, items, disabled]);
}

// Translation is in screen units, after scaling. Limit the fitted image,
// excluding any letterboxing, to keep every reachable edge on screen.
export function boundedPan(x: number, y: number, scale: number, width: number, height: number, aspect: number) {
  "worklet";
  if (scale <= 1 || width <= 0 || height <= 0) return { x: 0, y: 0 };
  const w = aspect > 0 ? Math.min(width, height * aspect) : width;
  const h = aspect > 0 ? Math.min(height, width / aspect) : height;
  const dx = Math.max(0, (w * scale - width) / 2);
  const dy = Math.max(0, (h * scale - height) / 2);
  return {
    x: dx ? Math.max(-dx, Math.min(dx, x)) : 0,
    y: dy ? Math.max(-dy, Math.min(dy, y)) : 0,
  };
}
