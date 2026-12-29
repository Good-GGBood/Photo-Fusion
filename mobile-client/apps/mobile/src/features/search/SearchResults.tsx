import { useEffect, useState } from "react";
import { useDb } from "@/db/provider";
import { getThumb } from "@/sync/thumbs";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { Image } from "expo-image";
import { squareThumbnailUrl, type SearchPhotosResult } from "@librephotos/api-client";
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

type Recovery = {
  waiting: boolean;
  unreachable: boolean;
  onRetry: () => void;
  onPhone?: () => void;
  previous?: boolean;
};

// Keep the actions ahead of every category and in the same scroll area as the
// results. On a short display the keyboard can leave less than one row.
function SearchRecovery({ waiting, unreachable, onRetry, onPhone, previous }: Recovery) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View testID={waiting ? "search-waiting" : previous ? "search-refresh-error" : "search-server-grid-error"}
      style={{ marginHorizontal: 16, marginBottom: 12, padding: 14, borderRadius: 16, backgroundColor: theme.card, gap: 6 }}>
      {waiting ? (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
          <ActivityIndicator color={theme.brand} />
          <Text style={{ flexShrink: 1, color: theme.text, fontSize: 16 }}>{t("fusion.searchRefresh.waiting")}</Text>
        </View>
      ) : <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ gap: 5 }}>
        <Text style={{ color: theme.text, fontWeight: "700", fontSize: 16 }}>
          {t(unreachable ? "fusion.searchRefresh.unreachable" : "fusion.searchRefresh.error")}
        </Text>
        <Text style={{ color: theme.text, fontSize: 14 }}>
          {t(previous ? "fusion.searchRefresh.failed" : unreachable ? "fusion.searchRefresh.check" : "fusion.searchRefresh.tryLater")}
        </Text>
      </View>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 4 }}>
        {!waiting && <Pressable testID={previous ? "search-refresh" : "search-server-grid-retry"} accessibilityRole="button"
          onPress={onRetry} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 12, backgroundColor: theme.brand }}>
          <Text style={{ color: theme.onBrand, fontWeight: "600" }}>
            {t(unreachable ? "fusion.searchRefresh.reconnect" : "common.retry")}
          </Text>
        </Pressable>}
        {onPhone ? <Pressable testID="search-on-phone" accessibilityRole="button" onPress={onPhone}
          style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 10 }}>
          <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("fusion.searchRefresh.phone")}</Text>
        </Pressable> : null}
      </View>
    </View>
  );
}

export function OnlineResults({
  query, offline, items, isLoading, recovery, searchStatus, onRefresh, refreshing, canRefresh, phoneReport, cachedOnly,
}: {
  phoneReport?: React.ReactNode;
  cachedOnly?: boolean;
  query: string;
  offline: OfflineSearchResult;
  items: ReturnType<typeof pigPhotoToItem>[];
  isLoading: boolean;
  recovery?: Recovery;
  searchStatus?: SearchPhotosResult["fusionSearch"];
  onRefresh: () => void;
  refreshing: boolean;
  canRefresh: boolean;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const token = useAccessToken();
  const base = serverAddress();
  const header = (
    <>
      {recovery ? <SearchRecovery {...recovery} previous={!cachedOnly} /> : cachedOnly ? (
        <ResultBanner testID="search-banner-offline" icon="offline" color={theme.brand}
          title={t("search.offlineResults")} subtitle={t("fusion.searchRefresh.synced")} />
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", paddingRight: 16 }}>
          <View style={{ flex: 1 }}>
            <ResultBanner testID="search-banner-online" icon="search" color={theme.muted}
              title={t("search.resultsFor", { query })} />
          </View>
          <Pressable testID="search-refresh" accessibilityRole="button"
            accessibilityState={{ disabled: !canRefresh || refreshing, busy: refreshing }}
            disabled={!canRefresh || refreshing} onPress={onRefresh}
            style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8, opacity: canRefresh ? 1 : 0.5 }}>
            <Text style={{ color: theme.brand }}>
              {t(refreshing ? "fusion.searchRefresh.refreshing" : "fusion.searchRefresh.refresh")}
            </Text>
          </Pressable>
        </View>
      )}
      {phoneReport}
      <SearchStatusNotice status={searchStatus} />
      <MirrorMatches offline={offline} cacheOnly={cachedOnly || recovery?.unreachable} />
      <SectionLabel title={t("search.sectionPhotos")} />
    </>
  );
  return (
    <View testID="search-results" style={{ flex: 1 }}>
      <MirrorGrid
        key={recovery ? "previous" : "results"}
        testID="search-server-grid"
        items={items}
        serverAddress={base}
        accessToken={cachedOnly || recovery?.unreachable ? null : token}
        onPressItem={item => (item.imageHash || item.localUri) && router.push(photoRoute(item, items))}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        ListEmptyComponent={isLoading ? (
          <View testID="search-server-grid-loading" style={{ padding: 16, alignItems: "center", gap: 8 }}>
            <ActivityIndicator color={theme.brand} />
            <Text style={{ color: theme.muted }}>{t("search.searching")}</Text>
          </View>
        ) : (
          <View testID="search-server-grid-empty" style={{ padding: 16, alignItems: "center", gap: 6 }}>
            <Icon name="search" size={32} color={theme.muted} />
            <Text style={{ color: theme.muted, textAlign: "center" }}>{t("search.noResults", { query })}</Text>
          </View>
        )}
      />
    </View>
  );
}

// Reading the local mirror must not generate a new wave of image requests.
function CachedPhoto({ id, hash }: { id: string; hash: string }) {
  const db = useDb();
  const theme = useTheme();
  const local = getThumb(db, id)?.file_path;
  const [cached, setCached] = useState<string>();
  useEffect(() => {
    if (local) return;
    let live = true;
    async function lookup() {
      const path = await Image.getCachePathAsync(squareThumbnailUrl(serverAddress(), hash));
      if (live && path) setCached(path.startsWith("/") ? "file://" + path : path);
    }
    void lookup().catch(() => undefined);
    return () => { live = false; };
  }, [hash, local]);
  const uri = local ?? cached;
  return <Image style={{ width: 110, height: 110, borderRadius: 6, backgroundColor: theme.card }}
    source={uri ? { uri } : undefined} contentFit="cover" />;
}

export function OfflineResults({ query, offline, recovery }: {
  query: string; offline: OfflineSearchResult; recovery?: Recovery;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const empty = offline.photos.length + offline.people.length + offline.albums.length === 0;
  return (
    <View testID="search-offline" style={{ flex: 1 }}>
      <ScrollView key={recovery ? "failed" : "offline"} testID="search-recovery-scroll"
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingBottom: 24 }}>
        {recovery ? <SearchRecovery {...recovery} /> : null}
        <ResultBanner
          testID="search-banner-offline"
          icon="offline"
          color={theme.brand}
          title={t("search.offlineResults")}
          subtitle={t("fusion.searchRefresh.synced")}
        />
        {empty && !recovery?.waiting ? (
          <View testID="search-offline-empty" style={{ padding: 32, alignItems: "center", gap: 6 }}>
            <Icon name="search" size={32} color={theme.muted} />
            <Text style={{ color: theme.muted, textAlign: "center" }}>{recovery ? t("fusion.searchRefresh.empty") : t("search.noResults", { query })}</Text>
          </View>
        ) : null}

        <MirrorMatches offline={offline} cacheOnly />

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
                  <CachedPhoto key={p.image_hash} id={p.id} hash={p.image_hash} />
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
