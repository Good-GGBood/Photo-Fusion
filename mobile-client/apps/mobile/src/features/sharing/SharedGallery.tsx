import { useState } from "react";
import { ActivityIndicator, FlatList, Modal, Pressable, Text, useWindowDimensions, View } from "react-native";
import { Image } from "expo-image";
import { SafeAreaView } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { endpoints, fusionSharingKeys, useApiClient } from "@librephotos/api-client";
import { useAccessToken } from "@/hooks/use-access-token";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { serverAddress } from "@/lib/apiClient";
import { useTheme } from "@/theme";
import { SharedPhotoViewer } from "./SharedPhotoViewer";

const POLL_SHARE_VISIBILITY_MS = 15000;
export function SharedGallery({ id, connection, path, onClose }: { id: string; connection: string; path: string | null; onClose: () => void }) {
  const client = useApiClient(), theme = useTheme(), { t } = useTranslation(), online = useOnlineStatus(), base = serverAddress(), width = useWindowDimensions().width;
  const [cursor, setCursor] = useState<string | null>(null), [history, setHistory] = useState<(string | null)[]>([]), [selectedId, setSelectedId] = useState<string | null>(null);
  const query = useQuery({ queryKey: fusionSharingKeys.photos(connection, id, cursor), queryFn: ({ signal }) => endpoints.fetchFusionSharedPhotos(client, id, cursor, signal), enabled: online, retry: false, gcTime: 0, staleTime: 0, refetchInterval: online ? POLL_SHARE_VISIBILITY_MS : false });
  const token = useAccessToken(query.dataUpdatedAt);
  const photos = online && !query.isError ? query.data?.results ?? [] : [];
  const index = photos.findIndex(photo => photo.id === selectedId);
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const page = (next: boolean) => {
    setSelectedId(null);
    if (next && query.data?.next_cursor) { setHistory(current => [...current, cursor]); setCursor(query.data.next_cursor); }
    else if (!next && history.length) { setCursor(history[history.length - 1] ?? null); setHistory(current => current.slice(0, -1)); }
  };
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top", "bottom"]}>
      <View style={{ padding: 16, gap: 10 }}>
        <Pressable testID="shared-gallery-back" onPress={onClose}><Text style={{ color: theme.brand }}>{t("fusion.sharing.back")}</Text></Pressable>
        <Text testID="shared-gallery-title" style={{ color: theme.text, fontSize: 22, fontWeight: "700" }}>{query.data?.share.title ?? t("sharing.title")}</Text>
        <Text style={{ color: theme.muted }}>{t("fusion.sharing.readonly")}</Text>
        {!online ? <Text style={{ color: theme.text }}>{t("fusion.sharing.offline")}</Text> : null}
        {query.isError ? <Text testID="shared-gallery-error" accessibilityRole="alert" style={{ color: theme.text }}>{t("fusion.sharing.failed")}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 20 }}>
          <Pressable disabled={!online || query.isFetching} onPress={() => { setCursor(null); setHistory([]); setSelectedId(null); void query.refetch(); }}><Text style={{ color: theme.brand }}>{t("fusion.sharing.refresh")}</Text></Pressable>
          <Pressable testID="shared-gallery-previous" disabled={!history.length || query.isFetching} onPress={() => page(false)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.previous")}</Text></Pressable>
          <Text style={{ color: theme.muted }}>{t("fusion.sharing.page", { page: history.length + 1 })}</Text>
          <Pressable testID="shared-gallery-next" disabled={!query.data?.next_cursor || query.isFetching} onPress={() => page(true)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.next")}</Text></Pressable>
        </View>{query.isFetching ? <ActivityIndicator color={theme.brand} /> : null}
      </View>
      <FlatList testID="shared-gallery" numColumns={3} data={photos} keyExtractor={photo => photo.id} renderItem={({ item, index: position }) => <Pressable testID={`shared-photo-${position}`} onPress={() => setSelectedId(item.id)}><Image source={{ uri: base + item.thumbnail_url, headers }} contentFit="cover" cachePolicy="none" style={{ width: width / 3 - 2, height: width / 3 - 2, margin: 1 }} /></Pressable>}
        ListEmptyComponent={!query.isFetching && !query.isError && online ? <Text style={{ color: theme.muted, padding: 24 }}>{t("fusion.sharing.empty")}</Text> : null} />
      {index >= 0 && photos[index] ? <SharedPhotoViewer key={photos[index].id} photos={photos} index={index} connection={connection} sharePath={path} onNavigate={position => setSelectedId(photos[position]?.id ?? null)} onClose={() => setSelectedId(null)} /> : null}
    </SafeAreaView>
  </Modal>;
}
