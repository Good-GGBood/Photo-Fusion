import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { ApiError, endpoints, useApiClient, type FusionShare, type FusionShareDraft, type FusionShareOptions, type FusionSharePreview, type FusionShareSource } from "@librephotos/api-client";
import { useTheme } from "@/theme";
import { serverAddress } from "@/lib/apiClient";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useToastStore } from "@/stores/toasts";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { ShareRecipients } from "./ShareRecipients";

const flagKeys = ["can_download", "share_location", "share_camera_info", "share_timestamps", "share_captions", "share_faces"] as const;
type Expiry = "keep" | "7" | "30" | "never";
const flagDefaults = (share?: FusionShare) => ({
  can_download: share?.can_download ?? false, share_location: share?.share_location ?? false,
  share_camera_info: share?.share_camera_info ?? false, share_timestamps: share?.share_timestamps ?? false,
  share_captions: share?.share_captions ?? false, share_faces: share?.share_faces ?? false,
});
const operation = () => `sharing:${Date.now()}:${Math.random().toString(36).slice(2)}:${Math.random().toString(36).slice(2)}`;

export function FusionShareDialog({ source, existing, onClose, onSaved }: {
  source: FusionShareSource; existing?: FusionShare; onClose: () => void; onSaved?: (share: FusionShare) => void;
}) {
  const client = useApiClient(), theme = useTheme(), { t } = useTranslation(), online = useOnlineStatus(), toast = useToastStore(state => state.push);
  const userId = useAuthStore(state => state.userId), server = useSettingsStore(state => state.serverUrl);
  const [startedConnection] = useState(`${server}:${userId}`), connectionChanged = startedConnection !== `${server}:${userId}`;
  const [mode, setMode] = useState<"link" | "account">(existing?.mode ?? "link"), [title, setTitle] = useState(existing?.title ?? "");
  const [recipient, setRecipient] = useState(existing?.recipient ?? null), [choosing, setChoosing] = useState(false);
  const [password, setPassword] = useState(""), [replacePassword, setReplacePassword] = useState(!existing), [expiry, setExpiry] = useState<Expiry>(existing ? "keep" : "7");
  const [flags, setFlags] = useState(flagDefaults(existing)), [preview, setPreview] = useState<FusionSharePreview | null>(null);
  const [saved, setSaved] = useState<FusionShare | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [allowed, setAllowed] = useState<boolean | null>(null), [enabled, setEnabled] = useState(true);
  const attempt = useRef(operation()), alive = useRef(true), confirmed = useRef<FusionShareDraft | null>(null), editOptions = useRef<FusionShareOptions | null>(null);
  useEffect(() => {
    alive.current = true;
    void endpoints.fetchFusionSharingCapabilities(client).then(value => { if (alive.current) { setAllowed(value.can_create); setEnabled(value.enabled); } }).catch(() => { if (alive.current) setError(t("fusion.sharing.failed")); });
    return () => { alive.current = false; };
  }, [client, t]);
  const inputStyle = { backgroundColor: theme.background, color: theme.text, borderColor: theme.border, borderWidth: 1, borderRadius: 8, padding: 10 };
  const changed = () => { setPreview(null); setError(""); editOptions.current = null; attempt.current = operation(); };
  const options = (): FusionShareOptions => {
    const value: FusionShareOptions = { mode, title, recipient_id: mode === "account" ? recipient?.id : null, ...flags };
    if (expiry !== "keep") value.expires_at = expiry === "never" ? null : new Date(Date.now() + Number(expiry) * 86400000).toISOString();
    if (mode === "link" && replacePassword) value.password = password;
    return value;
  };
  // Freeze the exact draft, including expiry, between preview and a retry.
  const perform = async () => {
    if (busy || !online || !allowed || connectionChanged || (mode === "account" && !recipient)) return;
    setBusy(true); setError("");
    try {
      if (existing) {
        editOptions.current ??= options();
        const result = await endpoints.changeFusionShare(client, existing.id, { ...editOptions.current, revision: existing.revision, operation_id: attempt.current, action: "update" });
        if (alive.current) { setSaved(result); onSaved?.(result); }
      } else if (!preview) {
        const draft: FusionShareDraft = { ...options(), ...source };
        const result = await endpoints.previewFusionShare(client, draft);
        if (alive.current) { confirmed.current = draft; setPreview(result); }
      } else if (confirmed.current) {
        const result = await endpoints.createFusionShare(client, confirmed.current, preview.preview_token, attempt.current);
        if (alive.current) { setSaved(result); onSaved?.(result); }
      }
    } catch (value) { if (alive.current) setError(value instanceof ApiError ? value.serverMessage ?? t("fusion.sharing.failed") : t("fusion.sharing.failed")); }
    finally { if (alive.current) setBusy(false); }
  };
  const copy = async () => {
    if (!saved?.path || connectionChanged) return;
    try { await Clipboard.setStringAsync(serverAddress() + saved.path); toast({ level: "info", message: t("sharing.linkCopied") }); }
    catch { setError(t("fusion.sharing.failed")); }
  };
  return <>
    <Modal visible={!choosing} transparent animationType="fade" onRequestClose={() => !busy && onClose()}>
      <View style={{ flex: 1, padding: 20, justifyContent: "center", backgroundColor: theme.background }}>
        <View testID="share-sheet" style={{ backgroundColor: theme.card, borderRadius: 16, padding: 20, maxHeight: "92%", gap: 12 }}>
          <Text style={{ color: theme.text, fontWeight: "700", fontSize: 20 }}>{t(existing ? "fusion.sharing.edit" : "sharing.share")}</Text>
          {connectionChanged ? <Text accessibilityRole="alert" style={{ color: theme.text }}>{t("fusion.sharing.connectionChanged")}</Text> : null}
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14, paddingBottom: 8 }}>
            {saved ? <>
              <Text testID="share-saved" style={{ color: theme.text }}>{t("fusion.sharing.saved")}</Text>
              <Text style={{ color: theme.text }}>{saved.title} · {saved.photo_count} · {t(saved.dynamic ? "fusion.sharing.dynamic" : "fusion.sharing.selected")}</Text>
              <Text style={{ color: theme.muted }}>{t(saved.mode === "account" ? "fusion.sharing.accountNote" : saved.password_required ? "fusion.sharing.passwordNote" : "fusion.sharing.linkNote")}</Text>
              {saved.path ? <Pressable testID="share-copy-link" onPress={() => void copy()}><Text style={{ color: theme.brand }}>{t("fusion.sharing.copy")}</Text></Pressable> : null}
            </> : <>
              <Text style={{ color: theme.muted }}>{t("fusion.sharing.nativeNote")}</Text>
              {allowed === false ? <Text testID="share-denied" style={{ color: theme.text }}>{t("fusion.sharing.denied")}</Text> : null}
              {!enabled ? <Text style={{ color: theme.muted }}>{t("fusion.sharing.serviceOff")}</Text> : null}
              {!online ? <Text style={{ color: theme.muted }}>{t("fusion.sharing.offline")}</Text> : null}
              <TextInput testID="share-title" accessibilityLabel={t("fusion.sharing.name")} placeholder={t("fusion.sharing.name")} placeholderTextColor={theme.muted} value={title} onChangeText={value => { changed(); setTitle(value); }} maxLength={150} editable={!busy} style={inputStyle} />
              <View style={{ flexDirection: "row", gap: 18 }}>
                {(["link", "account"] as const).map(value => <Pressable key={value} testID={`share-mode-${value}`} disabled={busy} onPress={() => { changed(); setMode(value); }}><Text style={{ color: mode === value ? theme.brand : theme.muted }}>{t(value === "link" ? "fusion.sharing.link" : "fusion.sharing.account")}</Text></Pressable>)}
              </View>
              {mode === "account" ? <Pressable testID="share-with-person" disabled={busy} onPress={() => setChoosing(true)}><Text style={{ color: theme.brand }}>{recipient?.username ?? t("sharing.chooseUser")}</Text></Pressable> : <>
                {existing ? <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}><Text style={{ color: theme.text }}>{t("fusion.sharing.replacePassword")}</Text><Switch testID="share-replace-password" value={replacePassword} disabled={busy} onValueChange={value => { changed(); setReplacePassword(value); }} /></View> : null}
                {replacePassword ? <TextInput testID="share-password" accessibilityLabel={t("fusion.sharing.password")} placeholder={t("fusion.sharing.password")} placeholderTextColor={theme.muted} value={password} onChangeText={value => { changed(); setPassword(value); }} secureTextEntry maxLength={128} editable={!busy} style={inputStyle} /> : null}
              </>}
              <Text style={{ color: theme.text }}>{t("fusion.sharing.expiry")}{existing?.expires_at ? ` · ${new Date(existing.expires_at).toLocaleString()}` : ""}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
                {([...(existing ? ["keep" as const] : []), "7", "30", "never"] as const).map(value => <Pressable key={value} testID={`share-expiry-${value}`} disabled={busy} onPress={() => { changed(); setExpiry(value); }}><Text style={{ color: expiry === value ? theme.brand : theme.muted }}>{t(`fusion.sharing.expiry_${value}`)}</Text></Pressable>)}
              </View>
              {flagKeys.map(key => <View key={key} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}><Text style={{ color: theme.text, flex: 1 }}>{t(`fusion.sharing.${key}`)}</Text><Switch testID={`share-${key}`} accessibilityLabel={t(`fusion.sharing.${key}`)} value={flags[key] ?? false} disabled={busy} onValueChange={value => { changed(); setFlags(current => ({ ...current, [key]: value })); }} /></View>)}
              <Text style={{ color: theme.muted, fontSize: 12 }}>{t("fusion.sharing.downloadNote")}</Text>
              {preview ? <View testID="share-preview"><Text style={{ color: theme.text, fontWeight: "700" }}>{preview.title} · {preview.photo_count}</Text><Text style={{ color: theme.muted }}>{t(preview.dynamic ? "fusion.sharing.dynamic" : "fusion.sharing.selected")} · {t("fusion.sharing.confirmNote")}</Text></View> : null}
              <Pressable testID="share-confirm" disabled={busy || !online || !allowed || connectionChanged || (mode === "account" && !recipient)} onPress={() => void perform()} style={{ paddingVertical: 10 }}><Text style={{ color: allowed && online && !connectionChanged ? theme.brand : theme.muted, fontWeight: "700" }}>{t(existing ? "fusion.sharing.save" : preview ? "fusion.sharing.confirm" : "fusion.sharing.preview")}</Text></Pressable>
            </>}
            {error ? <Text testID="share-error" accessibilityRole="alert" style={{ color: theme.text }}>{error}</Text> : null}
          </ScrollView>
          {busy ? <ActivityIndicator color={theme.brand} /> : null}
          <Pressable testID="share-sheet-cancel" disabled={busy} onPress={onClose}><Text style={{ color: theme.brand }}>{t(saved ? "common.done" : "common.cancel")}</Text></Pressable>
        </View>
      </View>
    </Modal>
    {choosing ? <ShareRecipients onPick={(id, username) => { changed(); setRecipient({ id, username, first_name: "", last_name: "" }); setChoosing(false); }} onClose={() => setChoosing(false)} /> : null}
  </>;
}
