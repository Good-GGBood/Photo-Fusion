import { useState } from "react";
import { ActivityIndicator, FlatList, Modal, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { jobKeys, useJobErrorsQuery } from "@librephotos/api-client";
import { useQueryClient } from "@tanstack/react-query";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useTheme } from "@/theme";
import { errorMessage, taskErrorCount, taskPhase, taskTitle } from "./taskPresentation";

export function JobDetails({ id, onClose }: { id: number; onClose: () => void }) {
  const { t } = useTranslation(), theme = useTheme(), online = useOnlineStatus(false);
  const client = useQueryClient();
  const [offset, setOffset] = useState(0);
  const query = useJobErrorsQuery(id, offset, online);
  const job = query.data, raw: unknown[] = Array.isArray(job?.result?.errors) ? job.result.errors : [];
  const info = job?.fusion_job?.errors_page;
  const paged = info && info.limit !== null && info.limit > 0;
  const rows = paged ? raw.slice(0, 25) : raw.slice(offset, offset + 25);
  const next = paged ? info.next_offset : offset + 25 < raw.length ? offset + 25 : null;
  function refresh() {
    if (!online || query.isFetching) return;
    if (offset === 0) { void query.refetch(); return; }
    void client.invalidateQueries({ queryKey: jobKeys.detail(id), refetchType: "none" });
    setOffset(0);
  }
  const button = { minHeight: 44, justifyContent: "center" as const, paddingHorizontal: 12 };
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top", "bottom"]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12 }}>
        <Text style={{ color: theme.text, fontSize: 20, fontWeight: "700" }}>{t("fusion.tasks.details")}</Text>
        <Pressable testID="job-details-close" accessibilityRole="button" style={button} onPress={onClose}><Text style={{ color: theme.brand }}>{t("fusion.tasks.close")}</Text></Pressable>
      </View>
      {job ? <View style={{ padding: 16, gap: 8 }}>
        <Text testID="job-details-title" style={{ color: theme.text, fontSize: 18, fontWeight: "600" }}>{taskTitle(job, t)}</Text>
        {job.fusion_job?.library_name ? <Text style={{ color: theme.muted }}>{job.fusion_job.library_name}</Text> : null}
        <Text style={{ color: theme.text }}>{taskPhase(job, t)} · {job.progress_current} / {job.progress_target}</Text>
        <Text selectable style={{ color: theme.muted }}>{t("fusion.tasks.identifier", { id: job.job_id })}</Text>
        {job.fusion_job?.detail ? <Text selectable style={{ color: theme.text }}>{t("fusion.tasks.computerDetail", { message: job.fusion_job.detail })}</Text> : null}
        <Text style={{ color: theme.text, fontWeight: "600" }}>{t("fusion.tasks.errors", { count: taskErrorCount(job) })}</Text>
      </View> : null}
      {!online ? <Text testID="job-details-offline" style={{ color: theme.muted, paddingHorizontal: 16 }}>{t("fusion.tasks.offline")}</Text> : null}
      {query.isError ? <Text testID="job-details-error" accessibilityRole="alert" style={{ color: theme.text, padding: 16 }}>{t("fusion.tasks.readError")}</Text> : null}
      <Pressable testID="job-details-refresh" accessibilityRole="button" disabled={!online || query.isFetching} style={button} onPress={refresh}><Text style={{ color: theme.brand }}>{t("fusion.tasks.refresh")}</Text></Pressable>
      {query.isLoading ? <ActivityIndicator testID="job-details-loading" color={theme.brand} /> : <FlatList
        testID="job-error-list" data={rows} keyExtractor={(_, index) => String(offset + index)}
        contentContainerStyle={{ padding: 16, gap: 8 }}
        ListEmptyComponent={job && !query.isError ? <Text style={{ color: theme.muted }}>{t("fusion.tasks.noErrors")}</Text> : null}
        renderItem={({ item, index }) => <View style={{ padding: 12, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, borderRadius: 8 }}>
          <Text style={{ color: theme.muted }}>{offset + index + 1}</Text>
          <Text selectable testID={`job-error-${offset + index}`} style={{ color: theme.text }}>{errorMessage(item, t("fusion.tasks.unknownError"))}</Text>
        </View>}
      />}
      <View style={{ flexDirection: "row", justifyContent: "space-between", padding: 12 }}>
        <Pressable testID="job-errors-previous" accessibilityRole="button" disabled={offset === 0 || query.isFetching} style={button} onPress={() => setOffset(Math.max(0, offset - 25))}><Text style={{ color: theme.brand }}>{t("fusion.tasks.previous")}</Text></Pressable>
        <Pressable testID="job-errors-next" accessibilityRole="button" disabled={next === null || !online || query.isFetching} style={button} onPress={() => { if (next !== null) setOffset(next); }}><Text style={{ color: theme.brand }}>{t("fusion.tasks.next")}</Text></Pressable>
      </View>
    </SafeAreaView>
  </Modal>;
}
