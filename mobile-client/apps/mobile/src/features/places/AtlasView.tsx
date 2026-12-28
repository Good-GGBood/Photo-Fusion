import { useMemo, useRef, type RefObject } from "react";
import { Linking, View, Text, Pressable, Alert } from "react-native";
import { useTranslation } from "react-i18next";
import WebView from "react-native-webview";
import { isDevice } from "expo-device";
import { useTheme } from "@/theme";
import { nativeMaps } from "./nativeMaps";
import { mapHtml, type PhotoMapGroup } from "./map-html";
import { parseMapMessage } from "./map-message";

export function AtlasView({ groups, web, onSelect, onError, onTileError, preview = false }: {
  groups: readonly PhotoMapGroup[];
  web?: RefObject<WebView | null>;
  onSelect?: (item: PhotoMapGroup) => void;
  onError?: () => void;
  onTileError?: (failed: boolean) => void;
  preview?: boolean;
}) {
  const internal = useRef<WebView>(null);
  const ref = web ?? internal;
  const picking = useRef(false);
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const zh = i18n.language?.startsWith("zh") ?? true;
  const source = useMemo(() => ({
    html: mapHtml(groups, theme, t("placesMap.photos"), !!nativeMaps, zh, preview),
    baseUrl: "https://photofusion.local/",
  }), [groups, theme, t, zh, preview]);
  return <View style={{ flex: 1 }}><WebView ref={ref} testID="place-map-webview" source={source}
    applicationNameForUserAgent="PhotoFusionMobile/0.6.55"
    originWhitelist={["https://photofusion.local", "about:blank"]}
    onShouldStartLoadWithRequest={request => request.url === "about:blank" || request.url.startsWith("https://photofusion.local/")}
    // The emulator's graphics bridge can stall the Android UI thread while
    // compositing successive canvas frames after returning from MapLibre.
    androidLayerType={isDevice === false ? "software" : undefined}
    setBuiltInZoomControls={false} setDisplayZoomControls={false}
    javaScriptEnabled cacheEnabled domStorageEnabled={!!nativeMaps} sharedCookiesEnabled={false}
    thirdPartyCookiesEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false}
    allowUniversalAccessFromFileURLs={false} setSupportMultipleWindows={false}
    onError={onError} onRenderProcessGone={onError}
    onMessage={event => {
      const msg = parseMapMessage(event.nativeEvent.data);
      if (msg?.type === "pick" && nativeMaps && !preview && !picking.current) {
        const current = ref.current;
        const reply = (size: number | null) => {
          if (ref.current === current) current?.injectJavaScript(
            "window.offlineFileResult?.(" + msg.id + "," + size + ");true;");
        };
        picking.current = true;
        void import("./pickMap").then(({ pickMap }) => pickMap((offset, bytes) => {
          if (!current || ref.current !== current) throw Error("Map closed");
          current.injectJavaScript("window.offlineFileChunk?.(" +
            msg.id + "," + offset + "," + JSON.stringify(bytes) + ");true;");
        })).then(reply, () => reply(null)).finally(() => { picking.current = false; });
      } else if (msg?.type === "install" && nativeMaps && !preview) {
        const current = ref.current;
        const reply = (result: number | null) => {
          if (current && current === ref.current) current.injectJavaScript(
            "window.offlineFileResult?.(" + msg.id + "," + result + ");true;");
        };
        void nativeMaps.install().then(reply, () => reply(null));
      } else if (msg?.type === "atlas" && nativeMaps) {
        const current = ref.current;
        const send = (data: string | null) => {
          if (ref.current === current) current?.injectJavaScript(
            "window.photoMapResult?.(" + msg.id + "," + JSON.stringify(data) + ");true;");
        };
        void nativeMaps.read(msg.z, msg.x, msg.y).then(send, () => send(null));
      } else if (nativeMaps && (msg?.type === "pack" || msg?.type === "render" || msg?.type === "save")) {
        const current = ref.current;
        const reply = (n: number | null) => {
          if (ref.current === current) current?.injectJavaScript("window.offlineFileResult?.(" + msg.id + "," + n + ");true;");
        };
        if (msg.type === "pack") {
          void nativeMaps.block(msg.token, msg.offset, msg.bytes).then(reply, () => reply(null));
        } else if (msg.type === "save" && preview) {
          reply(null);
        } else {
          const pins = msg.type === "save" ? [] : groups.map(g => [g.latitude, g.longitude, g.ids.length]);
          void nativeMaps.open(msg.token, msg.size, msg.type === "save", pins, zh, msg.lat, msg.lon, msg.zoom)
            .then(result => {
              const index = typeof result === "number" ? result : result.index;
              if (msg.type === "render" && current === ref.current && typeof result !== "number") {
                const camera = [result.lat, result.lon, result.zoom];
                if (camera.every(Number.isFinite)) current?.injectJavaScript(
                  "window.restorePhotoCamera?.(" + JSON.stringify(camera) + ");true;");
              }
              reply(index);
              if (msg.type === "render" && current === ref.current && Number.isSafeInteger(index) && groups[index]) {
                onSelect?.(groups[index]);
              }
            }, () => {
              reply(null);
              if (msg.type === "render") Alert.alert(zh ? "原生地图暂时无法打开" : "Native map unavailable");
            });
        }
      } else if (msg?.type === "select") {
        const item = groups.find(g => g.key === msg.key);
        if (item) onSelect?.(item);
      } else if (msg?.type === "tileerror" || msg?.type === "tileready") onTileError?.(msg.type === "tileerror");
      else if (msg?.type === "attribution") void Linking.openURL("https://www.openstreetmap.org/copyright");
    }}
    style={{ flex: 1, backgroundColor: theme.card }} />
    {nativeMaps && <Pressable testID="offline-native" accessibilityRole="button"
      onPress={() => ref.current?.injectJavaScript("window.renderOfflineMap?.();true;")}
      style={{ position: "absolute", top: 10, right: 10, backgroundColor: "#ffffffef",
        paddingHorizontal: 11, paddingVertical: 9, borderRadius: 10, elevation: 2 }}>
      <Text style={{ fontWeight: "600", fontSize: 13, color: "#14594e" }}>{zh ? "全屏地图" : "Full screen"}</Text>
    </Pressable>}
  </View>;
}
