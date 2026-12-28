import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { readCover, type CoverSource } from "./covers";
import { isRecord } from "@/lib/guards";
import { ActivityIndicator, DeviceEventEmitter, AppState, StyleSheet, Linking, View, Text, Pressable, Alert } from "react-native";
import { useTranslation } from "react-i18next";
import WebView from "react-native-webview";
import { useTheme } from "@/theme";
import { nativeMaps } from "./nativeMaps";
import { mapHtml, mapPayload, type PhotoMapGroup } from "./map-html";
import { parseMapMessage } from "./map-message";

type AtlasProps = {
  visible?: boolean;
  cover?: CoverSource;
  groups: readonly PhotoMapGroup[];
  web?: RefObject<WebView | null>;
  onSelect?: (item: PhotoMapGroup) => void;
  onTileError?: (failed: boolean) => void;
  preview?: boolean;
};

export function AtlasView(props: AtlasProps) {
  const theme = useTheme();
  const { i18n } = useTranslation();
  const zh = i18n.language?.startsWith("zh");
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const recover = useCallback(() => {
    if (attempt === 0) setAttempt(1);
    else setFailed(true);
  }, [attempt]);
  if (failed) return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 6 }}>
      <Text style={{ color: theme.muted }}>{zh ? "地图暂时无法显示" : "Map unavailable"}</Text>
      <Pressable testID="map-retry" accessibilityRole="button" style={{ padding: 12 }}
        onPress={() => { setAttempt(0); setFailed(false); }}>
        <Text style={{ color: theme.brand }}>{zh ? "重新加载地图" : "Reload map"}</Text>
      </Pressable>
    </View>
  );
  return <AtlasDocument key={attempt + ":" + theme.card + ":" + i18n.language} {...props} recover={recover} />;
}

