import { useCallback, useEffect, useState } from "react";
import { Animated, Linking, Pressable, RefreshControl, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { MapGlyph } from "@/components/GalleryIcons";
import { Icon } from "@/components/Icon";
import { browseKey, initialBrowse } from "@/features/layout/browse";
import { useBrowse } from "@/features/layout/useBrowse";
import { LayoutPicker } from "@/features/layout/LayoutPicker";
import { TimelineList, TimelinePositions } from "@/components/TimelineList";
import type { GridItem } from "@/components/PhotoTile";
import { MemoriesCard } from "@/features/memories/MemoriesCard";
import { SourceSwitch, useSource } from "@/features/local/SourceSwitch";
import { readable, requestAccess } from "@/features/local/useDeviceGallery";
import { LocalViewer } from "@/features/local/LocalViewer";
import { useMirrorTimeline } from "./useMirrorTimeline";
import { useGridSelection } from "@/features/selection/useGridSelection";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { useDb } from "@/db/provider";
import { useAuthStore } from "@/stores/auth";
import { runSync } from "@/sync/run";
import { studioFor } from "@/theme/palettes";
import { titles } from "@/theme/StudioArt";
import { useTheme } from "@/theme";
import { photoRoute } from "@/features/viewer/route";
import { LibraryMap } from "./LibraryMap";

export function TimelineScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const studio = studioFor(theme);
  const { width, fontScale } = useWindowDimensions();
  const router = useRouter();
  const db = useDb();
  const token = useAccessToken();
  const base = serverAddress();
  const userId = useAuthStore((s) => s.userId);
  const source = useSource();
  const { browse, change } = useBrowse("timeline");
  const selection = useGridSelection();
  const [selected, select] = useState<string>();
  const [map, setMap] = useState(false);
  const clear = selection.clear;
  const reset = useCallback(() => { clear(); select(undefined); }, [clear]);
  const { items, device, loadMore, scope, more } = useMirrorTimeline(browse, reset);
  const phone = scope === "phone";
  const filtered = browse.filter !== "all";
  const [refreshing, setRefreshing] = useState(false);
  const [memory] = useState(() => new TimelinePositions());
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    opacity.setValue(.64);
    const fade = Animated.timing(opacity, { toValue: 1, duration: 190, useNativeDriver: true });
    fade.start();
    return () => fade.stop();
  }, [scope, opacity]);
  useEffect(() => {
    if (phone && browse.filter === "favorite") change({ ...browse, filter: "all" });
  }, [phone, browse, change]);
  const onRefresh = async () => {
    if (scope !== "library") device.refresh();
    if (phone || userId == null) return;
    setRefreshing(true);
    try { await runSync(db, { userId, reason: "refresh" }); }
    finally { setRefreshing(false); }
  };
  function openPhoto(item: GridItem) {
    if (selection.active) { selection.toggle(item); return; }
    if (phone) { select(item.key); return; }
    const route = photoRoute(item, scope === "both" ? items : undefined);
    if (scope === "library") route.params.computerOnly = "1";
    if (browseKey(browse) !== browseKey(initialBrowse)) route.params.browse = browseKey(browse);
    router.push(route);
  }
  const showPhone = scope !== "library" && browse.filter !== "favorite";
  const denied = showPhone && !device.busy && !readable(device.access);
  const limited = showPhone && device.access?.accessPrivileges === "limited";
  const start = selected ? device.items.findIndex(i => i.key === selected) : -1;
  const action = { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center" } as const;
  if (map) return <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: theme.background }}>
    <LibraryMap device={device} both={!phone} close={() => setMap(false)} />
  </SafeAreaView>;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <View testID={studio ? "masthead-" + studio : undefined}
        style={{ paddingLeft: 14, paddingRight: 6, paddingVertical: 6, flexDirection: "row", alignItems: "center", gap: 10,
          borderBottomWidth: studio ? 1 : 0, borderColor: theme.border, borderStyle: studio === "apricot" ? "dashed" : "solid" }}>
        <Text testID="timeline-title" numberOfLines={1} adjustsFontSizeToFit
          style={[{ fontSize: 22, fontWeight: "700", color: theme.text }, studio && titles[studio], { flexShrink: 1 }]}>
          {t("tabs.photos")}
        </Text>
        {!selection.active && <SourceSwitch />}
        <View style={{ flex: 1 }} />
        <View style={{ flexDirection: "row" }}>
          {!selection.active && width / fontScale >= 320 &&
            <Pressable accessibilityLabel={t("tabs.search")} accessibilityRole="button" testID="timeline-search"
              onPress={() => router.navigate("/search")} style={action}>
              <Icon name="search" color={theme.brand} size={23} />
            </Pressable>}
          <LayoutPicker compact deviceOnly={phone} browse={browse} onChange={next => {
            if (next.filter !== browse.filter) clear();
            change(next);
          }} />
          {!selection.active && <Pressable testID="timeline-map" accessibilityLabel={t("fusion.views.map")} accessibilityRole="button"
            onPress={() => showPhone ? setMap(true) : router.push("/photos/map")} style={action}>
            <MapGlyph color={theme.brand} />
          </Pressable>}
        </View>
      </View>
      {showPhone && (limited || denied || device.failed) &&
        <Pressable testID="source-permission" accessibilityRole="button" style={action} onPress={() => {
          if (device.failed) device.refresh();
          else if (limited || device.access?.canAskAgain === false) void Linking.openSettings().catch(() => undefined);
          else void requestAccess().then(device.refresh, device.refresh);
        }}>
          <Text style={{ color: theme.brand, paddingHorizontal: 16 }}>
            {t(device.failed ? "fusion.source.issue" : limited ? "fusion.local.limited" : "fusion.source.allow")}
          </Text>
        </Pressable>}
      {items.length === 0 ? (
        <ScrollView contentContainerStyle={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 32 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.brand} />}>
          <Text testID="timeline-empty" style={{ color: theme.muted }}>
            {t(showPhone && device.busy ? "fusion.syncLoading" : filtered ? "fusion.browse.empty" :
              phone ? "fusion.source.empty" : browse.field === "added" ? "fusion.emptyLibrary" : "fusion.emptyTimeline")}
          </Text>
          {filtered && <Pressable accessibilityRole="button" testID="clear-filter"
            onPress={() => change({ ...browse, filter: "all" })} style={action}>
            <Text style={{ color: theme.brand }}>{t("fusion.browse.reset")}</Text>
          </Pressable>}
        </ScrollView>
      ) : (
        <Animated.View style={{ flex: 1, opacity }}>
          <TimelineList
            key={scope + browseKey(browse)}
            scope={scope + browseKey(browse)}
            memory={memory}
            registerTop={source?.registerTop}
            items={items}
            deviceOnly={phone}
            serverAddress={phone ? "" : base}
            accessToken={phone ? null : token}
            onPressItem={openPhoto}
            onLongPressItem={selection.enter}
            onToggleDay={(dayItems) => selection.toggleGroup(dayItems)}
            selectionActive={selection.active}
            isSelected={selection.isSelected}
            onEndReached={more ? loadMore : undefined}
            onRefresh={onRefresh}
            refreshing={refreshing}
            ListHeaderComponent={selection.active || filtered || phone ? undefined : <MemoriesCard />}
          />
        </Animated.View>
      )}
      {selection.overlay}
      {phone && start >= 0 && <LocalViewer items={device.items} start={start} dismiss={() => select(undefined)}
        loadMore={device.next} similar={id => { select(undefined); source?.choose("phone", undefined, id); router.navigate("/search"); }} />}
    </SafeAreaView>
  );
}
