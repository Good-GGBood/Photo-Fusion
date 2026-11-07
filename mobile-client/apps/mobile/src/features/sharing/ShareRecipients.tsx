import { useState } from "react";
import { ActivityIndicator, FlatList, Modal, Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { endpoints, fusionSharingKeys, useApiClient } from "@librephotos/api-client";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@/stores/auth";
import { useTheme } from "@/theme";

export function ShareRecipients({ onPick, onClose }: { onPick: (id: number, name: string) => void; onClose: () => void }) {
  const client = useApiClient(), theme = useTheme(), { t } = useTranslation();
  const [page, setPage] = useState(1), userId = useAuthStore(state => state.userId);
  const connection = `${client.resolveBaseUrl()}:${userId}`;
  const query = useQuery({ queryKey: fusionSharingKeys.users(connection, page), queryFn: () => endpoints.fetchFusionShareUsers(client, page), retry: false, gcTime: 0 });
  const data = query.data, error = query.isError, busy = query.isFetching;
  return <Modal visible transparent animationType="fade" onRequestClose={onClose}>
    <View style={{ flex: 1, padding: 24, justifyContent: "center", backgroundColor: theme.background }}><View style={{ backgroundColor: theme.card, borderRadius: 16, padding: 20, maxHeight: "85%", gap: 12 }}>
      <Text style={{ color: theme.text, fontSize: 20, fontWeight: "700" }}>{t("sharing.chooseUser")}</Text>
      {busy ? <ActivityIndicator color={theme.brand} /> : null}
      {error ? <Text accessibilityRole="alert" style={{ color: theme.text }}>{t("fusion.sharing.failed")}</Text> : null}
      <FlatList data={data?.results ?? []} keyExtractor={item => String(item.id)}
        ListEmptyComponent={!busy && !error ? <Text style={{ color: theme.muted }}>{t("sharing.noUsers")}</Text> : null}
        renderItem={({ item }) => <Pressable testID={`user-pick-${item.id}`} onPress={() => onPick(item.id, item.username)} style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.border }}><Text style={{ color: theme.text }}>{item.username}</Text></Pressable>} />
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Pressable disabled={busy || page === 1} onPress={() => setPage(value => value - 1)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.previous")}</Text></Pressable>
        <Text style={{ color: theme.muted }}>{page}</Text>
        <Pressable disabled={busy || !data?.next} onPress={() => setPage(value => value + 1)}><Text style={{ color: theme.brand }}>{t("fusion.sharing.next")}</Text></Pressable>
      </View><Pressable testID="user-picker-cancel" onPress={onClose}><Text style={{ color: theme.brand }}>{t("common.cancel")}</Text></Pressable>
    </View></View>
  </Modal>;
}
