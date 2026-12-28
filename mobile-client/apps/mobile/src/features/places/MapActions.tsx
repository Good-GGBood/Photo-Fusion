import { useEffect, useState, type RefObject } from "react";
import { Linking, Modal, Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type WebView from "react-native-webview";
import { useTheme } from "@/theme";
import { nativeMaps } from "./nativeMaps";

const credit = () => void Linking.openURL("https://www.openstreetmap.org/copyright");

export function MapActions({ web }: { web: RefObject<WebView | null> }) {
  const theme = useTheme();
  const { i18n } = useTranslation();
  const zh = i18n.language?.startsWith("zh");
  const [open, setOpen] = useState(false);
  const [intro, setIntro] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setIntro(false), 6500);
    return () => clearTimeout(timer);
  }, []);
  const close = () => setOpen(false);
  const action = (id: string, title: string, script: string) => (
    <Pressable testID={id} accessibilityRole="button" onPress={() => {
      close();
      web.current?.injectJavaScript(script);
    }} style={{ minHeight: 48, justifyContent: "center" }}>
      <Text style={{ fontSize: 16, fontWeight: "500", color: theme.text }}>{title}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1 }}>
      {intro && <Text accessibilityRole="link" onPress={credit} numberOfLines={1}
        style={{ color: theme.muted, fontSize: 11, flexShrink: 1 }}>© OpenStreetMap</Text>}
      <Pressable testID="map-actions" accessibilityRole="button"
        accessibilityLabel={zh ? "地图选项与来源" : "Map options and credits"}
        onPress={() => setOpen(true)} style={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}>
        <Text style={{ color: theme.brand, fontSize: 24, fontWeight: "700" }}>⋯</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
          <Pressable testID="map-dismiss" accessibilityRole="button" accessibilityLabel={zh ? "关闭" : "Close"}
            onPress={close} style={{ position: "absolute", inset: 0, backgroundColor: "#0006" }} />
          <View style={{ width: "80%", maxWidth: 290, paddingVertical: 8, paddingHorizontal: 20,
            borderRadius: 18, backgroundColor: theme.card }}>
            {nativeMaps && action("offline-native", zh ? "全屏地图" : "Full screen", "window.renderOfflineMap?.();true;")}
            {nativeMaps && action("offline-manage", zh ? "管理离线区域" : "Manage offline regions",
              "document.querySelector('.pf-offline')?.click();true;")}
            <Pressable accessibilityRole="link" onPress={() => { close(); credit(); }}
              style={{ paddingVertical: 14, borderTopColor: theme.muted, borderTopWidth: nativeMaps ? 0.5 : 0 }}>
              <Text style={{ color: theme.brand, fontSize: 12 }}>© OpenStreetMap contributors · ODbL ↗</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}
