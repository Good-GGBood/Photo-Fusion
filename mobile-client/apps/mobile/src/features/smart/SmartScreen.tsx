import { useMemo } from "react";
import { ActivityIndicator, Pressable, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { FlashList } from "@shopify/flash-list";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { mediaHeaders, squareThumbnailUrl, type FusionSmartRule } from "@librephotos/api-client";
import { MirrorGrid } from "@/components/MirrorGrid";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { pigPhotoToItem } from "@/lib/pigPhoto";
import { goBackOr } from "@/lib/navigation";
import { photoRoute } from "@/features/viewer/route";
import { useTheme } from "@/theme";
import { useSmartAlbums, useSmartPhotos } from "./useSmartAlbums";

function Header({ title, detail = false }: { title: string; detail?: boolean }) {
  const router = useRouter(), theme = useTheme(), { t } = useTranslation();
  return <View style={{ padding: 16, gap: 8 }}>
    <Pressable testID="smart-back" accessibilityRole="button" onPress={() => goBackOr(router, detail ? "/albums/smart/all" : "/albums")}><Text style={{ color: theme.brand }}>{t("placesMap.back")}</Text></Pressable>
    <Text testID="smart-title" style={{ color: theme.text, fontWeight: "700", fontSize: 24 }}>{title}</Text>
  </View>;
}
type FeedState = { online: boolean; cached: boolean; savedAt: number | null; loading: boolean; moreLoading: boolean; error: string; total: number; canMore: boolean; refresh: () => void; more: () => void };
function Status({ feed, loaded }: { feed: FeedState; loaded: number }) {
  const theme = useTheme(), { t } = useTranslation();
  return <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
    <Text style={{ color: theme.muted }}>{t("fusion.smart.managed")}</Text>
    {feed.cached ? <Text testID="smart-cached" style={{ color: theme.muted }}>{t("fusion.smart.cached", { time: feed.savedAt ? new Date(feed.savedAt).toLocaleString() : "" })}</Text> : null}
    {!feed.online ? <Text testID="smart-offline" style={{ color: theme.muted }}>{t("fusion.smart.offline")}</Text> : null}
    {feed.error ? <Text testID="smart-error" accessibilityRole="alert" style={{ color: theme.text }}>{t(feed.error, { defaultValue: feed.error })}</Text> : null}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
      <Text testID="smart-progress" style={{ color: theme.muted }}>{t("fusion.smart.progress", { loaded, total: feed.total })}</Text>
      <Pressable testID="smart-refresh" accessibilityRole="button" disabled={!feed.online || feed.loading} onPress={feed.refresh}><Text style={{ color: theme.brand }}>{t("fusion.smart.refresh")}</Text></Pressable>
      {feed.canMore ? <Pressable testID="smart-more" accessibilityRole="button" disabled={feed.moreLoading || feed.loading} onPress={feed.more}><Text style={{ color: theme.brand }}>{t("fusion.smart.more")}</Text></Pressable> : null}
      {feed.loading || feed.moreLoading ? <ActivityIndicator color={theme.brand} /> : null}
    </View>
  </View>;
}

export function SmartAlbumsScreen() {
  const feed = useSmartAlbums(), theme = useTheme(), { t } = useTranslation(), router = useRouter();
  const token = useAccessToken(), base = serverAddress(), { width } = useWindowDimensions();
  const headers = useMemo(() => mediaHeaders(token), [token]), size = Math.floor((width - 48) / 2);
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
    <Header title={t("fusion.smart.title")} />
    <Status feed={feed} loaded={feed.items.length} />
    <FlashList testID="smart-list" data={feed.items} numColumns={2} keyExtractor={item => String(item.id)}
      onEndReached={feed.more} onEndReachedThreshold={0.6}
      contentContainerStyle={{ padding: 12 }}
      ListEmptyComponent={!feed.loading && !feed.error ? <Text style={{ color: theme.muted, padding: 20 }}>{t(feed.cached || feed.online ? "fusion.smart.empty" : "fusion.smart.noCache")}</Text> : null}
      renderItem={({ item }) => <Pressable testID={`smart-album-${item.id}`} accessibilityRole="button" onPress={() => router.push(`/albums/smart/${item.id}`)} style={{ width: size, margin: 4, paddingBottom: 12 }}>
        <Image style={{ width: size, height: size, borderRadius: 10, backgroundColor: theme.card }} source={item.cover_photos[0] ? { uri: squareThumbnailUrl(base, item.cover_photos[0].image_hash), headers } : undefined} contentFit="cover" cachePolicy="disk" />
        <Text numberOfLines={2} style={{ color: theme.text, fontWeight: "600", marginTop: 6 }}>{item.title}</Text>
        <Text style={{ color: theme.muted, fontSize: 12 }}>{item.library_name} · {item.error ? t("fusion.smart.invalid") : t("explore.photoCount", { count: item.photo_count ?? 0 })}</Text>
        {item.error ? <Text style={{ color: theme.muted, fontSize: 12 }}>{item.error}</Text> : null}
      </Pressable>} />
  </SafeAreaView>;
}

function RuleLine({ rule }: { rule: FusionSmartRule }) {
  const { t } = useTranslation(), theme = useTheme();
  const value = rule.value_label ?? (typeof rule.value === "boolean" ? t(rule.value ? "fusion.smart.yes" : "fusion.smart.no") : typeof rule.value === "string" ? rule.value : JSON.stringify(rule.value));
  return <Text style={{ color: theme.text, fontSize: 13 }}>{t(`fusion.smart.fields.${rule.field}`, { defaultValue: rule.field })} · {t(`fusion.smart.operators.${rule.operator}`, { defaultValue: rule.operator })}{["empty", "not_empty"].includes(rule.operator) ? "" : ` · ${value}`}</Text>;
}

export function SmartPhotosScreen({ id }: { id: number }) {
  const feed = useSmartPhotos(id), theme = useTheme(), { t } = useTranslation(), router = useRouter();
  const token = useAccessToken(), base = serverAddress();
  const items = useMemo(() => feed.items.map(pigPhotoToItem), [feed.items]);
  const album = feed.page?.album;
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
    <Header title={album?.title ?? t("fusion.smart.title")} detail />
    <Status feed={feed} loaded={items.length} />
    <View style={{ flex: 1 }}><MirrorGrid testID="smart-photos" items={items} serverAddress={base} accessToken={token}
      onPressItem={item => router.push(photoRoute(item, items))} onEndReached={feed.more}
      ListHeaderComponent={album ? <View testID="smart-definition" style={{ padding: 16, gap: 6, backgroundColor: theme.card }}>
        <Text style={{ color: theme.muted }}>{album.library_name}{album.description ? ` · ${album.description}` : ""}</Text>
        <Text style={{ color: theme.text, fontWeight: "600" }}>{t(album.match === "all" ? "fusion.smart.all" : "fusion.smart.any")}</Text>
        {album.rules.map((rule, index) => <RuleLine key={index} rule={rule} />)}
      </View> : null}
      ListEmptyComponent={!feed.loading && !feed.error ? <Text style={{ color: theme.muted, padding: 20 }}>{t(feed.cached || feed.online ? "fusion.smart.noPhotos" : "fusion.smart.noCache")}</Text> : null} />
    </View>
  </SafeAreaView>;
}
