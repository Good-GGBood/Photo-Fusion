import { forwardRef, useCallback } from "react";
import { FlatList, type FlatListProps } from "react-native";
import type { ViewerSlide } from "@/db/queries/detail";

type Props = Omit<FlatListProps<ViewerSlide>, "getItemLayout" | "horizontal" | "pagingEnabled" | "initialScrollIndex"> & { width: number };

/** Equal-width pages have exact offsets and need no recycled-cell measurement. */
export const ViewerPager = forwardRef<FlatList<ViewerSlide>, Props>(function ViewerPager({ width, ...props }, ref) {
  const getItemLayout = useCallback((_data: ArrayLike<ViewerSlide> | null | undefined, index: number) => ({ length: width, offset: width * index, index }), [width]);
  return <FlatList {...props} ref={ref} horizontal pagingEnabled initialScrollIndex={0}
    getItemLayout={getItemLayout} initialNumToRender={1} maxToRenderPerBatch={3}
    windowSize={5} removeClippedSubviews={false} showsHorizontalScrollIndicator={false} />;
});
