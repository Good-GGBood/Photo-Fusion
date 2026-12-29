import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useReactiveQuery } from "@/db/provider";
import { getSyncState } from "@/db/queries/sync-state";
import { jobQueueSnapshot } from "@/sync/jobs/status";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useSyncStore } from "@/stores/sync";
import { useTheme } from "@/theme";

// Both surfaces read live queue state. Dismissing the foreground notice must
// not remove it from Profile or make a resolved issue look outstanding.
function useGalleryNotice() {
  const { t } = useTranslation();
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
  const complete = (status.photo?.status === "done" || status.photo?.last_full_sync != null)
    && status.failures.length === 0;
  // Ignore progress ticks, retry timestamps and reordering. A newly exhausted
  // job deserves a fresh notice even if another one was already dismissed.
  const terminal = online
    ? status.failures.filter(f => f.terminal).map(f => f.id).sort((a, b) => a - b)
    : [];
  const issueKey = terminal.join(",");
  const message = !online
    ? t("fusion.syncOffline")
    : terminal.length > 0
      ? t("fusion.syncNeedsAttention")
      : status.failures.length > 0
        ? t("fusion.syncRetrying")
        : (status.photo?.progress_total ?? 0) > 0
          ? t("fusion.syncProgress", {
              current: status.photo?.progress_current ?? 0,
              total: status.photo?.progress_total ?? 0,
            })
          : t(running ? "fusion.syncLoading" : "fusion.syncWaiting");
  return { message, complete, terminal, issueKey, running };
}

export function ProfileSyncNotice() {
  const { t } = useTranslation();
  const { message, complete } = useGalleryNotice();
  const theme = useTheme();
  const router = useRouter();
  if (complete) return null;
  return <Pressable testID="profile-sync-notice" accessibilityRole="button"
    onPress={() => router.push("/profile/sync")}
    style={{ padding: 14, gap: 8, borderRadius: 12, backgroundColor: theme.card }}>
    <Text style={{ color: theme.text, lineHeight: 21 }}>{message}</Text>
    <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("fusion.syncDetails")} ›</Text>
  </Pressable>;
}

/** Hold dismissal across tab switches without changing jobs or their retry policy. */
export function GallerySyncBanner({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useTheme();
  const { message, complete, terminal, issueKey, running } = useGalleryNotice();
  const [seen, setSeen] = useState<readonly number[] | null>(null);
  if (complete && !running && seen !== null) setSeen(null);
  const visible = !complete && (seen === null || terminal.some(id => !seen.includes(id)));
  const dismiss = () => setSeen(terminal);
  const expire = useEffectEvent(dismiss);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => expire(), 8000);
    return () => clearTimeout(timer);
  }, [issueKey, visible]);
  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      {visible && (
        <SafeAreaView edges={["top"]} style={{ backgroundColor: theme.card }}>
          <View style={{ paddingLeft: 16, paddingRight: 48, paddingTop: 6 }}>
            <Pressable testID="gallery-sync-dismiss" accessibilityRole="button"
              accessibilityLabel={message + " · " + t("common.close")} onPress={dismiss}>
              <Text style={{ color: theme.text, fontSize: 13 }}>{message}</Text>
            </Pressable>
            <Pressable testID="gallery-sync-banner" accessibilityRole="button"
              onPress={() => { dismiss(); router.push("/profile/sync", { withAnchor: true }); }}
              style={{ alignSelf: "flex-start", paddingTop: 4, paddingBottom: 8 }}>
              <Text style={{ color: theme.brand, fontSize: 12 }}>{t("fusion.syncDetails")}</Text>
            </Pressable>
            <Pressable testID="gallery-sync-close" accessibilityRole="button"
              accessibilityLabel={t("common.close")} onPress={dismiss}
              style={{ position: "absolute", right: 2, top: 0, width: 44, height: 44,
                alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: theme.muted, fontSize: 23 }}>×</Text>
            </Pressable>
          </View>
        </SafeAreaView>
      )}
      {children && (
        // Let the original tap or swipe reach the navigator before reclaiming space.
        <View testID="gallery-tab-content" style={{ flex: 1 }}
          onTouchEnd={visible ? dismiss : undefined} onTouchCancel={visible ? dismiss : undefined}>
          {children}
        </View>
      )}
    </View>
  );
}
