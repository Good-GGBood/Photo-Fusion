import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useTheme } from "@/theme";
import { useTranslation } from "react-i18next";
import { embeddedMediaUrl, endpoints, mediaHeaders, useApiClient } from "@librephotos/api-client";
import { MotionHoldContext } from "./MotionPreview";
import { MotionGlyph } from "@/components/MediaBadge";
import { tokenStorage } from "@/lib/tokenStorage";
import { serverAddress } from "@/lib/apiClient";
import { VideoSlide } from "./VideoSlide";

type SlideProps = { width: number; height: number; top: number; left?: number; visible?: boolean; motion?: boolean };

/** Keep the still mounted while clip metadata arrives or focus moves away. */
export function LivePhotoSlide({ uri, base, photoHash, children, ...props }: SlideProps & {
  uri?: string;
  base?: string;
  photoHash?: string | null;
  children: ReactNode;
}) {
  const [held, setHeld] = useState(false);
  return <View style={{ width: props.width, height: props.height }}>
    <MotionHoldContext.Provider value={setHeld}>{children}</MotionHoldContext.Provider>
    {held ? null : uri && photoHash && base ? (
      <LivePhotoControls key={JSON.stringify([base, photoHash, uri])}
        {...props} base={base} uri={uri} photoHash={photoHash} />
    ) : props.motion && props.visible !== false ? (
      <MotionLabel top={props.top} left={props.left} />
    ) : null}
  </View>;
}

// Locate the mark inside the contained photo, including wide panoramas and
// pillarboxed portraits. Skip the first few pixels along the image edge.
export function motionPosition(width: number, height: number, ratio?: number | null) {
  const aspect = ratio && Number.isFinite(ratio) && ratio > 0 ? ratio : width / height;
  return {
    left: Math.min(Math.max(0, width - 100), 9 + Math.max(0, (width - height * aspect) / 2)),
    top: Math.min(Math.max(0, height - 32), 7 + Math.max(0, (height - width / aspect) / 2)),
  };
}

function Mark() {
  const theme = useTheme();
  const { t } = useTranslation();
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6,
    height: 24, borderRadius: 5, backgroundColor: theme.card + "ed" }}>
    <MotionGlyph color={theme.brand} />
    <Text maxFontSizeMultiplier={1.2} style={{ color: theme.text, fontSize: 13, fontWeight: "500" }}>
      {t("fusion.sendPhotos.motion")}
    </Text>
  </View>;
}

export function MotionLabel({ top, left = 9 }: { top: number; left?: number }) {
  return <View pointerEvents="none" testID="viewer-motion-label" style={{ position: "absolute", top, left }}>
    <Mark />
  </View>;
}

/** Only the visible, focused photo with a confirmed clip owns a player. */
function LivePhotoControls({ uri, base, photoHash, width, height, top, left = 9, visible = true }: SlideProps & {
  base: string; uri: string; photoHash: string;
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
  if (!visible && !playing && !loading) return null;
  return <View pointerEvents="box-none" style={{ position: "absolute", left: 0, top: 0, width, height, backgroundColor: playing ? "#000" : "transparent" }}>
    {playing ? <VideoSlide uri={uri} posterUri={null} headers={session.headers}
      width={width} height={height} active fullscreenEnabled={false} testID="viewer-live-video"
      onEnd={stop} onError={fail} onReady={ready} onBackground={stop} /> : null}
    <View pointerEvents="box-none" style={{ position: "absolute", top: playing || loading || failed ? 9 : top, left: playing || loading || failed ? 9 : left, right: 9, alignItems: "flex-start" }}>
      <Pressable testID="viewer-live-toggle" accessibilityRole="button"
        accessibilityLabel={t(playing || loading ? "fusion.livePhoto.backToPhoto" : failed ? "fusion.livePhoto.retry" : "fusion.livePhoto.play")}
        onPress={playing || loading ? stop : () => void play()}
        hitSlop={10}>
        {playing || loading || failed ? (
          <Text style={{ color: "#fff", fontSize: 14, padding: 10, borderRadius: 8, backgroundColor: "rgba(0,0,0,0.7)" }}>
            {t(playing || loading ? "fusion.livePhoto.backToPhoto" : "fusion.livePhoto.retry")}
          </Text>
        ) : <Mark />}
      </Pressable>
      {loading ? <View style={{ marginTop: 8, padding: 10, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: "rgba(0,0,0,0.65)", borderRadius: 10 }}>
        <ActivityIndicator color="#fff" /><Text style={{ color: "#fff" }}>{t("fusion.livePhoto.loading")}</Text>
      </View> : null}
      {failed ? <Text testID="viewer-live-error" accessibilityLiveRegion="polite" style={{ marginTop: 8, padding: 10, borderRadius: 10, color: "#fff", backgroundColor: "rgba(0,0,0,0.75)" }}>{t("fusion.livePhoto.failed")}</Text> : null}
    </View>
  </View>;
}
