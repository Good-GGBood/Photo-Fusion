import { useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { jobKeys, useJobsQuery, type Job } from "@librephotos/api-client";
import { useQueryClient } from "@tanstack/react-query";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { goBackOr } from "@/lib/navigation";
import { useTheme } from "@/theme";
import { JobDetails } from "./JobDetails";
import { taskErrorCount, taskPhase, taskTitle } from "./taskPresentation";

/** Read-only shared tasks; starting/cancelling remains on the computer. */
export function SharedTasksScreen() {
  const { t } = useTranslation(), theme = useTheme(), router = useRouter();
  const online = useOnlineStatus(false), client = useQueryClient();
  const [page, setPage] = useState(1), [anchor, setAnchor] = useState<number>();
  const [selected, setSelected] = useState<number | null>(null);
  const jobs = useJobsQuery({ page, pageSize: 20, errorsLimit: 0, taskAnchor: anchor, enabled: online });
  function refresh() {
    if (!online || jobs.isFetching) return;
    if (page === 1 && anchor === undefined) { void jobs.refetch(); return; }
    void client.invalidateQueries({ queryKey: jobKeys.list({ page: 1, pageSize: 20, errorsLimit: 0 }), exact: true, refetchType: "none" });
    setPage(1); setAnchor(undefined);
  }
  function row(job: Job) {
    return <Pressable testID={`job-${job.id}`} accessibilityRole="button" onPress={() => setSelected(job.id)}
      style={{ backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, borderRadius: 10, padding: 12, gap: 6 }}>
      <Text style={{ color: theme.text, fontWeight: "600" }}>{taskTitle(job, t)}</Text>
      {job.fusion_job?.library_name ? <Text style={{ color: theme.muted }}>{job.fusion_job.library_name}</Text> : null}
      <Text style={{ color: theme.muted }}>{taskPhase(job, t)}{job.progress_target ? ` · ${job.progress_current ?? 0} / ${job.progress_target}` : ""}</Text>
      {taskErrorCount(job) ? <Text style={{ color: theme.text }}>{t("fusion.tasks.errors", { count: taskErrorCount(job) })}</Text> : null}
      <Text style={{ color: theme.brand }}>{t("fusion.tasks.details")}</Text>
    </Pressable>;
  }
  const button = { minHeight: 44, justifyContent: "center" as const, paddingHorizontal: 12 };
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 12, gap: 12 }}>
      <Pressable testID="admin-back" style={button} onPress={() => goBackOr(router, "/profile")}><Text style={{ color: theme.brand }}>‹</Text></Pressable>
      <Text style={{ fontSize: 22, fontWeight: "700", color: theme.text }}>{t("fusion.mobileSettings.tasks")}</Text>
    </View>
    <View style={{ paddingHorizontal: 16, gap: 8 }}>
      <Text testID="admin-desktop-managed" style={{ color: theme.muted }}>{t("fusion.mobileSettings.tasksNote")}</Text>
      <Pressable testID="admin-refresh" accessibilityRole="button" disabled={!online || jobs.isFetching} style={button} onPress={refresh}><Text style={{ color: theme.brand }}>{t("fusion.mobileSettings.refreshTasks")}</Text></Pressable>
      {!online ? <Text testID="admin-offline" style={{ color: theme.muted }}>{t("fusion.tasks.offline")}</Text> : null}
      {jobs.isError ? <Text testID="admin-read-error" accessibilityRole="alert" style={{ color: theme.text }}>{t(jobs.data ? "fusion.tasks.refreshFailed" : "fusion.mobileSettings.tasksError")}</Text> : null}
      <Text style={{ color: theme.text, fontWeight: "600" }}>{t("admin.jobs")}</Text>
    </View>
    {jobs.isLoading ? <ActivityIndicator testID="admin-loading" color={theme.brand} /> : <FlatList
      testID="admin-jobs" data={jobs.data?.results ?? []} keyExtractor={job => String(job.id)}
      contentContainerStyle={{ padding: 16, gap: 8 }} renderItem={({ item }) => row(item)}
      ListEmptyComponent={!jobs.isError ? <Text testID="admin-jobs-empty" style={{ color: theme.muted }}>{t(online ? "admin.noJobs" : "fusion.tasks.offline")}</Text> : null}
    />}
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 12 }}>
      <Pressable testID="admin-previous" accessibilityRole="button" disabled={page === 1 || jobs.isFetching} style={button} onPress={() => setPage(page - 1)}><Text style={{ color: theme.brand }}>{t("fusion.tasks.previous")}</Text></Pressable>
      <Text style={{ color: theme.muted }}>{t("fusion.tasks.page", { page, count: jobs.data?.count ?? 0 })}</Text>
      <Pressable testID="admin-next" accessibilityRole="button" disabled={!online || !jobs.data?.next || jobs.isFetching} style={button}
        onPress={() => { setAnchor(jobs.data?.fusion_task_anchor); setPage(page + 1); }}><Text style={{ color: theme.brand }}>{t("fusion.tasks.next")}</Text></Pressable>
    </View>
    {selected !== null ? <JobDetails key={selected} id={selected} onClose={() => setSelected(null)} /> : null}
  </SafeAreaView>;
}
