import { useRef, useCallback, useDeferredValue, useEffect, useMemo, useReducer, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Keyboard,
  Platform,
  Linking,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { SourceSwitch, useSource } from "./SourceSwitch";
import { MapGlyph } from "@/components/GalleryIcons";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { TimelineList } from "@/components/TimelineList";
import { ThemePicker } from "@/features/settings/ThemePicker";
import { useBrowse } from "@/features/layout/useBrowse";
import { LayoutPicker } from "@/features/layout/LayoutPicker";
import { useAuthStore } from "@/stores/auth";
import { useTheme } from "@/theme";
import { StudioArt } from "@/theme/StudioArt";
import { studioFor } from "@/theme/palettes";
import type { MediaAlbum } from "@/sync/device/types";
import { type DeviceItem, albumCover, matchLocal, readable, requestAccess, useDeviceGallery } from "./useDeviceGallery";
import { SendPhotos } from "@/features/sharing/SendPhotos";
import { emptySelection, isSelected, selectedItems, selectionReducer } from "@/features/selection/reducer";
import { DeviceMap } from "@/features/places/DeviceMap";
import { phoneTools, textRequest, SmartAlbums, VaultButton, usePhoneSearch, SearchReport, type Request } from "./PhoneSearch";
import { LocalViewer } from "./LocalViewer";

export type Page = "photos" | "albums" | "search" | "backup" | "profile";

function Action({
  label,
  onPress,
  id,
  primary = false,
}: {
  label: string;
  onPress: () => void;
  id: string;
  primary?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={id}
      accessibilityRole="button"
      onPress={onPress}
      android_ripple={{ color: primary ? "#ffffff30" : "#88888822" }}
      style={{
        minHeight: 44,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: primary ? 18 : 8,
        borderRadius: 14,
        backgroundColor: primary ? theme.brand : "transparent",
      }}
    >
      <Text style={{ fontWeight: "600", color: primary ? theme.onBrand : theme.brand }}>{label}</Text>
    </Pressable>
  );
}

export function AlbumCard({ album, select, strip }: { album: MediaAlbum; select: () => void; strip?: boolean }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const [uri, setUri] = useState<string | null>();
  useEffect(() => {
    let live = true;
    void albumCover(album.id)
      .then((value) => {
        if (live) setUri(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [album.id]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={album.title}
      testID={"local-album-" + album.id}
      onPress={select}
      style={{ width: strip ? 146 : "50%", paddingHorizontal: 8, paddingBottom: 22 }}
    >
      <View
        style={{
          aspectRatio: 1.35,
          backgroundColor: theme.card,
          borderRadius: 16,
          overflow: "hidden",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {uri ? (
          <Image
            source={{ uri }}
            cachePolicy="memory"
            style={{ width: "100%", height: "100%" }}
            contentFit="cover"
          />
        ) : (
          <Ionicons name="images-outline" size={36} color={theme.muted} />
        )}
      </View>
      <Text
        numberOfLines={1}
        style={{ color: theme.text, fontWeight: "600", fontSize: 16, marginTop: 8 }}
      >
        {album.title}
      </Text>
      <Text style={{ color: theme.muted, fontSize: 13 }}>
        {t("fusion.local.count", { total: album.assetCount })}
      </Text>
    </Pressable>
  );
}

export function DeviceBrowser({
  folders,
  searchPage,
  initialSearch,
  album,
  select,
  connected,
}: {
  folders: boolean;
  searchPage: boolean;
  initialSearch?: string;
  album?: MediaAlbum;
  select: (album?: MediaAlbum) => void;
  connected: boolean;
}) {
  const theme = useTheme();
  const { t } = useTranslation();
  const input = useRef<TextInput>(null);
  const [query, setQuery] = useState(initialSearch ?? "");
  const similar = useSource()?.similar;
  const [request, setRequest] = useState<Request | undefined>(() =>
    searchPage && similar ? { mode: "similar", query: similar } : phoneTools && initialSearch ? textRequest(initialSearch) : undefined);
  const [smartAlbum, setSmartAlbum] = useState(false);
  const showFolders = folders && !smartAlbum;
  const [showMap, setShowMap] = useState(false);
  const [mapIds, setMapIds] = useState<string[]>([]);
  const [expanded, setOpenSearch] = useState(false);
  const openSearch = searchPage || expanded;
  const needle = useDeferredValue(query.trim());
  const [selection, dispatch] = useReducer(selectionReducer, emptySelection);
  const clearSelection = useCallback(() => dispatch({ type: "clear" }), []);
  const [selected, setSelected] = useState<{ key: string; snapshot?: DeviceItem[] }>();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState(false);
  const closeSearch = useCallback(() => {
    setQuery("");
    setRequest(undefined);
    setSmartAlbum(false);
    setOpenSearch(false);
  }, []);
  const reset = useCallback(() => {
    setSelected(undefined);
    setMapIds([]);
    clearSelection();
  }, [clearSelection]);
  const { browse, change } = useBrowse("device");
  // Keep the picker mounted while its new cursor rechecks permission.
  const [changingOrder, setChangingOrder] = useState(false);
  const filtered = !folders && browse.filter !== "all";
  const gallery = useDeviceGallery(album?.id, showFolders, !!needle || !!request, reset,
    searchPage || smartAlbum ? undefined : browse, true, !!selected || selection.active || !!mapIds.length);
  const submit = (next?: Request) => {
    Keyboard.dismiss();
    if (!next) return;
    if (folders) setSmartAlbum(true);
    setOpenSearch(true);
    setQuery(next.mode === "ocr" ? "OCR:" + next.query : next.mode === "similar" ? "" : next.query);
    setRequest(next);
  };
  const state = usePhoneSearch(request, gallery.items, !gallery.busy && !gallery.more && readable(gallery.access));
  const items = useMemo(() => {
    const direct = matchLocal(gallery.items, needle);
    if (!request) return direct;
    if (request.mode !== "cn" && request.mode !== "en") return state.results;
    return Array.from(new Set([...direct, ...state.results]));
  }, [gallery.items, needle, request, state.results]);
  const viewerItems = selected?.snapshot ?? items;
  const start = selected ? viewerItems.findIndex((item) => item.key === selected.key) : -1;
  const granted = readable(gallery.access);
  const searchPending = state.running || (!!needle && (gallery.busy || gallery.more));
  useFocusEffect(
    useCallback(() => {
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        if (showMap && !folders) {
          setShowMap(false);
          setMapIds([]);
          return true;
        }
        if (selection.active) {
          clearSelection();
          return true;
        }
        if (expanded || query) {
          closeSearch();
          return true;
        }
        if (album) {
          select();
          return true;
        }
        return false;
      });
      return () => back.remove();
    }, [selection.active, clearSelection, setShowMap, setMapIds, expanded, query, album, select, closeSearch, showMap, folders]),
  );

  async function allow(settings: boolean) {
    if (asking) return;
    setAsking(true);
    setError(false);
    try {
      if (settings) await Linking.openSettings();
      else {
        await requestAccess();
        gallery.refresh();
      }
    } catch {
      setError(true);
    } finally {
      setAsking(false);
    }
  }
  const settings = gallery.access?.canAskAgain === false;
  const failure = (
    <View style={{ alignItems: "center", padding: 16 }}>
      <Text accessibilityRole="alert" style={{ color: theme.text }}>
        {t("fusion.local.failed")}
      </Text>
      <Action id="local-retry" label={t("fusion.local.retry")} onPress={gallery.refresh} />
    </View>
  );

  // Opening Android's file picker or the native map pauses this activity.
  // Keep the WebView alive while the gallery reader rechecks media access.
  const holdMap = showMap && !folders && gallery.busy && !gallery.items.length;
  if (!granted && !(changingOrder && gallery.busy) && !holdMap) {
    const switcher = searchPage ? <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 14 }}>
      <Text style={{ color: theme.text, fontSize: 22, fontWeight: "700" }}>{t("tabs.search")}</Text><SourceSwitch />
    </View> : null;
    if (gallery.busy || gallery.failed) return <>{switcher}{gallery.failed ? failure : <ActivityIndicator style={{ flex: 1 }} color={theme.brand} />}</>;
    return (<>
      {switcher}
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          alignItems: "center",
          padding: 26,
          gap: 16,
        }}
      >
        <View
          style={{
            paddingHorizontal: 22,
            paddingVertical: 8,
            borderRadius: 24,
            backgroundColor: theme.card,
          }}
        >
          <StudioArt studio={studioFor(theme) ?? "celadon"} width={160} />
        </View>
        <Text style={{ fontSize: 25, fontWeight: "700", color: theme.text }}>
          {t("fusion.local.welcome")}
        </Text>
        <Text
          style={{
            textAlign: "center",
            lineHeight: 23,
            fontSize: 16,
            color: theme.muted,
            maxWidth: 340,
          }}
        >
          {t(settings ? "fusion.local.denied" : "fusion.local.intro")}
        </Text>
        {asking ? (
          <ActivityIndicator color={theme.brand} />
        ) : (
          <Action
            primary
            id="local-allow"
            label={t(settings ? "fusion.local.settings" : "fusion.local.allow")}
            onPress={() => void allow(settings)}
          />
        )}
        {error ? (
          <Text accessibilityRole="alert" style={{ color: theme.text }}>
            {t("fusion.local.failed")}
          </Text>
        ) : null}
        <Text style={{ fontSize: 13, lineHeight: 20, textAlign: "center", color: theme.muted }}>
          {t(connected ? "fusion.local.linked" : "fusion.local.private")}
        </Text>
      </ScrollView></>
    );
  }
  if (showMap && !folders) {
    const ids = new Set(mapIds);
    const chosen = items.filter(item => ids.has(item.key));
    return <>
      <DeviceMap items={items} suspended={gallery.suspended || holdMap} loading={gallery.busy} more={gallery.more && !gallery.busy && !gallery.failed}
        next={gallery.next} onSelect={group => setMapIds(group.ids)}
        onClose={() => { setShowMap(false); setMapIds([]); }} />
      {chosen.length > 0 && <LocalViewer items={chosen} start={0} dismiss={() => setMapIds([])} loadMore={() => {}} />}
    </>;
  }
  const empty = (
    <View style={{ alignItems: "center", padding: 24, gap: 9 }}>
      {gallery.busy || searchPending ? (
        <ActivityIndicator color={theme.brand} />
      ) : gallery.failed ? null : (
        <>
          <Ionicons name={needle || request ? "search-outline" : "images-outline"} size={44} color={theme.muted} />
          <Text testID="local-empty" style={{ color: theme.text, fontWeight: "600", fontSize: 17 }}>
            {t(
              needle || request
                ? "fusion.local.noResult"
                : folders
                  ? "fusion.local.noAlbums"
                  : filtered ? "fusion.browse.empty" : "fusion.local.empty",
            )}
          </Text>
          {!needle && !request && !filtered ? (
            <Text style={{ color: theme.muted, textAlign: "center" }}>
              {t("fusion.local.emptyHelp")}
            </Text>
          ) : null}
          {filtered && !needle ? (
            <Action id="local-clear-filter" label={t("fusion.browse.reset")} onPress={() => change({ ...browse, filter: "all" })} />
          ) : <Action id="local-reload" label={t("fusion.local.refresh")} onPress={gallery.refresh} />}
        </>
      )}
    </View>
  );
  return (
    <View style={{ flex: 1 }}>
      {gallery.access?.accessPrivileges === "limited" ? (
        <View
          style={{
            paddingHorizontal: 16,
            flexDirection: "row",
            alignItems: "center",
            backgroundColor: theme.card,
          }}
        >
          <Text testID="local-limited" style={{ flex: 1, color: theme.muted }}>
            {t("fusion.local.limited")}
          </Text>
          <Action
            id="local-limited-settings"
            label={t("fusion.local.settings")}
            onPress={() => void allow(true)}
          />
        </View>
      ) : null}
      {gallery.failed ? failure : null}
      {folders && !smartAlbum && phoneTools && <>
        <VaultButton />
        <SmartAlbums select={submit} />
      </>}
      {showFolders ? (
        <FlatList
          data={gallery.albums}
          keyExtractor={(a) => a.id}
          numColumns={2}
          testID="local-folders"
          initialNumToRender={6}
          windowSize={3}
          contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 12 }}
          refreshing={gallery.busy}
          onRefresh={gallery.refresh}
          ListEmptyComponent={empty}
          renderItem={({ item }) => <AlbumCard album={item} select={() => select(item)} />}
        />
      ) : (
        <>
          <View
            style={{
              paddingHorizontal: 16,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              minHeight: 46,
            }}
          >
            {selection.active ? (
              <>
                <Action id="local-selection-cancel" onPress={clearSelection} label={t("selection.cancel")} />
                <Text testID="local-selection-count" numberOfLines={1}
                  style={{ color: theme.text, fontWeight: "600", flex: 1, textAlign: "center" }}>
                  {t("selection.selectedCount", { count: selectedItems(selection).length })}
                </Text>
                <SendPhotos items={selectedItems(selection)} />
              </>
            ) : openSearch ? (
              <>
                <TextInput
                  ref={input}
                  autoFocus={!searchPage}
                  value={query}
                  onChangeText={q => { setRequest(undefined); setQuery(q); }}
                  onSubmitEditing={() => { if (phoneTools) submit(textRequest(query)); }}
                  placeholder={t(phoneTools ? "fusion.phone.query" : "fusion.local.placeholder")}
                  placeholderTextColor={theme.muted}
                  testID="local-query"
                  autoCorrect={false}
                  returnKeyType="search"
                  style={{
                    flex: 1,
                    borderRadius: 12,
                    color: theme.text,
                    backgroundColor: theme.card,
                    paddingHorizontal: 14,
                    minHeight: 44,
                  }}
                />
                {searchPage && <SourceSwitch />}
                {phoneTools && !(connected && searchPage) && !!query.trim() && <Action id="phone-go" label={t("fusion.phone.go")} onPress={() => submit(textRequest(query))} />}
                <Action id="local-clear" label={t(searchPage ? "fusion.phone.back" : "fusion.local.close")} onPress={closeSearch} />
              </>
            ) : (
              <>
                {album ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => select()}
                    accessibilityLabel={t("fusion.local.back")}
                    testID="local-back"
                    style={{ minHeight: 44, minWidth: 38, justifyContent: "center" }}
                  >
                    <Ionicons name="arrow-back" size={23} color={theme.brand} />
                  </Pressable>
                ) : null}
                <View style={{ flex: 1 }}>
                  <Text
                    accessibilityRole="header"
                    numberOfLines={1}
                    style={{ color: theme.text, fontWeight: "600", fontSize: 16 }}
                  >
                    {album?.title ?? t("fusion.local.all")}
                  </Text>
                  <Text testID="local-total" style={{ color: theme.muted, fontSize: 12 }}>
                    {t("fusion.local.count", { total: gallery.total })}
                  </Text>
                </View>
                <Pressable
                  testID="local-search"
                  accessibilityRole="button"
                  accessibilityLabel={t("fusion.local.find")}
                  onPress={() => setOpenSearch(true)}
                  style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
                >
                  <Ionicons name="search-outline" size={22} color={theme.brand} />
                </Pressable>
                <LayoutPicker compact browse={browse} onChange={next => {
                  setChangingOrder(true);
                  change(next);
                }} deviceOnly />
                <Pressable testID="local-map" accessibilityRole="button" accessibilityLabel={t("fusion.views.map")}
                  onPress={() => setShowMap(true)}
                  style={{ width: 42, height: 44, alignItems: "center", justifyContent: "center" }}>
                  <MapGlyph color={theme.brand} />
                </Pressable>
              </>
            )}
          </View>
          {openSearch && !selection.active && phoneTools && !request &&
            <SmartAlbums select={submit} ocr={() => { setQuery("OCR:"); input.current?.focus(); }} />}
          {request && <SearchReport state={state} request={request} retry={() => setRequest({ ...request })} />}
          {openSearch && !state.running && !state.error ? (
            <Text
              style={{ color: theme.muted, paddingHorizontal: 16, paddingTop: 6 }}
              testID="local-matches"
            >
              {searchPending
                ? t("fusion.local.progress")
                : t("fusion.local.count", { total: needle || request ? items.length : gallery.total })}
            </Text>
          ) : null}
          <TimelineList
            deviceOnly
            grouped={!request}
            serverAddress=""
            accessToken={null}
            items={items}
            testID="local-grid"
            keepAnchor={!openSearch && !request}
            onRefresh={gallery.refresh}
            refreshing={gallery.busy && !items.length}
            onEndReached={gallery.next}
            keyboardShouldPersistTaps="handled"
            selectionActive={selection.active}
            isSelected={key => isSelected(selection, key)}
            onToggleDay={group => dispatch({ type: "toggleGroup", items: group })}
            onLongPressItem={Platform.OS !== "android" ? undefined : item => {
              Keyboard.dismiss();
              dispatch({ type: selection.active ? "toggle" : "enter", item });
            }}
            onPressItem={(item) => {
              if (openSearch) Keyboard.dismiss();
              if (selection.active) dispatch({ type: "toggle", item });
              else setSelected({ key: item.key, snapshot: request ? items : undefined });
            }}
            ListEmptyComponent={state.error ? null : empty}
          />
          {start >= 0 ? (
            <LocalViewer
              items={viewerItems}
              start={start}
              dismiss={() => setSelected(undefined)}
              similar={id => { setSelected(undefined); submit({ mode: "similar", query: id }); }}
              loadMore={gallery.next}
            />
          ) : null}
        </>
      )}
    </View>
  );
}

