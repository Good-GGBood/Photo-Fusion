import { useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, endpoints, fusionSharingKeys, useApiClient, type FusionShare } from "@librephotos/api-client";
import { serverAddress } from "@/lib/apiClient";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toasts";
import { useTheme } from "@/theme";
import { ShareSheet } from "./ShareSheet";
import { SharedGallery } from "./SharedGallery";

export function SharingScreen() {
  const userId = useAuthStore(state => state.userId), server = useSettingsStore(state => state.serverUrl);
  return <SharingHub key={`${server}:${userId}`} connection={`${server}:${userId}`} />;
}
function SharingHub({ connection }: { connection: string }) {
  const { t } = useTranslation(), theme = useTheme(), client = useApiClient(), cache = useQueryClient(), online = useOnlineStatus(), toast = useToastStore(state => state.push);
  const [tab, setTab] = useState<"by_me" | "with_me">("by_me"), [cursor, setCursor] = useState<string | null>(null), [history, setHistory] = useState<(string | null)[]>([]);
  const [viewing, setViewing] = useState<FusionShare | null>(null), [editing, setEditing] = useState<FusionShare | null>(null), [busy, setBusy] = useState(false);
  const attempts = useRef(new Map<string, string>());
  const query = useQuery({ queryKey: fusionSharingKeys.list(connection, tab, cursor), queryFn: ({ signal }) => endpoints.fetchFusionShares(client, tab, cursor, signal), enabled: online, retry: false, gcTime: 0 });
  const rights = useQuery({ queryKey: fusionSharingKeys.capabilities(connection), queryFn: () => endpoints.fetchFusionSharingCapabilities(client), enabled: online, retry: false });
  const refresh = () => { setCursor(null); setHistory([]); void cache.invalidateQueries({ queryKey: fusionSharingKeys.all }); };
  const report = (error: unknown) => toast({ level: "error", message: error instanceof ApiError ? error.serverMessage ?? t("fusion.sharing.failed") : t("fusion.sharing.failed") });
  const copy = async (share: FusionShare) => { if (!share.path) return; try { await Clipboard.setStringAsync(serverAddress() + share.path); toast({ level: "info", message: t("sharing.linkCopied") }); } catch (error) { report(error); } };
  const change = async (share: FusionShare, action: "revoke" | "rotate") => {
    if (busy || !online) return;
    const key = `${share.id}:${share.revision}:${action}`;
    let operation = attempts.current.get(key);
    if (!operation) { operation = `share:${Date.now()}:${Math.random().toString(36).slice(2)}:${action}`; attempts.current.set(key, operation); }
    setBusy(true);
    try { await endpoints.changeFusionShare(client, share.id, { revision: share.revision, action, operation_id: operation }); refresh(); } catch (error) { report(error); } finally { setBusy(false); }
  };
  const confirm = (share: FusionShare, action: "revoke" | "rotate") => Alert.alert(t(action === "revoke" ? "fusion.sharing.revokeTitle" : "fusion.sharing.rotateTitle"), t(action === "revoke" ? "fusion.sharing.revokeNote" : "fusion.sharing.rotateNote"), [{ text: t("common.cancel"), style: "cancel" }, { text: t(action === "revoke" ? "fusion.sharing.revoke" : "fusion.sharing.rotate"), style: action === "revoke" ? "destructive" : "default", onPress: () => void change(share, action) }]);
  const retry = async (share: FusionShare) => { setBusy(true); try { await endpoints.retryFusionShareMedia(client, share.id); refresh(); } catch (error) { report(error); } finally { setBusy(false); } };
  const page = (next: boolean) => {
    if (next && query.data?.next_cursor) { setHistory(current => [...current, cursor]); setCursor(query.data.next_cursor); }
    else if (!next && history.length) { setCursor(history[history.length - 1] ?? null); setHistory(current => current.slice(0, -1)); }
  };
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
    <View style={{ padding: 16, gap: 12 }}>
      <Text style={{ color: theme.text, fontSize: 24, fontWeight: "700" }}>{t("sharing.title")}</Text>
      <Text style={{ color: theme.muted }}>{t("fusion.sharing.nativeNote")}</Text>
      <View style={{ flexDirection: "row", gap: 24 }}>{(["by_me", "with_me"] as const).map(value => <Pressable key={value} testID={`sharing-tab-${value === "by_me" ? "byMe" : "withMe"}`} onPress={() => { setTab(value); setCursor(null); setHistory([]); }}><Text style={{ color: tab === value ? theme.brand : theme.muted, fontWeight: "600" }}>{t(value === "by_me" ? "sharing.byMe" : "sharing.withMe")}</Text></Pressable>)}</View>
      {!online ? <Text testID="sharing-offline" style={{ color: theme.text }}>{t("fusion.sharing.offline")}</Text> : null}
      {query.isError ? <Text testID="sharing-error" accessibilityRole="alert" style={{ color: theme.text }}>{t("fusion.sharing.failed")}</Text> : null}
      {rights.data?.can_create === false && tab === "by_me" ? <Text style={{ color: theme.muted }}>{t("fusion.sharing.denied")}</Text> : null}
      <View style={{ flexDirection: "row", gap: 20 }}><Pressable testID="sharing-refresh" disabled={!online || busy} onPress={refresh}><Text style={{ color: theme.brand }}>{t("fusion.sharing.refresh")}</Text></Pressable><Pressable disabled={!history.length || query.isFetching} onPress={() => page(false)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.previous")}</Text></Pressable><Text style={{ color: theme.muted }}>{t("fusion.sharing.page", { page: history.length + 1 })}</Text><Pressable disabled={!query.data?.next_cursor || query.isFetching} onPress={() => page(true)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.next")}</Text></Pressable></View>
      {query.isFetching || busy ? <ActivityIndicator color={theme.brand} /> : null}
    </View>
    <FlatList testID="sharing-grid" data={online && !query.isError ? query.data?.results ?? [] : []} keyExtractor={share => share.id}
      ListEmptyComponent={!query.isFetching && !query.isError && online ? <Text style={{ color: theme.muted, padding: 24 }}>{t("fusion.sharing.empty")}</Text> : null}
      renderItem={({ item }) => <View testID={`native-share-${item.id}`} style={{ marginHorizontal: 16, marginBottom: 12, padding: 16, borderRadius: 12, backgroundColor: theme.card, gap: 10 }}>
        <Text style={{ color: theme.text, fontSize: 18, fontWeight: "600" }}>{item.title}</Text>
        <Text style={{ color: theme.muted }}>{t(`fusion.sharing.${item.status}`)} · {t("fusion.sharing.count", { count: item.photo_count })} · {t(item.dynamic ? "fusion.sharing.dynamic" : "fusion.sharing.selected")}</Text>
        <Text style={{ color: theme.muted }}>{item.mode === "account" ? item.recipient?.username : t("fusion.sharing.link")}{item.expires_at ? ` · ${new Date(item.expires_at).toLocaleString()}` : ` · ${t("fusion.sharing.expiry_never")}`}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 18 }}>
          {item.status === "active" ? <Pressable testID={`share-open-${item.id}`} onPress={() => setViewing(item)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.open")}</Text></Pressable> : null}
          {item.path ? <Pressable testID={`share-copy-${item.id}`} onPress={() => void copy(item)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.copy")}</Text></Pressable> : null}
          {tab === "by_me" ? <>
            {rights.data?.can_create ? <><Pressable disabled={busy} onPress={() => setEditing(item)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.edit")}</Text></Pressable><Pressable testID={`share-rotate-${item.id}`} disabled={busy} onPress={() => confirm(item, "rotate")}><Text style={{ color: theme.brand }}>{t("fusion.sharing.rotate")}</Text></Pressable></> : null}
            {item.status !== "revoked" ? <Pressable testID={`share-revoke-${item.id}`} disabled={busy} onPress={() => confirm(item, "revoke")}><Text style={{ color: theme.brand }}>{t("fusion.sharing.revoke")}</Text></Pressable> : null}
            {rights.data?.can_create && item.status === "active" ? <Pressable disabled={busy} onPress={() => void retry(item)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.retryMedia")}</Text></Pressable> : null}
          </> : null}
        </View>
      </View>} />
    {editing ? <ShareSheet visible existing={editing} onClose={() => { setEditing(null); refresh(); }} onSaved={refresh} /> : null}
    {viewing && online ? <SharedGallery id={viewing.id} connection={connection} path={viewing.path} onClose={() => { setViewing(null); refresh(); }} /> : null}
  </SafeAreaView>;
}
