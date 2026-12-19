import { Pressable, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useReactiveQuery } from "@/db/provider";
import { getSyncState } from "@/db/queries/sync-state";
import { jobQueueSnapshot } from "@/sync/jobs/status";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useSyncStore } from "@/stores/sync";
import { useTheme } from "@/theme";

/** Visible on every tab; opening the diagnostics page is never needed to start sync. */
export function GallerySyncBanner() {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useTheme();
  const online = useOnlineStatus();
  const running = useSyncStore((s) => s.running);
  const status = useReactiveQuery(
    (db) => ({
      photo: getSyncState(db, "photo"),
      failures: jobQueueSnapshot(db).failures,
    }),
    [],
    ["sync_state", "job_queue"],
  );
  if ((status.photo?.status === "done" || status.photo?.last_full_sync != null) && status.failures.length === 0)
    return null;
  const message = !online
    ? t("fusion.syncOffline")
    : status.failures.some((f) => f.terminal)
      ? t("fusion.syncNeedsAttention")
      : status.failures.length > 0
        ? t("fusion.syncRetrying")
        : (status.photo?.progress_total ?? 0) > 0
          ? t("fusion.syncProgress", {
              current: status.photo?.progress_current ?? 0,
              total: status.photo?.progress_total ?? 0,
            })
          : t(running ? "fusion.syncLoading" : "fusion.syncWaiting");
  return (
    <SafeAreaView edges={["top"]} style={{ backgroundColor: theme.card }}>
      <Pressable
        testID="gallery-sync-banner"
        accessibilityRole="button"
        onPress={() => router.push("/profile/sync")}
        style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 3 }}
      >
        <Text style={{ color: theme.text, fontSize: 13 }}>{message}</Text>
        <Text style={{ color: theme.brand, fontSize: 12 }}>
          {t("fusion.syncDetails")}
        </Text>
      </Pressable>
    </SafeAreaView>
  );
}
