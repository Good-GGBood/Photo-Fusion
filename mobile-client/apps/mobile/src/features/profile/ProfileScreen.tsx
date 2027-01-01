import { Alert } from "react-native";
import { useTranslation } from "react-i18next";
import { useUserSelfDetailsQuery } from "@librephotos/api-client";
import { useQueryClient } from "@tanstack/react-query";
import { logoutCurrentSession } from "@/lib/logout";
import { useAuthStore } from "@/stores/auth";
import { useReactiveQuery } from "@/db/provider";
import { outboxSummary } from "@/mutations/outbox";
import { libraryStats } from "@/db/queries/counts";
import { getBackupConfig } from "@/db/queries/backup";
import { queueSummary } from "@/sync/upload/queue";
import { ProfileHome } from "./ProfileHome";

/** Mounted inside the account database gate only. The guest hub queries no mirror. */
export function ProfileScreen() {
  const { t } = useTranslation();
  const userId = useAuthStore(s => s.userId);
  const queryClient = useQueryClient();
  const user = useUserSelfDetailsQuery(userId ?? undefined);
  const pending = useReactiveQuery(db => outboxSummary(db).total, [], ["outbox"]);
  const stats = useReactiveQuery(libraryStats, [], ["remote_photo", "person", "user_album", "place_album", "thing_album"]);
  const enabled = useReactiveQuery(db => getBackupConfig(db).enabled, [], ["app_meta"]);
  const failed = useReactiveQuery(db => queueSummary(db).failed, [], ["upload_queue"]);
  const name = [user.data?.first_name, user.data?.last_name].filter(Boolean).join(" ").trim() ||
    user.data?.username || "Photo Fusion";
  const logout = () => Alert.alert(t("profile.logout"), t("fusion.hub.logoutPrompt"), [
    { text: t("common.cancel"), style: "cancel" },
    { text: t("profile.logout"), style: "destructive", onPress: () => void logoutCurrentSession(queryClient) },
  ]);
  return <ProfileHome account={{ name, stats, pending, enabled, failed, logout }} />;
}
