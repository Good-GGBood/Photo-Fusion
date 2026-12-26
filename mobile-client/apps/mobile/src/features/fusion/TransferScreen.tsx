import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import { Image } from "expo-image";
import { File } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import { useTheme } from "@/theme";
import { authorizeComputer } from "../auth/secure-computer";
import { probeReceiver, receiverAddress } from "./connection";
import { requestReceiverJson } from "./receiver-request";

const remoteJob = z.object({
  id: z.string().uuid(), state: z.string(), error: z.string().nullish(),
  files: z.array(z.object({ name: z.string(), received: z.boolean(), error: z.string().nullish() })),
  copied: z.number(), duplicate: z.number(), failed: z.number(), pending: z.number(),
  issues: z.array(z.string()), livePhotoIssues: z.array(z.string()), coverage: z.string(),
});
type RemoteJob = z.infer<typeof remoteJob>;
type Selected = { uri: string; name: string; size: number; sha256: string };
const wait = () => new Promise<void>(resolve => setTimeout(resolve, 1500));
const key = "photo-fusion-pairing";

// Identity is only a deduplication namespace, never an authentication secret.
function deviceIdentity(): string {
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c =>
    (Number(c) ^ (Math.floor(Math.random() * 16) >> (Number(c) / 4))).toString(16));
}

