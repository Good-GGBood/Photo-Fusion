import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { ActivityIndicator, AppState, NativeModules, StyleSheet, View } from "react-native";
import { useVideoPlayer, VideoView } from "expo-video";
import { embeddedMediaUrl, endpoints, mediaHeaders, useApiClient } from "@librephotos/api-client";
import { serverAddress } from "@/lib/apiClient";
import { tokenStorage } from "@/lib/tokenStorage";
import { Icon } from "@/components/Icon";

export type MotionSource = { deviceId?: string; base?: string; hash?: string | null };
type Source = { uri: string; headers?: Record<string, string> };
type PreviewProps = MotionSource & { stop: () => void };

// Scoped to a single pager cell. Releasing, cancelling, losing focus and
// backgrounding all unmount the preview and restore that cell's badge.
export const MotionHoldContext = createContext<((held: boolean) => void) | null>(null);

// A player only exists while a live item is being held. Mount the remote
// branch separately so the offline phone gallery needs no API provider.
export function MotionPreview(props: PreviewProps) {
  const { stop } = props;
  const setHeld = useContext(MotionHoldContext);
  useLayoutEffect(() => {
    if (!setHeld) return;
    setHeld(true);
    return () => setHeld(false);
  }, [setHeld]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", state => { if (state !== "active") stop(); });
    return () => sub.remove();
  }, [stop]);
  return <View pointerEvents="none" testID="motion-hold" style={StyleSheet.absoluteFill}>
    {props.deviceId && /^\d+$/.test(props.deviceId) && NativeModules.PhotoFusionSend?.createMotionPreview
      ? <DeviceClip {...props} deviceId={props.deviceId} /> : props.hash && props.base
        ? <ComputerClip {...props} hash={props.hash} base={props.base} /> : <Hint failed />}
  </View>;
}

function DeviceClip(props: PreviewProps & { deviceId: string }) {
  const [source, setSource] = useState<Source | null>();
  useEffect(() => {
    const bridge = NativeModules.PhotoFusionSend;
    let active = true;
    let id: string | undefined;
    void bridge?.createMotionPreview?.(props.deviceId).then(file => {
      if (!active) { bridge.releaseMotionPreview?.(file.id); return; }
      id = file.id;
      setSource({ uri: file.uri });
    }).catch(() => { if (active) setSource(null); });
    return () => {
      active = false;
      if (id) bridge?.releaseMotionPreview?.(id);
    };
  }, [props.deviceId]);
  if (source === null && props.hash && props.base) return <ComputerClip {...props} hash={props.hash} base={props.base} />;
  return source ? <Player source={source} /> : <Hint failed={source === null} />;
}

function ComputerClip({ base, hash }: PreviewProps & { base: string; hash: string }) {
  const client = useApiClient();
  const [source, setSource] = useState<Source | null>();
  useEffect(() => {
    let active = true;
    async function resolve() {
      if (serverAddress() !== base) return null;
      const detail = await endpoints.fetchPhotoDetails(client, hash);
      if (!active || detail.image_hash !== hash || detail.video) return null;
      const clip = detail.embedded_media.find(m => m.type === "video" && m.id.length <= 256 &&
        /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/.test(m.id));
      if (!clip) return null;
      const token = await tokenStorage.getAccessToken();
      if (!active || !token || serverAddress() !== base) return null;
      return { uri: embeddedMediaUrl(base, clip.id), headers: mediaHeaders(token) };
    }
    void resolve().then(result => { if (active) setSource(result); }).catch(() => { if (active) setSource(null); });
    return () => { active = false; };
  }, [client, hash, base]);
  return source ? <Player source={source} /> : <Hint failed={source === null} />;
}

function Hint({ failed }: { failed: boolean }) {
  return <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}>
    {failed ? <View testID="motion-unavailable" style={{ backgroundColor: "#0009", borderRadius: 18, padding: 8 }}>
      <Icon name="offline" size={20} color="white" />
    </View> : <ActivityIndicator color="#fff" />}
  </View>;
}

function Player({ source }: { source: Source }) {
  const [ready, setReady] = useState(false);
  const player = useVideoPlayer(source, instance => {
    instance.loop = true;
    instance.muted = false;
  });
  const [error, setError] = useState(() => player.status === "error");
  useEffect(() => {
    const sub = player.addListener("statusChange", e => {
      if (e.status === "error") setError(true);
    });
    const timeout = setTimeout(() => { if (player.status !== "readyToPlay") setError(true); }, 8000);
    if (player.status !== "error" && (!AppState.currentState || AppState.currentState === "active")) player.play();
    return () => { clearTimeout(timeout); sub.remove(); };
  }, [player]);
  if (error) return <Hint failed />;
  return <>
    <VideoView testID="motion-preview-player" player={player} nativeControls={false}
      surfaceType="textureView" allowsPictureInPicture={false} contentFit="contain"
      onFirstFrameRender={() => setReady(true)} style={[StyleSheet.absoluteFill, { opacity: ready ? 1 : 0 }]} />
    {!ready && <Hint failed={false} />}
  </>;
}
