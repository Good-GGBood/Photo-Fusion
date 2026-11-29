import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import {
  endpoints,
  ApiError,
  type FusionFileJob,
} from "@librephotos/api-client";
import { useDb, useReactiveQuery } from "@/db/provider";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import {
  fileJobs,
  fileOperationRows,
  resumeFileJob,
  sameFileScope,
} from "@/mutations/files";
import { FileOperationPayload } from "@/mutations/types";
import { parseJson } from "@/lib/guards";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useTheme } from "@/theme";
import { notifyOutboxWrite } from "@/sync/triggers";

export function FileJobsPanel() {
  const { t } = useTranslation(),
    theme = useTheme(),
    db = useDb(),
    online = useOnlineStatus();
  const owner = useAuthStore((s) => s.userId),
    server = useSettingsStore((s) => s.serverUrl);
  const scope = useMemo(() => owner && server ? currentFileScope() : null, [owner, server]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const jobs = useReactiveQuery(
    (d) => (scope ? fileJobs(d, scope) : []),
    [scope?.apiRoot, scope?.ownerId],
    ["app_meta"],
  );
  const pending = useReactiveQuery(
    (d) =>
      fileOperationRows(d).flatMap((row) => {
        try {
          const p = FileOperationPayload.parse(
            parseJson(row.payload ?? "null"),
          );
          return sameFileScope(scope, p.scope) ? [{ row, p }] : [];
        } catch {
          return [];
        }
      }),
    [scope?.apiRoot, scope?.ownerId],
    ["outbox"],
  );
  async function run(action?: "cancel" | "retry", job?: FusionFileJob) {
    if (!scope || !online) return;
    setBusy(true);
    setError("");
    try {
      const client = fusionFileClient(scope);
      if (action && job) {
        const updated = await endpoints.updateFusionFileJob(
          client,
          job.id,
          action,
        );
        if (updated.operation_id !== job.operation_id || updated.id !== job.id)
          throw new Error("fusion.files.receiptMismatch");
        resumeFileJob(db, scope, updated);
        notifyOutboxWrite({
          db,
          getUserId: () => useAuthStore.getState().userId,
        });
      }
      const list = await endpoints.fetchFusionFileJobs(client);
      db.transaction((tx) => {
        for (const item of list.results) resumeFileJob(tx, scope, item);
      });
    } catch (err) {
      const text =
        err instanceof ApiError
          ? (err.serverMessage ?? "fusion.files.requestFailed")
          : err instanceof Error
            ? err.message
            : "fusion.files.requestFailed";
      setError(t(text, { defaultValue: text }));
    } finally {
      setBusy(false);
    }
  }
  const button = (key: string, onPress: () => void, id: string) => (
    <Pressable
      accessibilityRole="button"
      testID={id}
      disabled={busy || !online || !scope}
      onPress={onPress}
      style={{
        padding: 10,
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 8,
        opacity: busy || !online ? 0.45 : 1,
      }}
    >
      <Text style={{ color: theme.brand }}>{t(key)}</Text>
    </Pressable>
  );
  return (
    <View testID="file-jobs-panel" style={{ gap: 10 }}>
      <Text style={{ color: theme.text, fontWeight: "700" }}>
        {t("fusion.files.tasks")}
      </Text>
      <Text style={{ color: theme.muted }}>{t("fusion.files.tasksHelp")}</Text>
      {button(
        "fusion.files.refreshTasks",
        () => {
          void run();
        },
        "file-jobs-refresh",
      )}
      {error ? (
        <Text accessibilityRole="alert" style={{ color: theme.text }}>
          {error}
        </Text>
      ) : null}
      {pending.map(({ row, p }) => (
        <Text
          key={`pending-${row.id}`}
          testID={`file-queued-${row.id}`}
          style={{ color: theme.muted }}
        >
          {p.request.base.name} ·{" "}
          {t(`fusion.files.operation.${p.request.operation}`)} ·{" "}
          {p.serverJobId === undefined
            ? t("fusion.files.waitingConnection")
            : t("fusion.files.following", { id: p.serverJobId })}
          {row.state === "conflict" || row.state === "failed"
            ? ` · ${t("fusion.files.reviewBelow")}`
            : ""}
        </Text>
      ))}
      {jobs.slice(0, 20).map((job) => (
        <View
          key={job.id}
          testID={`file-job-${job.id}`}
          style={{
            padding: 12,
            borderWidth: 1,
            borderColor: theme.border,
            borderRadius: 10,
            gap: 8,
          }}
        >
          <Text style={{ color: theme.text }}>
            {job.file_name} · {t(`fusion.files.operation.${job.operation}`)}
          </Text>
          <Text style={{ color: theme.muted }}>
            #{job.id} · {t(`fusion.files.state.${job.state}`)}
          </Text>
          {job.error ? (
            <Text style={{ color: theme.text }}>
              {job.error.message}
              {job.error.recovery_message
                ? `\n${job.error.recovery_message}`
                : ""}
            </Text>
          ) : null}
          {job.result?.warnings?.map((warning, index) => (
            <Text key={index} style={{ color: theme.muted }}>
              {warning}
            </Text>
          ))}
          {job.state === "needs_attention"
            ? button(
                "fusion.files.recover",
                () => {
                  void run("retry", job);
                },
                `file-job-retry-${job.id}`,
              )
            : ["queued", "prepared", "moving"].includes(job.state)
              ? button(
                  "fusion.files.cancelTask",
                  () => {
                    void run("cancel", job);
                  },
                  `file-job-cancel-${job.id}`,
                )
              : null}
        </View>
      ))}
      {!jobs.length && !pending.length ? (
        <Text style={{ color: theme.muted }}>{t("fusion.files.noTasks")}</Text>
      ) : null}
      {jobs.length > 20 ? (
        <Text style={{ color: theme.muted }}>
          {t("fusion.files.recentTasks")}
        </Text>
      ) : null}
    </View>
  );
}
