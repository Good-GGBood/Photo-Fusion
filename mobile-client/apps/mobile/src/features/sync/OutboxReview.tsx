import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { albumKeys, photoGridKeys, photoKeys } from "@librephotos/api-client";
import { useDb, useReactiveQuery } from "@/db/provider";
import { reviewRows, reviewRecord, resolveOutbox } from "@/mutations/conflicts";
import { isRecord, parseJson } from "@/lib/guards";
import { useTheme } from "@/theme";
import { useAuthStore } from "@/stores/auth";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useToastStore } from "@/stores/toasts";
import type { OutboxRow } from "@/mutations/types";
import { CaptureTimePayload, TagSetPayload } from "@/mutations/types";
import { rememberPhotoTags } from "@/mutations/tags";
import { currentFileScope } from "@/lib/fusionFileClient";
import { sameFileScope } from "@/mutations/files";
import { useSettingsStore } from "@/stores/settings";
import { PhotoTile } from "@/components/PhotoTile";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { resumeAfterReview } from "./reviewSync";
import { appendSyncLog } from "@/db/queries/sync-log";

const PAGE = 10;
function savedTagPayload(row: OutboxRow) {
  try {
    const parsed = TagSetPayload.safeParse(
      row.payload ? parseJson(row.payload) : null,
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export function OutboxReview() {
  const { t } = useTranslation(),
    theme = useTheme(),
    db = useDb(),
    queryClient = useQueryClient();
  const userId = useAuthStore((s) => s.userId),
    online = useOnlineStatus();
  const [offset, setOffset] = useState(0),
    [busy, setBusy] = useState(false);
  const token = useAccessToken();
  useSettingsStore((s) => s.serverUrl);
  const router = useRouter();
  const rows = useReactiveQuery(
    (d) => reviewRows(d, offset, PAGE + 1),
    [offset],
  );
  const value = (v: unknown) =>
    v === null
      ? t("fusion.syncReview.unknown")
      : typeof v === "boolean"
        ? t(v ? "fusion.syncReview.yes" : "fusion.syncReview.no")
        : String(v ?? "");
  const localText = (row: OutboxRow) => {
    try {
      const raw = row.payload ? parseJson(row.payload) : null;
      if (isRecord(raw)) {
        if (row.kind === "capture_time") { const p = CaptureTimePayload.parse(raw); return p.request.action === "set" ? `${p.request.wall_clock} ${p.request.utc_offset ?? ""}` : t("fusion.time.reset"); }
        if (row.kind === "tag_set")
          return (
            TagSetPayload.parse(raw)
              .request.tags.map((tag) => tag.name)
              .join("、") || t("fusion.tags.none")
          );
        if (
          row.kind === "file_operation" &&
          isRecord(raw.request) &&
          isRecord(raw.request.base) &&
          typeof raw.request.base.name === "string"
        )
          return raw.request.base.name;
        if (typeof raw.caption === "string") return raw.caption;
        if (typeof raw.title === "string") return raw.title;
        if (typeof raw.name === "string") return raw.name;
        for (const key of ["favorite", "hidden", "deleted"])
          if (typeof raw[key] === "boolean")
            return (
              t(`fusion.syncReview.kind.${row.kind}`, {
                defaultValue: row.kind,
              }) +
              ": " +
              value(raw[key])
            );
      }
    } catch {
      /* A malformed durable payload is still retained for diagnostics. */
    }
    return t("fusion.syncReview.saved");
  };
  async function resolve(id: number, choice: "computer" | "phone") {
    setBusy(true);
    try {
      const saved = rows.find((row) => row.id === id);
      if (saved?.kind === "tag_set" && choice === "computer") {
        const tags = reviewRecord(saved.last_error)?.tags;
        const payload = savedTagPayload(saved);
        if (tags && payload && sameFileScope(currentFileScope(), payload.scope))
          rememberPhotoTags(db, payload.scope, tags.current);
      }
      resolveOutbox(db, id, choice);
      setOffset(0);
      if (online) await resumeAfterReview(db, userId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: photoGridKeys.all }),
        queryClient.invalidateQueries({ queryKey: photoKeys.all }),
        queryClient.invalidateQueries({ queryKey: albumKeys.all }),
      ]);
    } catch (error) {
      appendSyncLog(db, {
        op: "review",
        level: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not resume saved change",
      });
      useToastStore
        .getState()
        .push({ level: "error", message: t("common.error") });
    } finally {
      setBusy(false);
    }
  }
  const button = (label: string, onPress: () => void, id?: string) => (
    <Pressable
      testID={id}
      accessibilityRole="button"
      disabled={busy}
      onPress={onPress}
      style={{
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.border,
        opacity: busy ? 0.5 : 1,
      }}
    >
      <Text style={{ color: theme.brand }}>{label}</Text>
    </Pressable>
  );
  if (!rows.length && offset === 0) return null;
  return (
    <View testID="outbox-review" style={{ gap: 10 }}>
      <Text style={{ fontWeight: "700", color: theme.text }}>
        {t("fusion.syncReview.title")}
      </Text>
      <Text style={{ color: theme.muted }}>{t("fusion.syncReview.help")}</Text>
      {rows.slice(0, PAGE).map((row) => {
        if (row.kind === "tag_set") {
          const payload = savedTagPayload(row);
          if (!payload || !sameFileScope(currentFileScope(), payload.scope))
            return (
              <View
                key={row.id}
                testID={`outbox-other-connection-${row.id}`}
                style={{
                  padding: 12,
                  gap: 10,
                  borderWidth: 1,
                  borderColor: theme.border,
                  borderRadius: 10,
                }}
              >
                <Text style={{ color: theme.text }}>
                  {t("fusion.files.connectionChanged")}
                </Text>
                {button(
                  t("fusion.files.dismissReview"),
                  () => {
                    void resolve(row.id, "computer");
                  },
                  `outbox-computer-${row.id}`,
                )}
              </View>
            );
        }
        const record = reviewRecord(row.last_error),
          metadata = record?.category === "metadata";
        const first = record?.conflicts[0];
        let hash =
            first && first.field !== "title" && first.field !== "person_name" ? first.image_hash : undefined;
        try {
          const p = row.payload ? parseJson(row.payload) : null;
          if (!hash && isRecord(p))
            hash =
              typeof p.imageHash === "string"
                ? p.imageHash
                : Array.isArray(p.imageHashes) &&
                    typeof p.imageHashes[0] === "string"
                  ? p.imageHashes[0]
                  : undefined;
        } catch {
          /* Thumbnail is optional; never discard the edit. */
        }
        return (
          <View
            key={row.id}
            testID={`outbox-review-${row.id}`}
            style={{
              padding: 12,
              gap: 10,
              borderWidth: 1,
              borderColor: theme.border,
              borderRadius: 10,
            }}
          >
            <Text style={{ fontWeight: "600", color: theme.text }}>
              {t(`fusion.syncReview.kind.${row.kind}`, {
                defaultValue: row.kind,
              })}
            </Text>
            {hash ? (
              <PhotoTile
                item={{
                  key: hash,
                  photoId: hash,
                  imageHash: hash,
                  type: "image",
                  dominantColor: null,
                  localUri: null,
                }}
                size={80}
                serverAddress={serverAddress()}
                headers={token ? { Authorization: `Bearer ${token}` } : {}}
              />
            ) : null}
            <Text style={{ color: theme.muted }}>
              {metadata
                ? t("fusion.syncReview.changed")
                : (record?.message
                    ? t(record.message, { defaultValue: record.message })
                    : "") ||
                  t("fusion.syncReview.rejected", {
                    status: record?.status ?? "—",
                  })}
            </Text>
            {record && record.conflicts.length > 1 ? (
              <Text style={{ color: theme.muted }}>
                {t("fusion.syncReview.batch", {
                  count: record.conflicts.length,
                })}
              </Text>
            ) : null}
            {record?.conflicts.slice(0, 3).map((c, i) => (
              <View key={i} style={{ gap: 4 }}>
                <Text style={{ color: theme.muted }}>
                  {t("fusion.syncReview.computer")}: {value(c.current)}
                </Text>
                <Text style={{ color: theme.text }}>
                  {t("fusion.syncReview.phone")}: {value(c.requested)}
                </Text>
              </View>
            ))}
            {!metadata ? (
              <Text numberOfLines={4} style={{ color: theme.text }}>
                {localText(row)}
              </Text>
            ) : null}
            {!metadata && row.kind === "album_create" ? (
              <Text style={{ color: theme.muted }}>
                {t("fusion.syncReview.cancelAlbumHelp")}
              </Text>
            ) : null}
            {row.kind === "file_operation" ? (
              <>
                <Text style={{ color: theme.muted }}>
                  {t("fusion.files.reconfirm")}
                </Text>
                {record?.file ? (
                  <>
                    <Text style={{ color: theme.muted }}>
                      {t("fusion.files.originalBase")}: {record.file.base.name}
                    </Text>
                    <Text style={{ color: theme.text }}>
                      {t("fusion.files.currentOriginal")}:{" "}
                      {record.file.current?.name ??
                        t("fusion.files.sourceGone")}
                    </Text>
                    {record.file.current &&
                    record.file.current.incarnation !==
                      record.file.base.incarnation ? (
                      <Text style={{ color: theme.text }}>
                        {t("fusion.files.replaced")}
                      </Text>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
            {row.kind === "capture_time" ? <Text style={{ color: theme.muted }}>{t("fusion.time.reconfirm")}</Text> : null}
            {row.kind === "tag_set" ? (
              <>
                <Text style={{ color: theme.muted }}>
                  {t("fusion.tags.reconfirm")}
                </Text>
                {record?.tags ? (
                  <>
                    <Text style={{ color: theme.muted }}>
                      {t("fusion.tags.computer")}:{" "}
                      {record.tags.current.tags
                        .map((tag) => tag.name)
                        .join("、") || t("fusion.tags.none")}
                    </Text>
                    <Text style={{ color: theme.text }}>
                      {t("fusion.tags.phone")}:{" "}
                      {record.tags.requested
                        .map((tag) => tag.name)
                        .join("、") || t("fusion.tags.none")}
                    </Text>
                    {record.tags.base.incarnation !==
                    record.tags.current.incarnation ? (
                      <Text style={{ color: theme.text }}>
                        {t("fusion.tags.photoChanged")}
                      </Text>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
            {button(
              t("fusion.syncReview.copy"),
              () => {
                void Clipboard.setStringAsync(localText(row));
              },
              `outbox-copy-${row.id}`,
            )}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {button(
                t(
                  row.kind === "tag_set"
                    ? "fusion.tags.useComputer"
                    : row.kind === "file_operation"
                      ? "fusion.files.dismissReview"
                      : metadata
                        ? "fusion.syncReview.useComputer"
                        : row.kind === "album_create"
                          ? "fusion.syncReview.cancelAlbum"
                          : "fusion.syncReview.discard",
                ),
                () => {
                  void resolve(row.id, "computer");
                },
                `outbox-computer-${row.id}`,
              )}
              {row.kind === "tag_set"
                ? button(
                    t("fusion.tags.reedit"),
                    () => {
                      try {
                        const payload = TagSetPayload.parse(
                          parseJson(row.payload ?? "null"),
                        );
                        if (!sameFileScope(currentFileScope(), payload.scope))
                          throw new Error("fusion.files.connectionChanged");
                        router.push(
                          `/photo/${payload.request.photo_id}?editTags=1&tagReviewId=${row.id}`,
                        );
                      } catch {
                        useToastStore
                          .getState()
                          .push({ level: "error", message: t("common.error") });
                      }
                    },
                    `outbox-tag-edit-${row.id}`,
                  )
                : null}
              {row.kind === "capture_time" ? button(t("fusion.time.reedit"), () => {
                try { const p = CaptureTimePayload.parse(parseJson(row.payload ?? "null"));
                  if (!sameFileScope(currentFileScope(), p.scope)) throw new Error("fusion.files.connectionChanged");
                  router.push(`/photo/${p.photoId}?editTime=1&timeReviewId=${row.id}`);
                } catch { useToastStore.getState().push({ level: "error", message: t("fusion.files.connectionChanged") }); }
              }, `outbox-time-edit-${row.id}`) : null}
              {row.kind !== "file_operation" && row.kind !== "tag_set" && row.kind !== "capture_time"
                ? button(
                    t(
                      metadata ? "fusion.syncReview.keepPhone" : "common.retry",
                    ),
                    () => {
                      void resolve(row.id, "phone");
                    },
                    `outbox-phone-${row.id}`,
                  )
                : null}
            </View>
          </View>
        );
      })}
      <View style={{ flexDirection: "row", gap: 8 }}>
        {offset > 0
          ? button(t("fusion.syncReview.previous"), () =>
              setOffset(Math.max(0, offset - PAGE)),
            )
          : null}
        {rows.length > PAGE
          ? button(t("fusion.syncReview.next"), () => setOffset(offset + PAGE))
          : null}
      </View>
    </View>
  );
}