export function TransferScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const [server, setServer] = useState("");
  const [token, setToken] = useState("");
  const [selected, setSelected] = useState<Selected[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [job, setJob] = useState<RemoteJob | null>(null);
  const current = useRef<{ base: string; token: string; id: string } | null>(null);
  const upload = useRef<FileSystem.UploadTask | null>(null);
  const cancelled = useRef(false);
  const identity = useRef(deviceIdentity());

  useEffect(() => {
    void SecureStore.getItemAsync(key).then(value => {
      if (!value) return;
      const saved = z.object({ server: z.string(), token: z.string(), deviceId: z.string().uuid() }).parse(JSON.parse(value));
      setServer(saved.server); setToken(saved.token); identity.current = saved.deviceId;
    }).catch(() => setError(i18n.t("fusion.pairingReadError")));
    return () => { cancelled.current = true; void upload.current?.cancelAsync(); };
  }, []);

  async function request(base: string, secret: string, path: string, method = "GET", body?: object): Promise<RemoteJob> {
    return remoteJob.parse(await requestReceiverJson(base, secret, path, method, body));
  }

  async function choose() {
    setBusy(true); setError(""); cancelled.current = false;
    try {
      const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: "*/*" });
      if (result.canceled) return;
      if (result.assets.length > 300) throw new Error(t("fusion.batchLimit"));
      const files: Selected[] = [];
      for (const asset of result.assets) {
        setMessage(t("fusion.hashing", { name: asset.name }));
        const file = new File(asset.uri);
        if (!file.exists || file.size <= 0) throw new Error(t("fusion.unreadable", { name: asset.name }));
        const handle = file.open(); const hash = sha256.create(); let read = 0;
        try {
          while (read < file.size) {
            if (cancelled.current) throw new Error(t("fusion.selectionCancelled"));
            const block = handle.readBytes(Math.min(1024 * 1024, file.size - read));
            if (!block.length) throw new Error(t("fusion.earlyEnd", { name: asset.name }));
            hash.update(block); read += block.length;
            await new Promise<void>(resolve => setTimeout(resolve, 0));
          }
        } finally { handle.close(); }
        files.push({ uri: asset.uri, name: asset.name, size: read, sha256: bytesToHex(hash.digest()) });
      }
      setSelected(files); setJob(null); current.current = null;
      setMessage(t("fusion.selected", { count: files.length }));
    } catch (e) { setError(e instanceof Error ? e.message : t("fusion.readError")); }
    finally { setBusy(false); }
  }

  async function send() {
    setBusy(true); setError(""); cancelled.current = false;
    try {
      const base = receiverAddress(server);
      if (!/^[0-9a-f]{64}$/.test(token.trim())) throw new Error(t("fusion.codeInvalid"));
      if (Platform.OS !== "android" && Platform.OS !== "ios") throw new Error(t("fusion.nativeRequired"));
      const secret = token.trim();
      const permission = await authorizeComputer(base);
      if (permission !== "ok") throw new Error(i18n.t(("fusion." + permission) as "fusion.tlsChanged" | "fusion.tlsCancelled" | "fusion.tlsUnavailable"));
      if (cancelled.current) return;
      await SecureStore.setItemAsync(key, JSON.stringify({ server: base, token: secret, deviceId: identity.current }));
      if (current.current && (current.current.base !== base || current.current.token !== secret)) current.current = null;
      let status: RemoteJob;
      if (current.current?.base === base && current.current.token === secret) {
        status = await request(base, secret, `/v1/jobs/${current.current.id}`);
        if (status.state !== "receiving") current.current = null;
      }
      if (!current.current) {
        status = await request(base, secret, "/v1/jobs", "POST", {
          deviceId: identity.current, platform: Platform.OS,
          files: selected.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
        });
        current.current = { base, token: secret, id: status.id };
      } else status = await request(base, secret, `/v1/jobs/${current.current.id}`);
      setJob(status);
      for (let index = 0; index < selected.length; index++) {
        if (cancelled.current) throw new Error(t("fusion.sendCancelled"));
        if (status.files[index]?.received) continue;
        const file = selected[index];
        const task = FileSystem.createUploadTask(`${base}/v1/jobs/${status.id}/files/${index}`, file.uri, {
          httpMethod: "PUT", uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
          headers: { Authorization: `Bearer ${secret}`, "X-Content-SHA256": file.sha256, "Content-Type": "application/octet-stream", "Content-Length": String(file.size) },
        }, progress => setMessage(t("fusion.sending", { name: file.name, percent: Math.round(progress.totalBytesSent / Math.max(file.size, 1) * 100) })));
        upload.current = task;
        const response = await task.uploadAsync(); upload.current = null;
        if (!response || response.status !== 200) throw new Error(t("fusion.sendFailed", { name: file.name }));
      }
      status = await request(base, secret, `/v1/jobs/${status.id}/complete`, "POST");
      while (status.state === "importing") {
        if (cancelled.current) throw new Error(t("fusion.waitCancelled"));
        setMessage(t("fusion.publishing")); await wait();
        status = await request(base, secret, `/v1/jobs/${status.id}`); setJob(status);
      }
      setJob(status);
      if (!["done", "issues"].includes(status.state)) throw new Error(status.error || t("fusion.incomplete"));
      current.current = null;
      setMessage(status.state === "done" ? t("fusion.saved") : t("fusion.savedWithIssues"));
    } catch (e) { setError(e instanceof Error ? e.message : t("fusion.transferFailed")); }
    finally { setBusy(false); upload.current = null; }
  }

  async function cancel() {
    cancelled.current = true; await upload.current?.cancelAsync();
    const active = current.current;
    if (active) { try { setJob(await request(active.base, active.token, `/v1/jobs/${active.id}/cancel`, "POST")); } catch { setError(t("fusion.cancelFailed")); } }
    current.current = null;
  }
  async function checkConnection() {
    setBusy(true); setError(""); setMessage(t("fusion.connecting"));
    try {
      const base = receiverAddress(server);
      const permission = await authorizeComputer(base);
      if (permission !== "ok") throw new Error(i18n.t(("fusion." + permission) as "fusion.tlsChanged" | "fusion.tlsCancelled" | "fusion.tlsUnavailable"));
      const version = await probeReceiver(base);
      setMessage(t("fusion.connected", { version }));
    } catch (e) {
      setMessage("");
      setError(e instanceof Error ? e.message : t("fusion.connectionFailed"));
    } finally { setBusy(false); }
  }
  const inputStyle = { borderWidth: 1, borderColor: theme.border, borderRadius: 10, padding: 12, color: theme.text };
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}><ScrollView contentContainerStyle={{ padding: 22, gap: 14 }}>
    <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace("/welcome")}><Text style={{ color: theme.brand }}>{t("fusion.back")}</Text></Pressable>
    <Text style={{ fontSize: 26, fontWeight: "700", color: theme.text }}>{t("fusion.sendOriginals")}</Text>
    <Text style={{ color: theme.muted }}>{t("fusion.transferSetup")}</Text>
    <TextInput value={server} onChangeText={setServer} editable={!busy} placeholder={t("fusion.receiverPlaceholder")} placeholderTextColor={theme.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url" style={inputStyle} />
    <TextInput value={token} onChangeText={setToken} editable={!busy} placeholder={t("fusion.codePlaceholder")} placeholderTextColor={theme.muted} secureTextEntry autoCapitalize="none" autoCorrect={false} style={inputStyle} />
    <Pressable accessibilityRole="button" disabled={busy || !server.trim()} onPress={() => void checkConnection()} style={{ padding: 12, borderWidth: 1, borderColor: theme.border, borderRadius: 10 }}><Text style={{ color: theme.brand, textAlign: "center" }}>{t("fusion.checkConnection")}</Text></Pressable>
    <Text style={{ color: theme.text }}>{t("fusion.selectHint")}</Text>
    <Text style={{ color: theme.muted }}>{t("fusion.coverageHint")}</Text>
    <Pressable disabled={busy} onPress={() => void choose()} style={{ padding: 14, backgroundColor: theme.card, borderRadius: 10 }}><Text style={{ color: theme.brand }}>{t("fusion.choose")}</Text></Pressable>
    {selected.map((file, index) => <View key={`${file.name}-${index}`} style={{ flexDirection: "row", gap: 12, alignItems: "center", padding: 10, backgroundColor: theme.card, borderRadius: 12 }}>
      {/\.(jpe?g|png|webp|gif|heic|heif|avif)$/i.test(file.name) ? <Image source={{ uri: file.uri }} contentFit="cover" style={{ width: 72, height: 72, borderRadius: 8 }} accessibilityLabel={file.name} /> : <View style={{ width: 72, height: 72, justifyContent: "center", alignItems: "center" }}><Text style={{ color: theme.muted }}>{t("fusion.resource")}</Text></View>}
      <View style={{ flex: 1, gap: 5 }}><Text style={{ color: theme.text }}>{file.name}</Text><Text style={{ color: theme.muted }}>{t("fusion.verifiedSize", { size: (file.size / 1048576).toFixed(1) })}</Text></View>
    </View>)}
    <Pressable disabled={busy || !selected.length} onPress={() => void send()} style={{ padding: 14, backgroundColor: busy || !selected.length ? theme.border : theme.brand, borderRadius: 10 }}><Text style={{ color: "#fff", textAlign: "center" }}>{t("fusion.send")}</Text></Pressable>
    {busy ? <View style={{ flexDirection: "row", gap: 14 }}><ActivityIndicator /><Pressable onPress={() => void cancel()}><Text style={{ color: theme.brand }}>{t("common.cancel")}</Text></Pressable></View> : null}
    {message ? <Text accessibilityLiveRegion="polite" style={{ color: theme.text }}>{message}</Text> : null}
    {error ? <Text accessibilityLiveRegion="assertive" style={{ color: "#c44" }}>{error}</Text> : null}
    {job ? <><Text style={{ color: theme.text }}>{t("fusion.summary", { state: t(`fusion.state.${job.state}`, { defaultValue: job.state }), copied: job.copied, duplicate: job.duplicate, failed: job.failed, pending: job.pending })}</Text>{[...job.issues, ...job.livePhotoIssues].map((issue, i) => <Text key={i} style={{ color: "#c44" }}>{issue}</Text>)}<Text style={{ color: theme.muted }}>{t("fusion.verifiedCoverage")}</Text></> : null}
  </ScrollView></SafeAreaView>;
}
