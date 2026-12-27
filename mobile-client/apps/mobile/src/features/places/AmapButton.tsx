import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, Modal, NativeModules, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { useTheme } from "@/theme";
import { AmapOnline } from "./AmapOnline";
import type { PhotoMapGroup } from "./map-html";

type Identity = { supported: boolean; name: string; sha1: string };
type Bridge = {
  identity(): Promise<Identity>;
  open(key: string, rows: number[][], zh: boolean, consent: boolean): Promise<number>;
  read(edition: string, offset: number, length: number): Promise<string>;
};
function mapBridge(value: unknown): value is Bridge {
  return !!value && typeof value === "object" && "identity" in value && typeof value.identity === "function"
    && "open" in value && typeof value.open === "function" && "read" in value && typeof value.read === "function";
}
const bridge: unknown = NativeModules.PhotoFusionMap;
export const nativeMaps = mapBridge(bridge) ? bridge : undefined;
export const validMapKey = (key: string) => /^[a-zA-Z0-9]{32}$/.test(key);
const stored = "fusion.amap.android.v1";
export function AmapButton({ groups, onSelect }: {
  groups: readonly PhotoMapGroup[];
  onSelect?: (group: PhotoMapGroup) => void;
}) {
  const theme = useTheme();
  const { i18n } = useTranslation();
  const zh = i18n.language?.startsWith("zh") ?? true;
  const tr = (cn: string, en: string) => zh ? cn : en;
  const [identity, setIdentity] = useState<Identity>();
  const [online, showOnline] = useState(false);
  const [visible, show] = useState(false);
  const [key, setKey] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  if (Platform.OS !== "android") return null;
  const close = () => { setKey(""); show(false); };
  async function open(value: string) {
    if (!nativeMaps || !validMapKey(value)) return;
    setBusy(true);
    try {
      close();
      const index = await nativeMaps.open(value, groups.map(g => [g.latitude, g.longitude, g.ids.length]), zh, true);
      if (groups[index]) onSelect?.(groups[index]);
    } catch {
      setError(true);
      show(true);
    } finally { setBusy(false); }
  }
  async function configure(edit: boolean) {
    if (busy) return;
    setError(false);
    setBusy(true);
    showOnline(false);
    try {
      const info = await nativeMaps?.identity();
      setIdentity(info);
      const saved = info?.supported ? await SecureStore.getItemAsync(stored) : null;
      if (!edit && saved && validMapKey(saved)) await open(saved);
      else if (!edit) showOnline(true);
      else { setKey(saved ?? ""); show(true); }
    } catch { setError(true); show(true); }
    finally { setBusy(false); }
  }
  async function confirm() {
    try {
      await SecureStore.setItemAsync(stored, key.trim());
      await open(key.trim());
    } catch { setError(true); }
  }
  async function forget() {
    try { await SecureStore.deleteItemAsync(stored); close(); }
    catch { setError(true); }
  }
  const link = { color: theme.brand, fontWeight: "600" } as const;
  const body = { color: theme.text, lineHeight: 21 };
  return <>
    <Pressable accessibilityRole="button" accessibilityHint={tr("长按管理密钥", "Hold to manage the key")}
      testID="amap-open" disabled={busy} onPress={() => void configure(false)} onLongPress={() => void configure(true)}
      style={{ paddingHorizontal: 12, minHeight: 42, justifyContent: "center", borderRadius: 14, backgroundColor: theme.card }}>
      <Text style={link}>{tr("高德", "AMap")}</Text>
    </Pressable>
    {online && <AmapOnline groups={groups} close={() => showOnline(false)} select={onSelect}
      configure={identity?.supported ? () => void configure(true) : undefined} />}
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: "#0008", justifyContent: "center", alignItems: "center", padding: 20 }}>
        <View style={{ width: "100%", maxWidth: 410, maxHeight: "88%", backgroundColor: theme.card, borderRadius: 22 }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, padding: 20 }}>
            <Text style={{ fontWeight: "700", fontSize: 19, color: theme.text }}>{tr("高德地图", "AMap")} · 10.1.700</Text>
            {error && <Text accessibilityRole="alert" style={body}>{tr("启动失败，请检查密钥、网络和设备支持。", "Check the key, network and device.")}</Text>}
            {!identity?.supported ? <Text testID="amap-unsupported" style={body}>{tr(
              "高德此版本仅适用于 ARM 安卓设备。可以继续使用本地离线地图。", "This SDK requires ARM Android. The local offline map is available.")}</Text> :
              <>
                <Text style={body}>{tr("首次使用请填写与下方包名和签名匹配的 Android Key。可在高德地图右上角下载离线城市。", "Use an Android Key for the package and signing certificate below. Offline cities are available in the map toolbar.")}</Text>
                <Text selectable style={{ color: theme.muted, fontSize: 12 }}>{identity.name}{"\n"}SHA-1 · {identity.sha1}</Text>
                <Pressable onPress={() => void Linking.openURL("https://lbs.amap.com/api/android-sdk/guide/create-project/get-key")}>
                  <Text style={link}>{tr("申请 Android Key ↗", "Get an Android Key ↗")}</Text>
                </Pressable>
                <TextInput value={key} onChangeText={setKey} placeholder="Android Key" placeholderTextColor={theme.muted}
                  autoCorrect={false} autoCapitalize="none" secureTextEntry autoComplete="off" maxLength={32}
                  style={{ borderWidth: 1, borderColor: theme.border, borderRadius: 12, padding: 12, color: theme.text }} />
                <Text style={{ color: theme.muted, lineHeight: 19, fontSize: 13 }}>{tr(
                  "开启后高德 SDK 会处理照片坐标，可能联网获取地图及收集设备和网络信息。相册不向它提供照片文件。密钥安全保存在本机，长按「高德」可清除。",
                  "AMap processes coordinates and may access the network and collect device and network data. No photo files are shared. Hold AMap to remove the locally secured key.")}</Text>
                <Pressable onPress={() => void Linking.openURL("https://lbs.amap.com/pages/privacy/")}>
                  <Text style={link}>{tr("高德开放平台隐私权政策 ↗", "AMap privacy policy ↗")}</Text>
                </Pressable>
                <Pressable disabled={!validMapKey(key.trim()) || busy} onPress={() => void confirm()}
                  style={{ backgroundColor: theme.brand, padding: 13, borderRadius: 13, opacity: validMapKey(key.trim()) ? 1 : 0.45 }}>
                  <Text style={{ color: theme.onBrand, fontWeight: "700", textAlign: "center" }}>{tr("同意并打开地图", "Agree and open")}</Text>
                </Pressable>
              </>}
            <Pressable accessibilityRole="button" testID="amap-use-web" onPress={() => { close(); showOnline(true); }}>
              <Text style={link}>{tr("在相册内查看高德在线地图", "View AMap online in the gallery")}</Text>
            </Pressable>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Pressable testID="amap-close" onPress={close} style={{ paddingVertical: 12 }}><Text style={link}>{tr("返回", "Back")}</Text></Pressable>
              {identity?.supported && <Pressable onPress={() => void forget()}><Text style={link}>{tr("清除密钥", "Remove key")}</Text></Pressable>}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  </>;
}
