import { useMemo, useRef, type RefObject } from "react";
import { Linking } from "react-native";
import { useTranslation } from "react-i18next";
import WebView from "react-native-webview";
import { useTheme } from "@/theme";
import { nativeMaps } from "./AmapButton";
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
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const zh = i18n.language?.startsWith("zh") ?? true;
  const source = useMemo(() => ({
    html: mapHtml(groups, theme, t("placesMap.photos"), !!nativeMaps, zh, preview),
    baseUrl: "https://photofusion.local/",
  }), [groups, theme, t, zh, preview]);
  return <WebView ref={ref} testID="place-map-webview" source={source}
    applicationNameForUserAgent="PhotoFusionMobile/0.6.49"
    originWhitelist={["https://photofusion.local", "about:blank"]}
    onShouldStartLoadWithRequest={request => request.url === "about:blank" || request.url.startsWith("https://photofusion.local/")}
    javaScriptEnabled cacheEnabled domStorageEnabled={!!nativeMaps} sharedCookiesEnabled={false}
    thirdPartyCookiesEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false}
    allowUniversalAccessFromFileURLs={false} setSupportMultipleWindows={false}
    onError={onError} onRenderProcessGone={onError}
    onMessage={event => {
      const msg = parseMapMessage(event.nativeEvent.data);
      if (msg?.type === "atlas" && nativeMaps && (!preview || !msg.edition)) {
        const current = ref.current;
        const send = (data: string | null) => {
          if (ref.current === current) current?.injectJavaScript(
            "window.photoMapResult?.(" + msg.id + "," + JSON.stringify(data) + ");true;");
        };
        void nativeMaps.read(msg.edition, msg.offset, msg.length).then(send, () => send(null));
      } else if (msg?.type === "select") {
        const item = groups.find(g => g.key === msg.key);
        if (item) onSelect?.(item);
      } else if (msg?.type === "tileerror" || msg?.type === "tileready") onTileError?.(msg.type === "tileerror");
      else if (msg?.type === "attribution") void Linking.openURL("https://www.openstreetmap.org/copyright");
    }}
    style={{ flex: 1, backgroundColor: theme.card }} />;
}