export function LocalGallery({ page = "photos", initialSearch }: { page?: Page; initialSearch?: string }) {
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useTheme();
  const connected = useAuthStore((s) => s.status === "authenticated" && s.userId !== null);
  const [album, select] = useState<MediaAlbum>();
  const connect = () => router.push("/login");
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: theme.background }}>
      {page !== "photos" && !(connected && page === "search") ? (
        <View style={{ flexDirection: "row", alignItems: "center", paddingRight: 14 }}>
        <Text
          testID="local-title"
          accessibilityRole="header"
          numberOfLines={1}
          adjustsFontSizeToFit
          style={{
            paddingHorizontal: 16,
            flexShrink: 1, marginTop: 6,
            paddingVertical: 7,
            color: theme.text,
            fontWeight: "700",
            fontSize: 25,
          }}
        >
          {t("tabs." + page)}
        </Text>
        {page === "albums" && !album && <SourceSwitch />}
        </View>
      ) : null}
      {page === "backup" ? (
        <View testID="offline-backup" style={{ alignItems: "center", padding: 32, gap: 14 }}>
          <Ionicons name="cloud-upload-outline" size={40} color={theme.brand} />
          <Text style={{ fontSize: 16, textAlign: "center", lineHeight: 24, color: theme.text }}>
            {t("fusion.phone.backup")}
          </Text>
          <Action id="open-profile" label={t("tabs.profile")} onPress={() => router.navigate("/profile")} />
        </View>
      ) : page === "profile" ? (
        <ScrollView contentContainerStyle={{ gap: 16, padding: 16 }}>
          <View style={{ gap: 12, borderRadius: 18, padding: 18, backgroundColor: theme.card }}>
            <Text style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}>Photo Fusion</Text>
            <Text style={{ color: theme.muted, lineHeight: 22 }}>
              {t(connected ? "fusion.local.linked" : "fusion.local.private")}
            </Text>
            {!connected ? (
              <Text style={{ color: theme.muted, lineHeight: 22 }}>{t("fusion.local.loginHelp")}</Text>
            ) : null}
            <Action primary id="local-account" onPress={connect} label={t("fusion.local.connect")} />
          </View>
          <Text style={{ color: theme.text, fontWeight: "700", fontSize: 17 }}>
            {t("fusion.local.theme")}
          </Text>
          <ThemePicker />
          <LanguageSwitcher />
          <Action
            label={t("fusion.local.settings")}
            id="local-permissions"
            onPress={() => void Linking.openSettings().catch(() => undefined)}
          />
          <Action
            label={t("fusion.loginHelp")}
            id="local-help"
            onPress={() => router.push("/welcome")}
          />
        </ScrollView>
      ) : (
        <DeviceBrowser
          key={page + "-" + (album?.id ?? "")}
          searchPage={page === "search"}
          initialSearch={initialSearch}
          folders={page === "albums" && !album}
          album={album}
          select={select}
          connected={connected}
        />
      )}
    </SafeAreaView>
  );
}
