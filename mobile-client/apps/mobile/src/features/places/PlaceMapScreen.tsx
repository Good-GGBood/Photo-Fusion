import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, FlatList, Linking, Pressable, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import WebView from "react-native-webview";
import { useQuery } from "@tanstack/react-query";
import { endpoints, mediaHeaders, photoGridKeys, useApiClient, useSiteSettingsQuery } from "@librephotos/api-client";
import { sql } from "drizzle-orm";
import { useTranslation } from "react-i18next";
import { useReactiveQuery } from "@/db/provider";
import { useTheme } from "@/theme";
import { useAuthStore } from "@/stores/auth";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { goBackOr } from "@/lib/navigation";
import { pigPhotoToItem } from "@/lib/pigPhoto";
import { Icon } from "@/components/Icon";
import { PhotoTile } from "@/components/PhotoTile";
import { OnlinePhotoGrid } from "@/components/OnlinePhotoGrid";
import { LayoutPicker } from "@/features/layout/LayoutPicker";
import { mapGroups, mapHtml, type PhotoMapGroup } from "./map-html";
import { parseMapMessage } from "./map-message";

const coordinates = (group: PhotoMapGroup) =>
  [group.latitude, group.longitude].map(value => value.toFixed(4)).join(", ");

export function PlaceMapScreen({ fromPhotos = false }: { fromPhotos?: boolean }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const api = useApiClient();
  const userId = useAuthStore(s => s.userId);
  const online = useOnlineStatus();
  const site = useSiteSettingsQuery();
  const disabled = site.data?.map_tile_provider === "none";
  const base = serverAddress();
  const token = useAccessToken();
  const headers = useMemo(() => mediaHeaders(token), [token]);

  // Use the map endpoint, including its folder exclusions. The timeline only
  // contains one growing window and must never limit the pins on the map.
  const query = useQuery({
    queryKey: [...photoGridKeys.kind("map"), base, userId],
    queryFn: () => endpoints.fetchMapPhotos(api),
    enabled: online && !disabled && userId != null,
    staleTime: 30000,
  });
  const hidden = useReactiveQuery(db => (db.all(sql`SELECT id FROM remote_photo
    WHERE hidden=1 OR in_trashcan=1 OR removed=1`) as { id: string }[]).map(p => p.id), [], ["remote_photo"]);
  const { groups, photos } = useMemo(() => {
    const excluded = new Set(hidden);
    const visible = (query.data ?? []).filter(p => !excluded.has(p.id));
    return { groups: mapGroups(visible), photos: new Map(visible.map(p => [p.id, pigPhotoToItem(p)])) };
  }, [query.data, hidden]);
  const [selected, setSelected] = useState<string | null>(null);
  const [list, setList] = useState(false);
  const [filter, setFilter] = useState("");
  const [tileError, setTileError] = useState(false);
  const [mapError, setMapError] = useState(false);
  const [generation, setGeneration] = useState(0);
  const web = useRef<WebView>(null);
  const group = disabled ? undefined : groups.find(g => g.key === selected);
  const items = useMemo(() => group?.ids.flatMap(id => photos.get(id) ?? []) ?? [], [photos, group]);
  const matches = useMemo(() => {
    const text = filter.trim().toLowerCase();
    return text ? groups.filter(g => (g.title + " " + coordinates(g)).toLowerCase().includes(text)) : groups;
  }, [groups, filter]);

  const source = useMemo(() => ({
    html: groups.length && !disabled ? mapHtml(groups, theme, t("placesMap.photos")) : "",
    baseUrl: "https://photofusion.local/",
  }), [groups, theme, t, disabled]);

  const leaveGroup = useCallback(() => {
    setSelected(null);
    requestAnimationFrame(() => web.current?.injectJavaScript("window.fusionMap?.invalidateSize();true;"));
  }, []);
  useFocusEffect(useCallback(() => {
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!group) return false;
      leaveGroup();
      return true;
    });
    return () => handler.remove();
  }, [group, leaveGroup]));
  const backLabel = group ? list ? "fusion.views.list" : "placesMap.backMap" :
    fromPhotos ? "fusion.views.fromPhotos" : "placesMap.backAlbums";
  function back() {
    if (group) leaveGroup();
    else goBackOr(router, fromPhotos ? "/photos" : "/albums");
  }
  function retry() {
    setMapError(false);
    setTileError(false);
    setGeneration(n => n + 1);
    if (online && !disabled) void query.refetch();
    void site.refetch();
  }
  const showMap = !list && !group;
  const showGroups = !disabled && groups.length > 0;
  const action = { color: theme.brand, fontWeight: "600" } as const;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 10, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Pressable testID="place-map-back" accessibilityRole="button" onPress={back}
            style={{ flexDirection: "row", alignItems: "center", minHeight: 44, gap: 4 }}>
            <Icon name="back" color={theme.brand} />
            <Text style={action}>{t(backLabel)}</Text>
          </Pressable>
          {group ? <LayoutPicker /> : (
            <Pressable testID="place-map-refresh" accessibilityRole="button" onPress={retry} hitSlop={10}>
              <Text style={action}>{t("placesMap.refresh")}</Text>
            </Pressable>
          )}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text testID="place-map-title" numberOfLines={2} style={{ flex: 1, fontSize: 22, color: theme.text, fontWeight: "700" }}>
            {group ? group.title || coordinates(group) : t("placesMap.title")}
          </Text>
          {showGroups && !group ? (
            <Pressable testID="place-map-switch" accessibilityRole="button" onPress={() => setList(!list)}
              style={{ flexDirection: "row", gap: 6, alignItems: "center", padding: 10, backgroundColor: theme.card, borderRadius: 12 }}>
              <Icon name={list ? "places" : "justified"} color={theme.brand} />
              <Text style={action}>{t(list ? "fusion.views.map" : "fusion.views.list")}</Text>
            </Pressable>
          ) : null}
        </View>
        {showGroups ? (
          <Text testID="place-map-count" style={{ color: theme.muted }}>
            {t("placesMap.count", { count: group ? items.length : photos.size })}
            {group ? "" : "  ·  " + t("fusion.views.places", { count: groups.length })}
          </Text>
        ) : null}
        {list && !group && showGroups ? (
          <TextInput testID="place-filter" value={filter} onChangeText={setFilter} placeholder={t("fusion.views.filter")}
            accessibilityLabel={t("fusion.views.filter")} placeholderTextColor={theme.muted} autoCorrect={false}
            style={{ marginTop: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 12, color: theme.text, backgroundColor: theme.card }} />
        ) : null}
      </View>
      {disabled ? <Text style={{ padding: 20, color: theme.muted }}>{t("viewer.mapsDisabled")}</Text> : (
        <>
          {!online || query.isError ? (
            <Text style={{ padding: 16, color: theme.muted }}>{t(query.data ? "fusion.views.offline" :
              online ? "common.error" : "common.offlineHint")}</Text>
          ) : null}
          {query.isFetching && !query.data ? <ActivityIndicator color={theme.brand} /> : null}
          {query.data && !groups.length ? (
            <View testID="place-map-empty" style={{ alignItems: "center", padding: 28, gap: 12 }}>
              <Icon name="places" size={42} color={theme.muted} />
              <Text style={{ color: theme.muted, textAlign: "center" }}>{t("placesMap.empty")}</Text>
            </View>
          ) : null}
          {(tileError || mapError) && showMap ? (
            <Pressable testID="place-map-tile-error" onPress={() => setList(true)} accessibilityRole="button" style={{ padding: 12 }}>
              <Text style={{ color: theme.muted }}>{t("placesMap.tileError")}  <Text style={action}>{t("fusion.views.list")}</Text></Text>
            </Pressable>
          ) : null}
        </>
      )}
      {showGroups ? (
        <View style={{ flex: 1, display: showMap ? "flex" : "none" }}>
          <WebView key={generation} ref={web} testID="place-map-webview" source={source}
            applicationNameForUserAgent="PhotoFusionMobile/0.6.37"
            originWhitelist={["https://photofusion.local", "about:blank"]}
            onShouldStartLoadWithRequest={request => request.url === "about:blank" || request.url.startsWith("https://photofusion.local/")}
            javaScriptEnabled cacheEnabled domStorageEnabled={false} sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false} setSupportMultipleWindows={false}
            onError={() => setMapError(true)} onRenderProcessGone={() => setMapError(true)}
            onMessage={event => {
              const msg = parseMapMessage(event.nativeEvent.data);
              if (msg?.type === "select" && groups.some(g => g.key === msg.key)) setSelected(msg.key);
              else if (msg?.type === "tileerror" || msg?.type === "tileready") setTileError(msg.type === "tileerror");
              else if (msg?.type === "attribution") void Linking.openURL("https://www.openstreetmap.org/copyright");
            }}
            style={{ flex: 1, backgroundColor: theme.card }}
          />
        </View>
      ) : null}
      {showGroups && !group ? (
        <View style={list ? { flex: 1 } : { height: 100 }}>
          <FlatList key={list ? "list" : "strip"} horizontal={!list} data={list ? matches : groups}
            testID="place-map-locations" keyExtractor={g => g.key} keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: 10, gap: 10 }}
            ListEmptyComponent={<Text style={{ color: theme.muted }}>{t("fusion.views.noMatches")}</Text>}
            renderItem={({ item: g, index }) => {
              const cover = photos.get(g.ids[0]);
              return (
                <Pressable testID={"place-group-" + index} accessibilityRole="button" onPress={() => setSelected(g.key)}
                  style={{ width: list ? "100%" : 228, padding: 8, flexDirection: "row", alignItems: "center", gap: 10,
                    backgroundColor: theme.card, borderRadius: 14 }}>
                  {cover ? <View accessible={false} pointerEvents="none" style={{ borderRadius: 9, overflow: "hidden" }}>
                    <PhotoTile item={cover} size={62} serverAddress={base} headers={headers} />
                  </View> : null}
                  <View style={{ flex: 1, gap: 5 }}>
                    <Text numberOfLines={1} style={{ color: theme.text, fontSize: 16, fontWeight: "600" }}>{g.title || coordinates(g)}</Text>
                    <Text style={{ color: theme.muted }}>{g.ids.length} {t("placesMap.photos")}</Text>
                  </View>
                  <Icon name="viewAll" color={theme.muted} size={16} />
                </Pressable>
              );
            }}
          />
        </View>
      ) : null}
      {group ? <View style={{ flex: 1 }}>
        <OnlinePhotoGrid testID="place-map-photos" items={items} isLoading={false} isError={false} />
      </View> : null}
    </SafeAreaView>
  );
}
