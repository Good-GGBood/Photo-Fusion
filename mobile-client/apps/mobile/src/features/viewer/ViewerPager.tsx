import { forwardRef, useCallback, useState } from "react";
import { FlatList, type FlatListProps } from "react-native";
import type { ViewerSlide } from "@/db/queries/detail";

type Props = Omit<FlatListProps<ViewerSlide>, "getItemLayout" | "horizontal" | "pagingEnabled"> & { width: number };

// A sliver of the previous slide must not select it or trigger a prepend.
const viewability = { itemVisiblePercentThreshold: 95 };

/** Equal-width pages have exact offsets and need no recycled-cell measurement. */
export const ViewerPager = forwardRef<FlatList<ViewerSlide>, Props>(function ViewerPager({ width, initialScrollIndex, ...props }, ref) {
  // Seed the first native cell at the tapped photo. Later prepends use the
  // measured scroll/restore path without resetting the initial range.
  const [start] = useState(initialScrollIndex ?? 0);
  const getItemLayout = useCallback((_data: ArrayLike<ViewerSlide> | null | undefined, index: number) => ({ length: width, offset: width * index, index }), [width]);
  return <FlatList {...props} ref={ref} horizontal pagingEnabled initialScrollIndex={start}
    getItemLayout={getItemLayout} viewabilityConfig={viewability} initialNumToRender={1} maxToRenderPerBatch={2} updateCellsBatchingPeriod={24}
    windowSize={5} removeClippedSubviews={false} showsHorizontalScrollIndicator={false} />;
});
