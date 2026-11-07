import { useState } from "react";
import { ActivityIndicator, Linking, Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { Image } from "expo-image";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { endpoints, fusionSharingKeys, useApiClient, type FusionSharedPhoto } from "@librephotos/api-client";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { useTheme } from "@/theme";
import { VideoSlide } from "@/features/viewer/VideoSlide";

const POLL_SHARED_MEDIA_MS = 2000;
export function SharedPhotoViewer({ photos, index, connection, sharePath, onNavigate, onClose }: {
  photos: FusionSharedPhoto[]; index: number; connection: string; sharePath: string | null;
  onNavigate: (index: number) => void; onClose: () => void;
}) {
  const theme = useTheme(), { t } = useTranslation(), client = useApiClient(), base = serverAddress(), size = useWindowDimensions();
  const [playing, setPlaying] = useState(false), [failed, setFailed] = useState(false);
  const photo = photos[index];
  const status = useQuery({
    queryKey: fusionSharingKeys.media(connection, photo?.id ?? ""),
    queryFn: () => { if (!photo) throw new Error("Missing shared photo"); return endpoints.fetchFusionShareMediaStatus(client, photo); },
    enabled: playing && !!photo,
    refetchInterval: query => query.state.data?.state === "pending" ? POLL_SHARED_MEDIA_MS : false,
    staleTime: 0, gcTime: 0, retry: false,
  });
  const token = useAccessToken(status.dataUpdatedAt);
  if (!photo) return null;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const uri = photo.video_url ?? photo.motion_url;
  return <Modal visible animationType="fade" onRequestClose={onClose}>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top", "bottom"]}>
      <View style={{ padding: 16, flexDirection: "row", justifyContent: "space-between" }}><Text style={{ color: theme.text }}>{index + 1} / {photos.length}</Text><Pressable testID="shared-viewer-close" onPress={onClose}><Text style={{ color: theme.brand }}>{t("fusion.sharing.close")}</Text></Pressable></View>
      {playing && uri && status.data?.state === "ready" ? <VideoSlide key={photo.id} uri={base + uri} posterUri={base + photo.preview_url} headers={headers} width={size.width} height={size.height * 0.55} active testID="shared-video" /> : <Image testID="shared-image" source={{ uri: base + photo.preview_url, headers }} contentFit="contain" cachePolicy="none" style={{ width: size.width, height: size.height * 0.55 }} onError={() => setFailed(true)} />}
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10 }}>
        {failed ? <Text accessibilityRole="alert" style={{ color: theme.text }}>{t("fusion.sharing.failed")}</Text> : null}
        {playing && (status.isLoading || status.data?.state === "pending") ? <><ActivityIndicator color={theme.brand} /><Text style={{ color: theme.muted }}>{t("fusion.sharing.preparing")}</Text></> : null}
        {playing && (status.isError || status.data?.state === "failed" || status.data?.state === "cancelled") ? <Text style={{ color: theme.text }}>{t("fusion.sharing.mediaFailed")}</Text> : null}
        <Text style={{ color: theme.muted }}>{[photo.caption, photo.timestamp ? new Date(photo.timestamp).toLocaleString() : null, photo.location, photo.camera, photo.lens, ...photo.names].filter(Boolean).join("\n")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 18 }}>
          <Pressable testID="shared-viewer-prev" disabled={index <= 0} onPress={() => onNavigate(index - 1)}><Text style={{ color: index > 0 ? theme.brand : theme.muted }}>{t("fusion.sharing.previousPhoto")}</Text></Pressable>
          <Pressable testID="shared-viewer-next" disabled={index >= photos.length - 1} onPress={() => onNavigate(index + 1)}><Text style={{ color: index < photos.length - 1 ? theme.brand : theme.muted }}>{t("fusion.sharing.nextPhoto")}</Text></Pressable>
          {uri ? <Pressable testID="shared-play" onPress={() => { setPlaying(true); void status.refetch(); }}><Text style={{ color: theme.brand }}>{t(photo.video ? "fusion.sharing.play" : "fusion.sharing.live")}</Text></Pressable> : null}
          {photo.download_url && sharePath ? <Pressable testID="shared-download-web" onPress={() => void Linking.openURL(base + sharePath).catch(() => setFailed(true))}><Text style={{ color: theme.brand }}>{t("fusion.sharing.webDownload")}</Text></Pressable> : null}
        </View>
        <Text style={{ color: theme.muted, fontSize: 12 }}>{t("fusion.sharing.readonly")}</Text>
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
