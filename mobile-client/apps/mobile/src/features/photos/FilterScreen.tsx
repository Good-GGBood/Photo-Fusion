import { useTranslation } from "react-i18next";
import { useCallback } from "react";
import { Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { browseKey, browseRows } from "@/features/layout/browse";
import { useBrowse } from "@/features/layout/useBrowse";
import { LayoutPicker } from "@/features/layout/LayoutPicker";
import { MirrorGrid, type GridItem } from "@/components/MirrorGrid";
import { useReactiveQuery } from "@/db/provider";
import { filterPhotos, type PhotoFilter, type PhotoTileRow } from "@/db/queries/filters";
import { useGridSelection, type SelectionDirections } from "@/features/selection/useGridSelection";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { useTheme } from "@/theme";
import { photoRoute } from "@/features/viewer/route";

/** On a flag screen the primary action inverts that flag (unfavorite/unhide/restore). */
function directionsFor(filter: PhotoFilter): SelectionDirections {
  switch (filter) {
    case "favorites":
      return { favorite: false };
    case "hidden":
      return { hidden: false };
    case "deleted":
      return { deleted: false };
    default:
      return {};
  }
}

export function tileRowToItem(r: PhotoTileRow): GridItem {
  return {
    key: r.id,
    photoId: r.id,
    imageHash: r.image_hash,
    type: r.type,
    durationMs: r.video_length_ms,
    dominantColor: r.dominant_color,
    aspectRatio: r.aspect_ratio,
    timestamp: r.timestamp,
    fileName: r.file_name,
    location: r.search_location,
    favorite: r.is_favorite === 1,
    localUri: null,
  };
}

/**
 * A flag-filter photo screen (favorites / hidden / deleted / videos / recent /
 * notimestamp), rendered from SQLite via a live query.
 */
export function FilterScreen({ filter, title }: { filter: PhotoFilter; title: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const token = useAccessToken();
  const base = serverAddress();
  const { browse, change } = useBrowse(undefined, filter === "recent" || filter === "notimestamp" ? "added" : "taken");
  const items = useReactiveQuery((db) => browseRows(filterPhotos(db, filter), browse).map(tileRowToItem), [filter, browse]);
  const selection = useGridSelection(directionsFor(filter));

  const openPhoto = useCallback(
    (item: GridItem) => {
      if (selection.active) {
        selection.toggle(item);
        return;
      }
      // Never a dead tap: a camera-roll asset has no image hash until it is
      // hashed, and the old `if (item.imageHash)` guard silently swallowed the
      // press so the viewer looked unimplemented. The viewer resolves a remote
      // id, an image hash, or a local asset id — and the tile it already has
      // rides along so the viewer can paint before it queries anything.
      router.push(photoRoute(item,items));
    },
    [router, selection,items]
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8, flexDirection: "row", alignItems: "center" }}>
        <Text testID="filter-title" style={{ flex: 1, fontSize: 24, fontWeight: "700", color: theme.text }}>
          {title}
        </Text>
        <LayoutPicker browse={browse} undated={filter === "notimestamp"} onChange={next => {
          if (next.filter !== browse.filter) selection.clear();
          change(next);
        }} />
      </View>
      <View style={{ flex: 1 }}>
        <MirrorGrid key={browseKey(browse)}
          items={items}
          serverAddress={base}
          accessToken={token}
          onPressItem={openPhoto}
          onLongPressItem={selection.enter}
          selectionActive={selection.active}
          isSelected={selection.isSelected}
          ListEmptyComponent={
            <View testID="filter-empty" style={{ padding: 32, alignItems: "center" }}>
              <Text style={{ color: theme.muted }}>{t(browse.filter === "all" ? "common.empty" : "fusion.browse.empty")}</Text>
            </View>
          }
        />
      </View>
      {selection.overlay}
    </SafeAreaView>
  );
}
