import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { embeddedMediaUrl, endpoints, mediaHeaders, useApiClient } from "@librephotos/api-client";
import { Icon } from "@/components/Icon";
import { tokenStorage } from "@/lib/tokenStorage";
import { serverAddress } from "@/lib/apiClient";
import { VideoSlide } from "./VideoSlide";

type SlideProps = { base: string; width: number; height: number; top: number };

/** Keep the still mounted while clip metadata arrives or focus moves away. */
export function LivePhotoSlide({ uri, photoHash, children, ...props }: SlideProps & {
  uri?: string;
  photoHash: string | null;
  children: ReactNode;
}) {
  return <View style={{ width: props.width, height: props.height }}>
    {children}
    {uri && photoHash ? (
      <LivePhotoControls key={JSON.stringify([props.base, photoHash, uri])}
        {...props} uri={uri} photoHash={photoHash} />
    ) : null}
  </View>;
}

/** Only the visible, focused photo with a confirmed clip owns a player. */
function LivePhotoControls({ uri, base, photoHash, width, height, top }: SlideProps & {
  uri: string; photoHash: string;
}) {
  const { t } = useTranslation();
  const client = useApiClient();
  const [session, setSession] = useState<{ headers: Record<string, string> } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  const attempt = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const stop = useCallback(() => {
    attempt.current++;
    setSession(null);
    setLoading(false);
  }, []);
  const fail = useCallback(() => { stop(); setFailed(true); }, [stop]);
  const ready = useCallback(() => setLoading(false), []);
  const play = useCallback(async () => {
    const id = ++attempt.current;
    setFailed(false);
    setLoading(true);
    try {
      if (serverAddress() !== base) { fail(); return; }
      // The API client's existing single-flight auth refresh also covers long
      // idle viewers. Native media requests cannot refresh a five-minute JWT.
      const detail = await endpoints.fetchPhotoDetails(client, photoHash);
      if (!mounted.current || attempt.current !== id) return;
      if (serverAddress() !== base || detail.image_hash !== photoHash || detail.video ||
        !detail.embedded_media.some(media => media.type === "video" && embeddedMediaUrl(base, media.id) === uri)) {
        fail(); return;
      }
      const token = await tokenStorage.getAccessToken();
      if (!mounted.current || attempt.current !== id) return;
      if (serverAddress() !== base) { fail(); return; }
      setSession({ headers: mediaHeaders(token) });
    } catch {
      if (mounted.current && attempt.current === id) fail();
    }
  }, [base, client, fail, photoHash, uri]);
  const playing = session !== null;
  return <View pointerEvents="box-none" style={{ position: "absolute", left: 0, top: 0, width, height, backgroundColor: playing ? "#000" : "transparent" }}>
    {playing ? <VideoSlide uri={uri} posterUri={null} headers={session.headers}
      width={width} height={height} active fullscreenEnabled={false} testID="viewer-live-video"
      onEnd={stop} onError={fail} onReady={ready} onBackground={stop} /> : null}
    <View pointerEvents="box-none" style={{ position: "absolute", top, left: 16, right: 16, alignItems: "flex-start" }}>
      <Pressable testID="viewer-live-toggle" accessibilityRole="button"
        accessibilityLabel={t(playing || loading ? "fusion.livePhoto.backToPhoto" : failed ? "fusion.livePhoto.retry" : "fusion.livePhoto.play")}
        onPress={playing || loading ? stop : () => void play()}
        style={{ minHeight: 44, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 22, backgroundColor: "rgba(0,0,0,0.65)" }}>
        <Icon name={playing || loading ? "photo" : "play"} color="#fff" size={20} />
        <Text style={{ color: "#fff", fontSize: 14 }}>{t(playing || loading ? "fusion.livePhoto.backToPhoto" : failed ? "fusion.livePhoto.retry" : "fusion.livePhoto.play")}</Text>
      </Pressable>
      {loading ? <View style={{ marginTop: 8, padding: 10, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(0,0,0,0.65)", borderRadius: 10 }}>
        <ActivityIndicator color="#fff" /><Text style={{ color: "#fff" }}>{t("fusion.livePhoto.loading")}</Text>
      </View> : null}
      {failed ? <Text testID="viewer-live-error" accessibilityLiveRegion="polite" style={{ marginTop: 8, padding: 10, borderRadius: 10, color: "#fff", backgroundColor: "rgba(0,0,0,0.75)" }}>{t("fusion.livePhoto.failed")}</Text> : null}
    </View>
  </View>;
}
