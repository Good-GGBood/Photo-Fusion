import { useMemo } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { Image } from "expo-image";
import { mediaHeaders, squareThumbnailUrl, type SearchPhotosResult } from "@librephotos/api-client";
import { Icon } from "@/components/Icon";
import { MirrorGrid } from "@/components/MirrorGrid";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { useTheme } from "@/theme";
import { photoRoute } from "@/features/viewer/route";
import type { OfflineSearchResult } from "@/db/queries/search";
import type { pigPhotoToItem } from "@/lib/pigPhoto";
import { MirrorMatches } from "./SearchMirrorMatches";
import { ResultBanner, SectionLabel } from "./SearchPresentation";
import { SearchStatusNotice } from "./SearchStatusNotice";

export function OnlineResults({
  query,
  offline,
  items,
  isLoading,
  isError,
  onRetry,
  searchStatus,
  onRefresh,
  refreshing,
  canRefresh,
}: {
  query: string;
  offline: OfflineSearchResult;
  items: ReturnType<typeof pigPhotoToItem>[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  searchStatus?: SearchPhotosResult["fusionSearch"];
  onRefresh: () => void;
  refreshing: boolean;
  canRefresh: boolean;
}) {
  const { t } = useTranslation();
  const theme = useTheme();

  return (
    <View testID="search-results" style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingRight: 16 }}>
      <View style={{ flex: 1 }}><ResultBanner
        testID="search-banner-online"
        icon="search"
        color={theme.muted}
        title={t("search.resultsFor", { query })}
      /></View>
      <Pressable testID="search-refresh" accessibilityRole="button"
        accessibilityState={{ disabled: !canRefresh || refreshing, busy: refreshing }}
        disabled={!canRefresh || refreshing} onPress={onRefresh}
        style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8, opacity: canRefresh ? 1 : 0.5 }}>
        <Text style={{ color: theme.brand }}>{t(refreshing ? "fusion.searchRefresh.refreshing" : "fusion.searchRefresh.refresh")}</Text>
      </Pressable>
      </View>
      {isError && items.length > 0 ? <Text testID="search-refresh-error" accessibilityRole="alert"
        style={{ color: theme.text, paddingHorizontal: 16, paddingBottom: 8 }}>{t("fusion.searchRefresh.failed")}</Text> : null}
      <SearchStatusNotice status={searchStatus} />
      <MirrorMatches offline={offline} />
      <View style={{ flex: 1 }}>
        <SectionLabel title={t("search.sectionPhotos")} />
        <PhotoResults
          testID="search-server-grid"
          items={items}
          isLoading={isLoading}
          isError={isError}
          onRetry={onRetry}
          emptyMessage={t("search.noResults", { query })}
        />
      </View>
    </View>
  );
}

export function OfflineResults({ query, offline }: { query: string; offline: OfflineSearchResult }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const token = useAccessToken();
  const base = serverAddress();
  const headers = useMemo(() => mediaHeaders(token), [token]);
  const empty = offline.photos.length + offline.people.length + offline.albums.length === 0;

  return (
    <View testID="search-offline" style={{ flex: 1 }}>
      <ResultBanner
        testID="search-banner-offline"
        icon="offline"
        color={theme.brand}
        title={t("search.offlineResults")}
        subtitle={t("search.offlineNote")}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        {empty ? (
          <View testID="search-offline-empty" style={{ padding: 32, alignItems: "center", gap: 6 }}>
            <Icon name="search" size={32} color={theme.muted} />
            <Text style={{ color: theme.muted, textAlign: "center" }}>{t("search.noResults", { query })}</Text>
          </View>
        ) : null}

        <MirrorMatches offline={offline} capHeight={false} />

        {offline.photos.length > 0 ? (
          <View>
            <SectionLabel title={t("search.sectionPhotos")} count={offline.photos.length} />
            <View
              testID="search-offline-grid"
              style={{ flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 14, gap: 4 }}
            >
              {offline.photos.map(p => (
                <Pressable
                  key={p.id}
                  testID={`search-offline-photo-${p.image_hash}`}
                  accessibilityRole="imagebutton"
                  onPress={() => router.push(photoRoute({ key:p.id,photoId:p.id,imageHash:p.image_hash,type:p.type },offline.photos.map(row=>({key:row.id,photoId:row.id,imageHash:row.image_hash,type:row.type}))))}
                >
                  <Image
                    style={{ width: 110, height: 110, borderRadius: 6, backgroundColor: theme.card }}
                    source={{ uri: squareThumbnailUrl(base, p.image_hash), headers }}
                    contentFit="cover"
                    cachePolicy="disk"
                  />
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

/** The server-backed photo grid plus its loading / error / empty states. */
function PhotoResults({
  items,
  isLoading,
  isError,
  onRetry,
  emptyMessage,
  testID,
}: {
  items: ReturnType<typeof pigPhotoToItem>[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  emptyMessage: string;
  testID: string;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const token = useAccessToken();
  const base = serverAddress();

  if (isLoading && items.length === 0) {
    return (
      <View testID={`${testID}-loading`} style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 8 }}>
        <ActivityIndicator color={theme.brand} />
        <Text style={{ color: theme.muted, fontSize: 13 }}>{t("search.searching")}</Text>
      </View>
    );
  }

  if (isError && items.length === 0) {
    return (
      <View
        testID={`${testID}-error`}
        style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 10 }}
      >
        <Text style={{ color: theme.muted, textAlign: "center" }}>{t("search.error")}</Text>
        <Pressable
          testID={`${testID}-retry`}
          accessibilityRole="button"
          accessibilityLabel={t("common.retry")}
          onPress={onRetry}
          style={{
            minHeight: 44,
            justifyContent: "center",
            paddingHorizontal: 20,
            borderRadius: 22,
            backgroundColor: theme.card,
            borderWidth: 1,
            borderColor: theme.border,
          }}
        >
          <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("common.retry")}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <MirrorGrid
      testID={testID}
      items={items}
      serverAddress={base}
      accessToken={token}
      onPressItem={item => item.imageHash && router.push(photoRoute(item,items))}
      ListEmptyComponent={
        <View testID={`${testID}-empty`} style={{ padding: 32, alignItems: "center", gap: 6 }}>
          <Icon name="search" size={32} color={theme.muted} />
          <Text style={{ color: theme.muted, textAlign: "center" }}>{emptyMessage}</Text>
        </View>
      }
    />
  );
}

