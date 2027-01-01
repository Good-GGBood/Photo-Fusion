import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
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

type Anchor = { key: string; day: string; top: boolean };
export class TimelinePositions {
  private saved = new Map<string, Anchor>();
  private last?: Anchor;
  remember(scope: string, anchor: Anchor) {
    this.saved.set(scope, anchor);
    this.last = anchor;
  }
  atTop(scope: string) {
    return this.saved.get(scope)?.top ?? true;
  }
  index(scope: string, rows: ListRow[]) {
    const saved = this.saved.get(scope);
    const target = saved ?? this.last;
    if (!target || target.top) return 0;
    let nearest = 0, distance = Infinity;
    for (const [i, row] of rows.entries()) {
      if (row.kind === "header") {
        const diff = Math.abs(Date.parse(row.day) - Date.parse(target.day));
        if (diff < distance) { nearest = i; distance = diff; }
      } else if (saved && row.cells.some(c => c.item.key === saved.key)) return i;
    }
    return nearest;
  }
}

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
  memory, scope, registerTop, keepAnchor = !!scope,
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
  memory?: TimelinePositions;
  keepAnchor?: boolean;
  scope?: string;
  registerTop?: (fn: () => void) => () => void;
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
  const list = useRef<FlashListRef<ListRow>>(null);
  const [position, setPosition] = useState(() => ({
    scope, initial: scope && memory ? memory.index(scope, rows) : 0, generation: 0,
  }));
  // A short source cannot service a scrollToIndex for a deep source before
  // FlashList measures the new data. Only reuse a viewport at the top.
  // Derive this once per transition, never on a live append or a selection.
  if (position.scope !== scope) {
    const initial = scope && memory ? memory.index(scope, rows) : 0;
    const reuse = !initial && !position.initial && position.scope && memory?.atTop(position.scope);
    setPosition({ scope, initial, generation: position.generation + (reuse ? 0 : 1) });
  }
  const activeScope = useRef(scope);
  const lastSample = useRef(0);
  const viewport = useRef<{ key: string; offset: number; first?: string; header: boolean } | null>(null);
  useLayoutEffect(() => {
    const saved = viewport.current;
    if (!keepAnchor || scope !== activeScope.current || !rows.length) {
      viewport.current = null;
      return;
    }
    // Appending does not disturb the first row. A camera capture or a
    // mirror update can regroup the entire day and change every row key.
    if (!saved || saved.first === rows[0]?.key) return;
    const index = rows.findIndex(row => row.kind === "header"
      ? saved.header && row.items[0]?.key === saved.key
      : row.cells.some(cell => cell.item.key === saved.key));
    saved.first = rows[0]?.key;
    if (index >= 0) void list.current?.scrollToIndex({ index, animated: false, viewOffset: saved.offset });
  }, [keepAnchor, rows, scope]);
  useLayoutEffect(() => {
    activeScope.current = scope;
    lastSample.current = 0;
  }, [scope]);
  function remember(offset: number, settled = false) {
    if (!keepAnchor || !list.current || scope !== activeScope.current) return;
    const now = Date.now();
    if (!settled && offset > 1 && now - lastSample.current < 80) return;
    lastSample.current = now;
    const index = list.current.getFirstVisibleIndex();
    const row = rows[index];
    if (!row) return;
    const anchor = row.kind === "header" ? row.items[0] : row.cells[0]?.item;
    viewport.current = offset > 1 && anchor ? {
      key: anchor.key, first: rows[0]?.key, header: row.kind === "header",
      offset: offset - (list.current.getLayout?.(index)?.y ?? offset),
    } : null;
    if (anchor && scope) memory?.remember(scope, { key: anchor.key, day: anchor.day ?? "", top: offset <= 1 });
  }
  useEffect(() => registerTop?.(() => list.current?.scrollToTop({ animated: true })), [registerTop]);
  // Section headers used to print the raw `bucket_day` key ("2026-07-24").
  // The testID keeps the key so tests and scroll targets stay stable.
  const dayLabels = useMemo(
    () => ({ today: t("date.today"), yesterday: t("date.yesterday") }),
    [t]
  );

  return (
    <FlashList
      ref={list}
      initialScrollIndex={position.initial || undefined}
      // The gallery owns its anchors. When phone permission is rechecked on
      // return, pinning the first computer photo would hide newer phone rows.
      maintainVisibleContentPosition={keepAnchor ? { disabled: true } : undefined}
      key={(studio ?? "") + layout + density + "-" + position.generation}
      testID={testID}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      data={rows}
      keyExtractor={(r) => r.key}
      getItemType={(r) => r.kind}
      // The scan's back-off signal. `onScroll` fires throughout a drag *and* its
      // momentum, so it keeps the interaction window alive for the whole gesture
      // — unlike a touch-start sniffer, which a native ScrollView never reports
      // for the frames that actually matter.
      onScroll={event => {
        noteScroll();
        remember(event.nativeEvent.contentOffset.y);
      }}
      onScrollEndDrag={event => remember(event.nativeEvent.contentOffset.y, true)}
      onMomentumScrollEnd={event => remember(event.nativeEvent.contentOffset.y, true)}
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
            {row.cells.map(({ item, x, y, width: cellWidth, height }, slot) => (
              <View key={slot} style={{ position: "absolute", left: x, top: y }}>
                {film ? <FilmEdge width={cellWidth} /> : null}
                <PhotoTile
                  deviceOnly={deviceOnly || (!item.photoId && !!item.localUri && item.key.startsWith("device-"))}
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
