import { useMemo } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useTranslation } from "react-i18next";
import { mediaHeaders } from "@librephotos/api-client";
import { FilmEdge, StudioDay } from "@/theme/StudioArt";
import type { Studio } from "@/theme/palettes";
import { photoBlocks, type DayBlock, type PhotoBlock, type Layout, type Density } from "@/features/layout/geometry";
import { usePhotoLayout } from "@/features/layout/preference";
import { formatDayHeading } from "@/lib/format";
import { noteScroll } from "@/sync/activity";
import { PhotoTile, type GridItem } from "./PhotoTile";
import { useTheme } from "@/theme";

export type TimelineItem = GridItem & { day: string };

type ListRow = PhotoBlock | DayBlock;

function groupDays(items: GridItem[], width: number, layout: Layout, density: Density, studio?: Studio): ListRow[] {
  const rows: ListRow[] = [];
  for (let start = 0; start < items.length;) {
    const day = items[start].day ?? "";
    let end = start + 1;
    while (end < items.length && (items[end].day ?? "") === day) end++;
    const group = items.slice(start, end);
    rows.push({ kind: "header", day, key: "h-" + day + "-" + items[start].key, items: group });
    rows.push(...photoBlocks(group, width, layout, density, studio));
    start = end;
  }
  return rows;
}

/** Both gallery variants use bounded FlashList rows, with optional full-width day headings. */
export function TimelineList({
  grouped = true,
  deviceOnly = false,
  items,
  serverAddress,
  accessToken,
  onPressItem,
  onLongPressItem,
  onToggleDay,
  selectionActive = false,
  isSelected,
  onEndReached,
  onRefresh,
  refreshing = false,
  ListHeaderComponent,
  ListEmptyComponent,
  testID = "timeline-list",
  keyboardShouldPersistTaps,
}: {
  items: GridItem[];
  grouped?: boolean;
  deviceOnly?: boolean;
  serverAddress: string;
  accessToken: string | null;
  onPressItem?: (item: GridItem) => void;
  keyboardShouldPersistTaps?: "handled" | "never";
  onLongPressItem?: (item: GridItem) => void;
  /** Select/deselect a whole day section (from its header). */
  onToggleDay?: (items: GridItem[]) => void;
  selectionActive?: boolean;
  isSelected?: (key: string) => boolean;
  onEndReached?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  ListHeaderComponent?: React.ComponentType | React.ReactElement | null;
  ListEmptyComponent?: React.ComponentType | React.ReactElement | null;
  testID?: string;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const { width, fontScale } = useWindowDimensions();
  const { layout, density, studio } = usePhotoLayout();
  const film = studio === "tide" && layout === "justified";
  const frames = useMemo(() => film ? new Map(items.map((item, i) => [item.key, i + 1])) : null, [film, items]);
  const captionHeight = layout === "cards" ? Math.ceil(20 + 35 * Math.max(1, fontScale)) : 0;
  const headers = useMemo(() => mediaHeaders(accessToken), [accessToken]);
  const rows = useMemo(() => grouped
    ? groupDays(items, width, layout, density, studio)
    : photoBlocks(items, width, layout, density, studio), [grouped, items, width, layout, density, studio]);
  // Section headers used to print the raw `bucket_day` key ("2026-07-24").
  // The testID keeps the key so tests and scroll targets stay stable.
  const dayLabels = useMemo(
    () => ({ today: t("date.today"), yesterday: t("date.yesterday") }),
    [t]
  );

  return (
    <FlashList
      key={(studio ?? "") + layout + density}
      testID={testID}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      data={rows}
      keyExtractor={(r) => r.key}
      getItemType={(r) => r.kind}
      // The scan's back-off signal. `onScroll` fires throughout a drag *and* its
      // momentum, so it keeps the interaction window alive for the whole gesture
      // — unlike a touch-start sniffer, which a native ScrollView never reports
      // for the frames that actually matter.
      onScroll={() => noteScroll()}
      onEndReached={onEndReached}
      onRefresh={onRefresh}
      refreshing={refreshing}
      onEndReachedThreshold={0.6}
      extraData={selectionActive}
      ListHeaderComponent={ListHeaderComponent}
      ListEmptyComponent={ListEmptyComponent}
      renderItem={({ item: row }) =>
        row.kind === "header" ? (
          <Pressable
            testID={`section-${row.day}`}
            onPress={selectionActive && onToggleDay ? () => onToggleDay(row.items) : undefined}
            style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 12, paddingTop: 16, paddingBottom: 6 }}
          >
            {studio ? (
              <StudioDay studio={studio} day={row.day} count={row.items.length}
                label={row.day ? formatDayHeading(row.day, { locale: i18n.language, labels: dayLabels }) : t("fusion.local.unknown")} />
            ) : (
              <Text style={{ color: theme.text, fontWeight: "600", fontSize: 15 }}>
                {row.day ? formatDayHeading(row.day, { locale: i18n.language, labels: dayLabels }) : t("fusion.local.unknown")}
              </Text>
            )}
            {selectionActive ? (
              <Text testID={`section-select-${row.day}`} style={{ color: theme.brand, fontSize: 13, fontWeight: "600" }}>
                ⊟
              </Text>
            ) : null}
          </Pressable>
        ) : (
          <View style={{ height: row.height + captionHeight, backgroundColor: film ? "#050e18" : undefined }}>
            {row.cells.map(({ item, x, y, width: cellWidth, height }) => (
              <View key={item.key} style={{ position: "absolute", left: x, top: y }}>
                {film ? <FilmEdge width={cellWidth} /> : null}
                <PhotoTile
                  deviceOnly={deviceOnly}
                  studio={studio}
                  item={item}
                  size={cellWidth}
                  height={height}
                  captionHeight={captionHeight}
                  serverAddress={serverAddress}
                  headers={headers}
                  onPress={onPressItem}
                  onLongPress={onLongPressItem}
                  selectionActive={selectionActive}
                  selected={isSelected ? isSelected(item.key) : false}
                />
                {film ? (
                  <Text allowFontScaling={false} pointerEvents="none" style={{ position: "absolute", top: 0,
                    left: 0, paddingHorizontal: 4, fontSize: 10, lineHeight: 16,
                    color: "#ffb668", backgroundColor: "#050e18", fontVariant: ["tabular-nums"] }}>
                    {"▸ " + String(frames?.get(item.key)).padStart(2, "0")}
                  </Text>
                ) : null}
                {studio === "apricot" && captionHeight ? (
                  <View pointerEvents="none" style={{ position: "absolute", width: cellWidth * .34, height: 12,
                    left: cellWidth * .33, top: -5, backgroundColor: "#e3b268ad",
                    transform: [{ rotate: x < width / 2 ? "-5deg" : "5deg" }] }} />
                ) : null}
              </View>
            ))}
          </View>
        )
      }
    />
  );
}
