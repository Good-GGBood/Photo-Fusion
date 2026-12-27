import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Modal, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import WebView from "react-native-webview";
import { useTranslation } from "react-i18next";
import { useTheme } from "@/theme";
import type { PhotoMapGroup } from "./map-html";

// A public sample is the only automatic request. No photo data leaves the
// gallery unless the user chooses a specific coordinate in the native list.
export function pointUri(group?: PhotoMapGroup) {
  const base = "https://uri.amap.com/marker?position=";
  const sample = base + "120.155,30.251&name=" + encodeURIComponent("杭州西湖") + "&coordinate=gaode&callnative=0";
  if (!group) return sample;
  const { longitude, latitude } = group;
  if (!Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
      !Number.isFinite(latitude) || Math.abs(latitude) > 90) return sample;
  return base + longitude.toFixed(6) + "," + latitude.toFixed(6)
    + "&name=" + encodeURIComponent("拍摄地点") + "&coordinate=wgs84&callnative=0";
}

// All navigation goes through this filter, including deep links which the
// default origin whitelist would otherwise forward to external applications.
export const isAmapPage = (url: string) => /^https:\/\/(?:uri|m|www)\.amap\.com\//i.test(url);

export function AmapOnline({ groups, close, select, configure }: {
  groups: readonly PhotoMapGroup[];
  close: () => void;
  select?: (item: PhotoMapGroup) => void;
  configure?: () => void;
}) {
  const { i18n } = useTranslation();
  const theme = useTheme();
  const zh = i18n.language?.startsWith("zh") ?? true;
  const tr = (cn: string, en: string) => zh ? cn : en;
  const [chosen, choose] = useState<string>();
  const [picker, showPicker] = useState(false);
  const [revision, reload] = useState(0);
  const [failed, fail] = useState(false);
  const [loading, load] = useState(true);
  const active = groups.find(item => item.key === chosen);
  const uri = pointUri(active);
  const source = useMemo(() => ({ uri }), [uri]);
  const action = { color: theme.brand, fontSize: 15, fontWeight: "600" } as const;
  const button = { minHeight: 44, justifyContent: "center", paddingHorizontal: 10 } as const;
  function change(item?: PhotoMapGroup) {
    showPicker(false);
    if (item?.key === active?.key && !failed) return;
    choose(item?.key);
    fail(false);
    load(true);
    reload(n => n + 1);
  }
  function back() {
    if (picker) showPicker(false);
    else close();
  }
  return <Modal visible animationType="slide" onRequestClose={back}>
    <SafeAreaView testID="amap-online" style={{ flex: 1, backgroundColor: theme.background }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4 }}>
        <Pressable accessibilityRole="button" testID="amap-close" onPress={back} style={button}>
          <Text style={action}>{tr("‹ 返回", "‹ Back")}</Text>
        </Pressable>
        <Text numberOfLines={1} style={{ flex: 1, textAlign: "center", color: theme.text, fontWeight: "700", fontSize: 17 }}>
          {picker ? tr("拍摄地点", "Photo locations") : tr("高德地图", "AMap")}
        </Text>
        {configure && !picker ?
          <Pressable accessibilityRole="button" testID="amap-native" onPress={configure} style={button}>
            <Text style={action}>{tr("原生版", "SDK")}</Text>
          </Pressable> :
          <Pressable accessibilityRole="button" testID="amap-refresh" style={button} onPress={() => {
            if (picker) showPicker(false);
            else { fail(false); load(true); reload(n => n + 1); }
          }}>
            <Text style={action}>{picker ? tr("取消", "Cancel") : tr("刷新", "Reload")}</Text>
          </Pressable>}
      </View>
      <View style={{ flex: 1 }}>
        {!failed ? <WebView key={revision + uri} testID="amap-web" source={source}
          originWhitelist={["*"]} onShouldStartLoadWithRequest={r => isAmapPage(r.url)}
          setSupportMultipleWindows onOpenWindow={() => {}} javaScriptCanOpenWindowsAutomatically={false}
          geolocationEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false} mixedContentMode="never"
          sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} domStorageEnabled
          onError={() => fail(true)} onRenderProcessGone={() => fail(true)}
          onLoadStart={() => load(true)} onLoadEnd={() => load(false)}
          style={{ flex: 1, backgroundColor: theme.card }} /> :
          <View style={{ flex: 1, justifyContent: "center", alignItems: "center", gap: 12, padding: 24 }}>
            <Text style={{ color: theme.text }}>{tr("高德地图加载失败，请检查网络。", "Check your connection to AMap.")}</Text>
            <Pressable testID="amap-retry" style={button} onPress={() => change(active)}>
              <Text style={action}>{tr("重试", "Retry")}</Text>
            </Pressable>
          </View>}
        {loading && !failed && <ActivityIndicator pointerEvents="none" color={theme.brand}
          style={{ position: "absolute", left: 0, right: 0, top: "40%" }} />}
        {picker && <View style={{ position: "absolute", inset: 0, backgroundColor: theme.background }}>
          <Text style={{ color: theme.muted, marginHorizontal: 16, marginVertical: 12, lineHeight: 20 }}>
            {tr("点选后仅将该地点的坐标发给高德，不发送照片、文件名或相册信息。",
              "Selecting a location sends its coordinates to AMap. Photos, names and album information stay private.")}
          </Text>
          <FlatList data={groups} keyExtractor={item => item.key}
            ListHeaderComponent={<Pressable onPress={() => change()} style={{ padding: 16 }}>
              <Text style={action}>{tr("杭州西湖 · 示例", "West Lake · Demo")}</Text>
            </Pressable>}
            renderItem={({ item, index }) => <Pressable testID={"amap-place-" + index}
              onPress={() => change(item)} style={{ padding: 16, borderTopWidth: 1, borderColor: theme.border }}>
              <Text numberOfLines={1} style={{ color: theme.text, fontWeight: "600" }}>
                {item.title || item.latitude.toFixed(4) + ", " + item.longitude.toFixed(4)}
              </Text>
              <Text style={{ color: theme.muted }}>{tr(item.ids.length + " 张照片", item.ids.length + " photos")}</Text>
            </Pressable>} />
        </View>}
      </View>
      {!picker && <View style={{ flexDirection: "row", alignItems: "center", padding: 6 }}>
        <Text numberOfLines={1} style={{ flex: 1, color: theme.text, marginLeft: 8, fontWeight: "600" }}>
          {active ? active.title || tr("拍摄地点", "Photo location") : tr("杭州西湖 · 示例", "West Lake · Demo")}
        </Text>
        {groups.length > 0 && <Pressable testID="amap-places" accessibilityRole="button"
          style={button} onPress={() => showPicker(true)}>
          <Text style={action}>{tr("选地点", "Places")}</Text>
        </Pressable>}
        {active && select && <Pressable accessibilityRole="button" testID="amap-photos"
          onPress={() => { close(); select(active); }}
          style={[button, { backgroundColor: theme.brand, borderRadius: 12 }]}>
          <Text style={[action, { color: theme.onBrand }]}>{tr("看照片", "Photos")} · {active.ids.length}</Text>
        </Pressable>}
      </View>}
    </SafeAreaView>
  </Modal>;
}