function AtlasDocument({ groups, cover, web, onSelect, onTileError, preview = false, visible = true, recover }:
  AtlasProps & { recover: () => void }) {

  const internal = useRef<WebView>(null);
  const ref = web ?? internal;
  const picking = useRef(false);
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const zh = i18n.language?.startsWith("zh") ?? true;
  const [first] = useState(groups);
  const [ready, setReady] = useState(false);
  const [uncovered, setUncovered] = useState(false);
  const [painted, setPainted] = useState(false);
  const [active, setActive] = useState(AppState.currentState !== "background");
  const label = t("placesMap.photos");
  const source = useMemo(() => ({
    html: mapHtml(first, theme, label, !!nativeMaps, zh, preview),
    baseUrl: "https://photofusion.local/",
  }), [first, theme, label, zh, preview]);
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sent = useRef(first);
  const revision = useRef(0);
  const cached = useRef(new Map<string, string>());
  const requests = useRef(new Map<string, Promise<string | null>>());
  async function thumbnail(group: PhotoMapGroup, index: number) {
    const key = group.coverId ?? group.ids[0];
    const hit = cached.current.get(key);
    if (hit) return hit;
    const pending = requests.current.get(key);
    if (pending) return pending;
    const request = readCover(group, cover, "", index).catch(() => null);
    requests.current.set(key, request);
    const data = await request;
    requests.current.delete(key);
    if (data) {
      const cache = cached.current;
      if (cache.size >= 64) cache.delete(cache.keys().next().value ?? "");
      cache.set(key, data);
    }
    return data;
  }
  const broken = useRef(false);
  const fail = useCallback(() => {
    if (broken.current) return;
    broken.current = true;
    recover();
  }, [recover]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", state => setActive(state === "active"));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!visible || !active || painted) return;
    const timer = setTimeout(fail, 15000);
    return () => clearTimeout(timer);
  }, [visible, active, painted, fail]);
  useEffect(() => {
    if (!ready || !visible || !active || !ref.current || sent.current === groups) return;
    revision.current++;
    ref.current.injectJavaScript("window.updatePhotoGroups?.(" + mapPayload(groups) + "," + revision.current + ");true;");
    sent.current = groups;
  }, [ref, groups, ready, visible, active]);
  useEffect(() => {
    if (!ready || !visible || !active || !painted) return;
    // Detect a renderer that survived backgrounding but stopped responding.
    resumeTimer.current = setTimeout(fail, 15000);
    ref.current?.injectJavaScript("window.resumePhotoMap?.();true;");
    return () => clearTimeout(resumeTimer.current);
  }, [ready, ref, visible, active, painted, fail]);
  return <View style={{ flex: 1 }}><WebView ref={ref} testID="place-map-webview" source={source}
    applicationNameForUserAgent="PhotoFusionMobile/0.6.59"
    originWhitelist={["https://photofusion.local", "about:blank"]}
    onShouldStartLoadWithRequest={request => request.url === "about:blank" || request.url.startsWith("https://photofusion.local/")}
    setBuiltInZoomControls={false} setDisplayZoomControls={false}
    javaScriptEnabled cacheEnabled domStorageEnabled={!!nativeMaps} sharedCookiesEnabled={false}
    thirdPartyCookiesEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false}
    allowUniversalAccessFromFileURLs={false} setSupportMultipleWindows={false}
    onError={fail} onRenderProcessGone={fail} onContentProcessDidTerminate={fail}
    onMessage={event => {
      const msg = parseMapMessage(event.nativeEvent.data);
      if (msg?.type === "ready") {
        setReady(true);
      } else if (msg?.type === "painted") {
        clearTimeout(resumeTimer.current);
        setPainted(true);
      } else if (msg?.type === "cover" && nativeMaps && msg.revision === revision.current) {
        const current = ref.current;
        const group = sent.current[msg.index];
        if (!current || !group) return;
        void thumbnail(group, msg.index).then(data => {
          if (ref.current === current && revision.current === msg.revision) {
            current.injectJavaScript("window.showPhotoCover?.(" + msg.revision + "," + msg.index + "," +
              JSON.stringify(data) + ");true;");
          }
        });
      } else if (msg?.type === "covered" || msg?.type === "uncovered") {
        setUncovered(msg.type === "uncovered");
      } else if (msg?.type === "pick" && nativeMaps && !preview && !picking.current) {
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
          // Native full screen uses the same snapshot for covers and tap results.
          const listener = msg.type === "render" ? DeviceEventEmitter.addListener("PhotoFusionMapCover", (event: unknown) => {
            if (!isRecord(event) || event.token !== msg.token || typeof event.index !== "number" ||
              !Number.isSafeInteger(event.index) || !groups[event.index] || current !== ref.current) return;
            void readCover(groups[event.index], cover, msg.token, event.index).catch(() => null);
          }) : null;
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
            }).finally(() => listener?.remove());
        }
      } else if (msg?.type === "select") {
        const item = groups.find(g => g.key === msg.key);
        if (item) onSelect?.(item);
      } else if (msg?.type === "tileerror" || msg?.type === "tileready") onTileError?.(msg.type === "tileerror");
      else if (msg?.type === "attribution") void Linking.openURL("https://www.openstreetmap.org/copyright");
    }}
    style={{ flex: 1, backgroundColor: theme.card }} />
    {painted && uncovered && <Text pointerEvents="none" style={{ position: "absolute", top: 12,
      alignSelf: "center", paddingVertical: 4, paddingHorizontal: 8, borderRadius: 8, fontSize: 12,
      color: theme.text, backgroundColor: theme.card }}>
      {zh ? "此处暂无离线地图，试试缩小" : "No offline coverage here. Try zooming out."}
    </Text>}
    {!painted && <View pointerEvents="none" testID="map-loading"
      style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center", backgroundColor: theme.card, gap: 8 }]}>
      <ActivityIndicator color={theme.brand} />
      <Text style={{ fontSize: 13, color: theme.muted }}>{zh ? "正在加载地图…" : "Loading map…"}</Text>
    </View>}
  </View>;
}
