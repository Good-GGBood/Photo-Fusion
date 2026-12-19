import type { ComponentProps } from "react";
import { TimelineList } from "./TimelineList";

export type { GridItem } from "./PhotoTile";

/** Album and filtered grids share the chosen layout but have no day headers. */
export function MirrorGrid({ testID = "mirror-grid", ...props }: Omit<ComponentProps<typeof TimelineList>, "grouped" | "onToggleDay">) {
  return <TimelineList {...props} testID={testID} grouped={false} />;
}
