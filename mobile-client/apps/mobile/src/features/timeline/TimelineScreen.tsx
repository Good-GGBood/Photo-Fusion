import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { Icon } from "@/components/Icon";
import { browseKey, initialBrowse } from "@/features/layout/browse";
import { useBrowse } from "@/features/layout/useBrowse";
import { LayoutPicker } from "@/features/layout/LayoutPicker";
import { TimelineList } from "@/components/TimelineList";
import type { GridItem } from "@/components/PhotoTile";
import { MemoriesCard } from "@/features/memories/MemoriesCard";
import { useMirrorTimeline } from "./useMirrorTimeline";
import { useGridSelection } from "@/features/selection/useGridSelection";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { useDb } from "@/db/provider";
import { useAuthStore } from "@/stores/auth";
import { runSync } from "@/sync/run";
import { studioFor } from "@/theme/palettes";
import { actions, StudioArt, titles } from "@/theme/StudioArt";
import { useTheme } from "@/theme";
import { photoRoute } from "@/features/viewer/route";

/**
 * The photos timeline, rendered from SQLite via a live query. Pull-to-refresh
 * runs a forced delta sync (not a full
 * re-seed). Tapping a photo opens the full-screen viewer by hash.
 */
export function TimelineScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const studio = studioFor(theme);
  const { width, height, fontScale } = useWindowDimensions();
  const compact = !!studio && (height < 420 || width / fontScale < 350);
  const darkroom = studio === "tide";
  const action = { padding: 10, borderRadius: 10, backgroundColor: theme.card, ...(studio ? actions[studio] : {}) };
  const router = useRouter();
  const db = useDb();
  const token = useAccessToken();
  const base = serverAddress();
  const userId = useAuthStore((s) => s.userId);
  const { browse, change } = useBrowse("timeline");
  const { items, loadMore } = useMirrorTimeline(browse);
  const filtered = browse.filter !== "all";
  const selection = useGridSelection();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    if (userId == null) return;
    setRefreshing(true);
    try {
      await runSync(db, { userId, reason: "refresh" });
    } finally {
      setRefreshing(false);
    }
  }, [db, userId]);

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
      const route = photoRoute(item);
      if (browseKey(browse) !== browseKey(initialBrowse)) route.params.browse = browseKey(browse);
      router.push(route);
    },
    [router, selection, browse]
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <View testID={studio ? "masthead-" + studio : undefined}
        style={{ paddingHorizontal: 16, paddingVertical: compact ? 4 : 8, gap: studio ? 4 : 0,
          borderBottomWidth: studio ? 1 : 0, borderColor: theme.border,
          borderStyle: studio === "apricot" ? "dashed" : "solid" }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: studio ? 8 : 16 }}>
          <Text testID="timeline-title" style={[{ flexGrow: 1, fontSize: 24, fontWeight: "700", color: theme.text },
            studio && titles[studio]]}>
            {t("timeline.title")}
          </Text>
          {studio && !compact ? <StudioArt studio={studio} width={Math.min(154, width * .29)} /> : null}
          <LayoutPicker compact={!!studio} browse={browse} onChange={next => {
            if (next.filter !== browse.filter) selection.clear();
            change(next);
          }} />
          {!selection.active ? (
            <Pressable testID="timeline-map" accessibilityLabel={t("fusion.views.map")} accessibilityRole="button" onPress={() => router.push("/photos/map")}
              style={{ flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44 }}>
              <Icon name="places" size={19} color={theme.brand} />
              {!compact ? <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("fusion.views.map")}</Text> : null}
            </Pressable>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", gap: darkroom ? 2 : 8, marginTop: studio ? 0 : 4, flexWrap: "wrap" }}>
          <Pressable accessibilityRole="button" onPress={() => router.push("/photos/recent")} style={action}>
            <Text style={{ color: theme.brand }}>{t("fusion.allPhotos")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => router.push("/photos/notimestamp")} style={action}>
            <Text style={{ color: theme.brand }}>{t("fusion.undated")}</Text>
          </Pressable>
          {items.length > 0 && !selection.active ? (
            <Pressable testID="timeline-filmstrip" accessibilityRole="button" onPress={() => openPhoto(items[0])}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, ...action }}>
              <Icon name="strip" size={16} color={theme.brand} />
              <Text style={{ color: theme.brand }}>{t("fusion.views.strip")}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {items.length === 0 ? (
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.brand} />}
        >
          <Text testID="timeline-empty" style={{ color: theme.muted }}>
            {t(filtered ? "fusion.browse.empty" : "fusion.emptyTimeline")}
          </Text>
          {filtered ? (
            <Pressable accessibilityRole="button" testID="clear-filter"
              onPress={() => change({ ...browse, filter: "all" })}
              style={{ minHeight: 44, justifyContent: "center" }}>
              <Text style={{ color: theme.brand }}>{t("fusion.browse.reset")}</Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>
          <TimelineList
            key={browseKey(browse)}
            items={items}
            serverAddress={base}
            accessToken={token}
            onPressItem={openPhoto}
            onLongPressItem={selection.enter}
            onToggleDay={(dayItems) => selection.toggleGroup(dayItems)}
            selectionActive={selection.active}
            isSelected={selection.isSelected}
            onEndReached={loadMore}
            onRefresh={onRefresh}
            refreshing={refreshing}
            ListHeaderComponent={selection.active || filtered ? undefined : <MemoriesCard />}
          />
        </View>
      )}
      {selection.overlay}
    </SafeAreaView>
  );
}
