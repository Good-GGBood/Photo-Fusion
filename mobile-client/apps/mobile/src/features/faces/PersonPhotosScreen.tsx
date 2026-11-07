import { useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { ApiError, endpoints, type FusionPerson } from "@librephotos/api-client";
import { MirrorGrid } from "@/components/MirrorGrid";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { pigPhotoToItem } from "@/lib/pigPhoto";
import { goBackOr } from "@/lib/navigation";
import { photoRoute } from "@/features/viewer/route";
import { useTheme } from "@/theme";
import { useDb } from "@/db/provider";
import { nextAlbumOperation } from "@/mutations/albums";
import { useToastStore } from "@/stores/toasts";
import { useAuthStore } from "@/stores/auth";
import { notifyOutboxWrite } from "@/sync/triggers";
import { AssignNameSheet } from "./AssignNameSheet";
import { usePersonPhotos } from "./usePersonPhotos";
import { usePeopleEditAccess, type PeopleEditAccess } from "./usePeopleEditAccess";

/** Same native person, scoped paged membership and a bounded offline snapshot. */
export function PersonPhotosScreen({ id }: { id: number }) {
  const access = usePeopleEditAccess();
  return <PersonPhotosContent key={JSON.stringify([id, access.identity])} id={id} access={access} />;
}

function PersonPhotosContent({ id, access }: { id: number; access: PeopleEditAccess }) {
  const feed = usePersonPhotos(id), theme = useTheme(), router = useRouter(), { t } = useTranslation();
  const db = useDb(), token = useAccessToken(), base = serverAddress(), toast = useToastStore(state => state.push);
  const items = useMemo(() => feed.items.map(pigPhotoToItem), [feed.items]);
  const [choosing, setChoosing] = useState(false), [busy, setBusy] = useState(false), [target, setTarget] = useState<FusionPerson | null>(null);
  const person = feed.page?.person;
  const error = (value: unknown) => toast({ level: "error", message: value instanceof ApiError ? value.serverMessage ?? t("fusion.people.failed") : t("fusion.people.failed") });
  const choose = async (targetId?: number) => {
    setChoosing(false);
    if (!targetId || !feed.client || targetId === id || !access.check()) return;
    setBusy(true);
    try {
      const result = await endpoints.fetchFusionPerson(feed.client, targetId);
      if (access.check()) setTarget(result);
    } catch (value) { error(value); } finally { setBusy(false); }
  };
  const merge = async () => {
    if (!person || !target || !feed.client || !feed.online || feed.cached || feed.stale || busy || !access.check()) return;
    setBusy(true);
    try {
      await endpoints.mergePerson(feed.client, target.id, person.id, {
        fusion_operation_id: db.transaction(tx => nextAlbumOperation(tx)),
        fusion_preconditions: { persons: { [person.id]: person.fusion_revision, [target.id]: target.fusion_revision } },
      });
      if (!access.check()) return;
      setTarget(null); toast({ level: "info", message: t("fusion.people.merged") });
      notifyOutboxWrite({ db, getUserId: () => useAuthStore.getState().userId });
      router.replace(`/albums/people/${target.id}`);
    } catch (value) { error(value); feed.refresh(); setTarget(null); } finally { setBusy(false); }
  };
  const statusKey = feed.error.startsWith("fusion.smart.") ? "fusion.people." + feed.error.slice("fusion.smart.".length) : null;
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
    <View style={{ padding: 16, gap: 8 }}>
      <Pressable testID="person-back" accessibilityRole="button" onPress={() => goBackOr(router, "/albums/people/all")}><Text style={{ color: theme.brand }}>{t("placesMap.back")}</Text></Pressable>
      <Text testID="person-title" style={{ fontSize: 24, fontWeight: "700", color: theme.text }}>{person?.name ?? t("explore.people")}</Text>
      {person ? <Text style={{ color: theme.muted }}>{person.fusion_library} · #{person.id} · {t("fusion.people.native")}</Text> : null}
      {feed.cached ? <Text testID="person-cached" style={{ color: theme.muted }}>{t("fusion.people.cached", { time: feed.savedAt ? new Date(feed.savedAt).toLocaleString() : "" })}</Text> : null}
      {!feed.online ? <Text testID="person-offline" style={{ color: theme.muted }}>{t("fusion.people.offline")}</Text> : null}
      {!access.allowed ? <Text testID="person-readonly" style={{ color: theme.muted }}>{t("fusion.people.readOnly")}</Text> : null}
      {feed.error ? <Text testID="person-error" accessibilityRole="alert" style={{ color: theme.text }}>{statusKey ? t(statusKey) : feed.error}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "center" }}>
        <Text testID="person-progress" style={{ color: theme.muted }}>{t("fusion.smart.progress", { loaded: items.length, total: feed.total })}</Text>
        <Pressable testID="person-refresh" disabled={!feed.online || feed.loading || busy} onPress={feed.refresh}><Text style={{ color: theme.brand }}>{t("fusion.smart.refresh")}</Text></Pressable>
        {feed.canMore ? <Pressable testID="person-more" disabled={feed.moreLoading || feed.loading} onPress={feed.more}><Text style={{ color: theme.brand }}>{t("fusion.smart.more")}</Text></Pressable> : null}
        {person && access.allowed ? <Pressable testID="person-merge" disabled={!feed.online || feed.cached || feed.stale || busy} onPress={() => { if (access.check()) setChoosing(true); }}><Text style={{ color: theme.brand }}>{t("fusion.people.merge")}</Text></Pressable> : null}
        {feed.loading || feed.moreLoading || busy ? <ActivityIndicator color={theme.brand} /> : null}
      </View>
    </View>
    <View style={{ flex: 1 }}><MirrorGrid testID="person-photos" items={items} serverAddress={base} accessToken={token}
      onPressItem={item => router.push(photoRoute(item, items))} onEndReached={feed.more}
      ListEmptyComponent={!feed.loading && !feed.error ? <Text style={{ color: theme.muted, padding: 24 }}>{t(feed.cached || feed.online ? "fusion.people.empty" : "fusion.people.noCache")}</Text> : null} /></View>
    <AssignNameSheet visible={access.allowed && choosing} existingOnly title={t("fusion.people.mergeTarget")} onAssign={(_name, targetId) => void choose(targetId)} onCancel={() => setChoosing(false)} />
    <Modal visible={access.allowed && target !== null} transparent animationType="fade" onRequestClose={() => !busy && setTarget(null)}>
      <View style={{ flex: 1, justifyContent: "center", padding: 24, backgroundColor: theme.background }}><View style={{ backgroundColor: theme.card, borderRadius: 16, padding: 24, gap: 16 }}>
        <Text style={{ color: theme.text, fontSize: 20, fontWeight: "700" }}>{t("fusion.people.merge")}</Text>
        <Text testID="person-merge-preview" style={{ color: theme.text }}>{t("fusion.people.mergePreview", { source: person?.name, target: target?.name, id: target?.id, library: target?.fusion_library })}</Text>
        <Text style={{ color: theme.muted }}>{t("fusion.people.mergeNote")}</Text>
        <Pressable testID="person-merge-confirm" disabled={busy} onPress={() => void merge()}><Text style={{ color: theme.brand, fontWeight: "700" }}>{t("fusion.people.confirmMerge")}</Text></Pressable>
        <Pressable testID="person-merge-cancel" disabled={busy} onPress={() => setTarget(null)}><Text style={{ color: theme.brand }}>{t("common.cancel")}</Text></Pressable>
      </View></View>
    </Modal>
  </SafeAreaView>;
}
