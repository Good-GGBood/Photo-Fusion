import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { Icon } from "@/components/Icon";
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
  const router = useRouter();
  const db = useDb();
  const token = useAccessToken();
  const base = serverAddress();
  const userId = useAuthStore((s) => s.userId);
  const { items, loadMore } = useMirrorTimeline();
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
      router.push(photoRoute(item));
    },
    [router, selection]
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 16 }}>
          <Text testID="timeline-title" style={{ flexGrow: 1, fontSize: 24, fontWeight: "700", color: theme.text }}>
            {t("timeline.title")}
          </Text>
          <LayoutPicker />
          {!selection.active ? (
            <Pressable testID="timeline-map" accessibilityRole="button" onPress={() => router.push("/photos/map")}
              style={{ flexDirection: "row", alignItems: "center", gap: 5, minHeight: 44 }}>
              <Icon name="places" size={19} color={theme.brand} />
              <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("fusion.views.map")}</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
          <Pressable accessibilityRole="button" onPress={() => router.push("/photos/recent")} style={{ padding: 10, borderRadius: 10, backgroundColor: theme.card }}>
            <Text style={{ color: theme.brand }}>{t("fusion.allPhotos")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => router.push("/photos/notimestamp")} style={{ padding: 10, borderRadius: 10, backgroundColor: theme.card }}>
            <Text style={{ color: theme.brand }}>{t("fusion.undated")}</Text>
          </Pressable>
          {items.length > 0 && !selection.active ? (
            <Pressable testID="timeline-filmstrip" accessibilityRole="button" onPress={() => openPhoto(items[0])}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, padding: 10, borderRadius: 10, backgroundColor: theme.card }}>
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
            {t("fusion.emptyTimeline")}
          </Text>
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>
          <TimelineList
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
            ListHeaderComponent={selection.active ? undefined : <MemoriesCard />}
          />
        </View>
      )}
      {selection.overlay}
    </SafeAreaView>
  );
}
