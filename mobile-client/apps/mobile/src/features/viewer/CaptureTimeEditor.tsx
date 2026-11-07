import { useEffect, useMemo, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError, endpoints } from "@librephotos/api-client";
import { useDb, useReactiveQuery } from "@/db/provider";
import { captureTimeSnapshot, rememberCaptureTime } from "@/db/captureTime";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { sameFileScope } from "@/mutations/files";
import { pendingCaptureTime, queueCaptureTime } from "@/mutations/captureTime";
import { cachedAccountPermissions } from "@/features/albums/accountPermissions";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { notifyOutboxWrite } from "@/sync/triggers";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useTheme } from "@/theme";
import { parseComputerTimestamp } from "./computerTimestamp";

/** A new mount captures a fresh subject/account; revocation unmounts this editor. */
export function CaptureTimeEditor({ photoId, imageHash, reviewId, onClose }: {
  photoId: string; imageHash: string; reviewId?: number; onClose: () => void;
}) {
  const db = useDb(), { t } = useTranslation(), theme = useTheme(), insets = useSafeAreaInsets();
  const online = useOnlineStatus();
  const scope = useMemo(() => currentFileScope(), []);
  const auth = useAuthStore.getState(), initialPermissionScope = useMemo(() => JSON.stringify([useSettingsStore.getState().serverUrl, auth.userId]), [auth.userId]);
  const [base, setBase] = useState(() => captureTimeSnapshot(db, photoId));
  const pending = useReactiveQuery(d => pendingCaptureTime(d, photoId), [photoId], ["outbox"]);
  const replacing = !!pending && pending.row.id === reviewId && ["conflict", "failed"].includes(pending.row.state);
  const [initialIntent] = useState(() => replacing ? pending?.payload.request : null);
  const [text, setText] = useState(() => initialIntent?.action === "set" ? initialIntent.wall_clock.replace("T", " ") : base?.wall_clock?.replace("T", " ") ?? "");
  const [offset, setOffset] = useState(() => initialIntent?.action === "set" ? initialIntent.utc_offset ?? "" : "");
  const [error, setError] = useState(""), [fresh, setFresh] = useState(false);
  const prefilled = useRef(false);
  const dirty = useRef(false);
  const loading = online && !fresh && !error;
  useEffect(() => {
    if (!scope || !online) return;
    const controller = new AbortController();
    void endpoints.fetchFusionCaptureTime(fusionFileClient(scope), photoId, controller.signal)
      .then(value => { if (!controller.signal.aborted) {
        rememberCaptureTime(db, photoId, value); setError("");
        // A delayed read cannot silently rebase a draft over a computer edit.
        if (!dirty.current) setBase(value);
        if (!dirty.current && !prefilled.current && !initialIntent) setText(value.wall_clock?.replace("T", " ") ?? "");
        prefilled.current = true;
        setFresh(true);
      } })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof ApiError ? err.serverMessage ?? t("fusion.time.refreshRequired") : t("fusion.time.refreshRequired")); });
    return () => controller.abort();
  }, [db, scope, online, photoId, t, initialIntent]);
  function save(reset: boolean) {
    try {
      const currentAuth = useAuthStore.getState();
      const currentPermissionScope = JSON.stringify([useSettingsStore.getState().serverUrl, currentAuth.userId]);
      if (!scope || !sameFileScope(currentFileScope(), scope) || currentPermissionScope !== initialPermissionScope || currentAuth.status !== "authenticated" || !cachedAccountPermissions(db, initialPermissionScope).edit)
        throw new Error("fusion.operationNotAllowed");
      if (!base || (replacing && !fresh)) throw new Error("fusion.time.refreshRequired");
      const parsed = parseComputerTimestamp(text, offset);
      if (!reset && !parsed) throw new Error("viewer.timestampInvalid");
      const intent = reset ? { action: "reset" as const } : parsed ? { action: "set" as const, ...parsed } : null;
      if (!intent) throw new Error("viewer.timestampInvalid");
      queueCaptureTime(db, scope, photoId, imageHash, base, intent, replacing ? reviewId : undefined);
      notifyOutboxWrite({ db, getUserId: () => useAuthStore.getState().userId });
      onClose();
    } catch (err) { setError(err instanceof Error ? t(err.message, { defaultValue: err.message }) : t("common.error")); }
  }
  const disabled = !base || (replacing && !fresh) || (!!pending && !replacing);
  const button = (label: string, press: () => void, id: string, blocked = false) => <Pressable testID={id} accessibilityRole="button" disabled={blocked} onPress={press} style={{ padding: 14, borderWidth: 1, borderColor: theme.border, borderRadius: 9, opacity: blocked ? 0.4 : 1 }}><Text style={{ color: theme.brand }}>{label}</Text></Pressable>;
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, backgroundColor: theme.background, padding: 20, paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20, gap: 18 }}>
      <Text style={{ color: theme.text, fontSize: 22, fontWeight: "700" }}>{t("viewer.editDateTime")}</Text>
      <Text style={{ color: theme.muted }}>{t("fusion.time.help")}</Text>
      <Text style={{ color: theme.text }}>{t("fusion.time.computer")}: {base?.wall_clock?.replace("T", " ") ?? t("viewer.withoutTimestamp")} {base?.utc_offset ? `UTC${base.utc_offset}` : ""}</Text>
      {!online ? <Text style={{ color: theme.muted }}>{t("fusion.time.offline")}</Text> : null}
      {replacing ? <Text style={{ color: theme.text }}>{t("fusion.time.reconfirm")}</Text> : null}
      {pending && !replacing ? <Text style={{ color: theme.text }}>{t("fusion.time.pending")}</Text> : null}
      {loading ? <Text style={{ color: theme.muted }}>{t("common.loading")}</Text> : null}
      <TextInput testID="capture-time-input" editable={!!base} accessibilityLabel={t("viewer.editDateTime")} placeholder="YYYY-MM-DD HH:mm:ss" value={text} onChangeText={value => { dirty.current = true; setText(value); }} autoCapitalize="none" style={{ color: theme.text, borderColor: theme.border, borderWidth: 1, borderRadius: 9, padding: 14 }} />
      <Text style={{ color: theme.muted }}>{t("fusion.time.offset")}</Text>
      <TextInput testID="capture-time-offset" accessibilityLabel={t("fusion.time.offset")} placeholder="+08:00" value={offset} onChangeText={value => { dirty.current = true; setOffset(value); }} autoCapitalize="none" style={{ color: theme.text, borderColor: theme.border, borderWidth: 1, borderRadius: 9, padding: 14 }} />
      {error ? <Text accessibilityRole="alert" testID="capture-time-error" style={{ color: theme.text }}>{error}</Text> : null}
      {button(t("common.save"), () => save(false), "capture-time-save", disabled)}
      {button(t("fusion.time.reset"), () => save(true), "capture-time-reset", disabled || !base?.manual)}
      {button(t("common.close"), onClose, "capture-time-close")}
    </ScrollView>
  </Modal>;
}
