import { SourceSwitch, useSource } from "@/features/local/SourceSwitch";
import { CombinedResults } from "./CombinedResults";
import { useEffect, useMemo, useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { endpoints, photoGridKeys, searchPhotosQueryOptions, useApiClient, useUserSelfDetailsQuery } from "@librephotos/api-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/stores/auth";
import { SearchField } from "@/components/SearchField";
import { useDb, useReactiveQuery } from "@/db/provider";
import { pigPhotoToItem } from "@/lib/pigPhoto";
import { clearRecentSearches, getRecentSearches, offlineSearch, pushRecentSearch } from "@/db/queries/search";
import { isNetworkInterruption } from "@/sync/network-requests";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useTheme } from "@/theme";
import { SearchIntro } from "./SearchIntro";
import { OnlineResults, OfflineResults } from "./SearchResults";

/** Debounce a changing value by `delayMs`. */
function useDebounced<T>(value: T, delayMs: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return [debounced, setDebounced] as const;
}

/** A phone-only search has a separate editor and never mounts this server query. */
export function SearchScreen({ onPhone }: { onPhone?: (term: string) => void } = {}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const scope = useSource()?.scope;
  const db = useDb();
  const isOnline = useOnlineStatus(false);
  const userId = useAuthStore(s => s.userId);
  const user = useUserSelfDetailsQuery(isOnline ? userId ?? undefined : undefined);
  const api = useApiClient();
  const queryClient = useQueryClient();
  const [changingMode,setChangingMode] = useState(false);
  const [modeError,setModeError] = useState(false);
  const semantic = !!user.data?.semantic_search_topk;

  const [text, setText] = useState("");
  const [expandedOptions, setExpandedOptions] = useState(false);
  const showDetails = !text.trim() || expandedOptions;
  const [query, flushQuery] = useDebounced(text.trim(), 300);

  const recent = useReactiveQuery(d => getRecentSearches(d), []);
  const offline = useReactiveQuery(d => offlineSearch(d, query), [query]);

  const searchOptions = searchPhotosQueryOptions(api, query, semantic);
  // Network connectivity alone doesn't mean the paired computer is reachable.
  // A transport failure pauses automatic queries across edits until a deliberate
  // retry or a new network connection. HTTP errors only affect that query.
  const [paused, setPaused] = useState(false);
  const profileUnavailable = !user.data && isNetworkInterruption(user.error);
  const server = useQuery({
    ...searchOptions,
    enabled: isOnline && !paused && !profileUnavailable && !user.isLoading && searchOptions.enabled,
    retry: false,
  });
  const transportError = isNetworkInterruption(server.error);
  if (paused && !isOnline) setPaused(false);
  if (!paused && isOnline && transportError && !server.isFetching) setPaused(true);
  const busy = server.isFetching || user.isLoading || (profileUnavailable && user.isFetching);
  const [slow] = useDebounced(busy && !!query, 1500);
  const unreachable = paused || profileUnavailable || transportError;
  const failed = isOnline && !busy && (unreachable || server.isError);

  async function changeMode(enabled: boolean) {
    if (!userId || changingMode || !isOnline) return;
    setChangingMode(true);setModeError(false);
    try {
      const searches = {queryKey:photoGridKeys.kind("search")};
      await queryClient.cancelQueries(searches);
      await endpoints.updateUserPartial(api,userId,{semantic_search_topk:enabled ? 100 : 0});
      await queryClient.invalidateQueries({...searches,refetchType:"none"});
      await user.refetch();
      await queryClient.refetchQueries({...searches,type:"active"});
    } catch { setModeError(true); }
    finally { setChangingMode(false); }
  }

  async function changeSimilarity(value: number | null) {
    if (!userId || changingMode || !isOnline || user.data?.fusion_search_min_similarity === value) return;
    setChangingMode(true);setModeError(false);
    try {
      const searches = {queryKey:photoGridKeys.kind("search")};
      await queryClient.cancelQueries(searches);
      await endpoints.updateUserPartial(api,userId,{fusion_search_min_similarity:value});
      await queryClient.invalidateQueries({...searches,refetchType:"none"});
      await user.refetch();
      await queryClient.refetchQueries({...searches,type:"active"});
    } catch { setModeError(true); }
    finally { setChangingMode(false); }
  }

  // Remember a term once it yields something (either surface).
  useEffect(() => {
    if (!query) return;
    const hasServer = isOnline && (server.data?.photosFlat.length ?? 0) > 0;
    const hasOffline = offline.photos.length + offline.people.length + offline.albums.length > 0;
    if (hasServer || hasOffline) pushRecentSearch(db, query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, server.data, isOnline]);

  const serverItems = useMemo(() => (server.data?.photosFlat ?? []).map(pigPhotoToItem), [server.data]);
  function refreshSearch(reconnect = false) {
    const term = text.trim();
    if (!term) return;
    pushRecentSearch(db, term);
    if (!isOnline || changingMode || (term === query && busy)) return;
    if (paused || profileUnavailable) {
      if (!reconnect) { flushQuery(term); return; }
      setPaused(false);
      if (profileUnavailable) void user.refetch();
    } else if (term === query) {
      void server.refetch();
      return;
    }
    // Mark a cached destination stale before flushing debounce. This is
    // synchronous and never schedules an old account/term after an await.
    void queryClient.invalidateQueries({
      queryKey: searchPhotosQueryOptions(api, term, semantic).queryKey,
      exact: true, refetchType: "none",
    });
    flushQuery(term);
  }

  const term = text.trim();
  // Keep the phone action available during a slow search or reconnect. A
  // pending request is neither a failed search nor an empty server result.
  const waiting = isOnline && busy && slow && !serverItems.length;
  const recovery = (failed || waiting) && term ? {
    waiting,
    unreachable,
    onRetry: () => { Keyboard.dismiss(); refreshSearch(true); },
    onPhone: onPhone ? () => { Keyboard.dismiss(); onPhone(term); } : undefined,
  } : undefined;
  const compact = !!term && (!isOnline || !!recovery);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10, gap: 10 }}>
        {!scope && !compact && <Text style={{ fontSize: 24, fontWeight: "700", color: theme.text }}>{t("search.title")}</Text>}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <View style={{ flex: 1 }}>
        <SearchField
          value={text}
          onChangeText={setText}
          onSubmit={() => refreshSearch()}
          placeholder={t("search.placeholder")}
          clearAccessibilityLabel={t("search.clearField")}
        />
        </View>
        <SourceSwitch />
        </View>
        {!compact && <>
          <View style={{ flexDirection:"row",gap:8,alignItems:"center" }}>
            {([false,true] as const).map(value=><Pressable key={String(value)} testID={value ? "search-mode-ai" : "search-mode-text"} accessibilityRole="button" accessibilityState={{selected:semantic===value,disabled:changingMode||!isOnline||!user.data}} disabled={changingMode||!isOnline||!user.data} onPress={()=>void changeMode(value)} style={{paddingHorizontal:14,paddingVertical:8,borderRadius:10,backgroundColor:semantic===value?theme.brand:theme.card}}><Text style={{color:semantic===value?"#fff":theme.text}}>{t(value?"search.aiMode":"search.textMode")}</Text></Pressable>)}
            {semantic && user.data?.fusion_search_min_similarity !== undefined && text.trim() ? <Pressable testID="search-options-toggle" accessibilityRole="button"
              accessibilityLabel={t("search.similarityLabel")}
              accessibilityState={{expanded:expandedOptions}}
              onPress={()=>setExpandedOptions(value=>!value)}
              style={{flex:1,minHeight:44,justifyContent:"center",alignItems:"flex-end",paddingHorizontal:8}}>
              <Text style={{color:theme.brand}}>{t(expandedOptions?"common.showLess":"search.similarityLabel")}</Text>
            </Pressable> : null}
          </View>
          {showDetails ? <Text style={{color:theme.muted,fontSize:12}}>{t(semantic?"search.aiHint":"search.textHint")}</Text> : null}
          {showDetails && semantic && user.data?.fusion_search_min_similarity !== undefined ? <View>
            <Text style={{color:theme.muted,fontSize:12}}>{t("search.similarityLabel")}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{gap:8,paddingTop:6}}>
              {([null,0.255,0.26,0.29,0.32] as const).map((value,index) => <Pressable key={String(value)}
                testID={`search-similarity-${index}`} accessibilityRole="button"
                accessibilityState={{selected:user.data?.fusion_search_min_similarity===value,disabled:changingMode||!isOnline}}
                disabled={changingMode||!isOnline} onPress={()=>void changeSimilarity(value)}
                style={{paddingHorizontal:12,paddingVertical:7,borderRadius:10,backgroundColor:user.data?.fusion_search_min_similarity===value?theme.brand:theme.card}}>
                <Text style={{color:user.data?.fusion_search_min_similarity===value?"#fff":theme.text}}>{t(["search.similarityOff","search.similarityBroad","search.similarityStandard","search.similarityFocused","search.similarityStrict"][index])}</Text>
              </Pressable>)}
            </ScrollView>
            <Text style={{color:theme.muted,fontSize:12,paddingTop:4}}>{t("search.similarityHint")}</Text>
          </View> : null}
          {modeError ? <Text style={{color:theme.text}}>{t("search.modeError")}</Text> : null}
        </>}
      </View>

      {query.length === 0 ? (
        <SearchIntro recent={recent} onPick={setText} onClear={() => clearRecentSearches(db)} />
      ) : scope === "both" ? (
        <CombinedResults query={query} offline={offline} items={serverItems}
          cachedOnly={!isOnline || (!!recovery && !serverItems.length)}
          isLoading={server.isLoading || busy} recovery={recovery}
          searchStatus={server.isSuccess && text.trim() === query ? server.data.fusionSearch : undefined}
          onRefresh={() => refreshSearch()} refreshing={busy && text.trim() === query}
          canRefresh={Boolean(text.trim()) && !changingMode} />
      ) : isOnline && (!recovery || serverItems.length > 0) ? (
        <OnlineResults
          query={query}
          offline={offline}
          items={serverItems}
          isLoading={server.isLoading || busy}
          recovery={recovery}
          searchStatus={server.isSuccess && !server.isFetching && !server.isPlaceholderData && !changingMode && text.trim() === query ? server.data.fusionSearch : undefined}
          onRefresh={() => refreshSearch()}
          refreshing={busy && text.trim() === query}
          canRefresh={Boolean(text.trim()) && !changingMode}
        />
      ) : (
        <OfflineResults query={query} offline={offline} recovery={recovery} />
      )}
    </SafeAreaView>
  );
}

