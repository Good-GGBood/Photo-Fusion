import { useEffect, useRef, useState } from "react";
import { AppState, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { useTranslation } from "react-i18next";
import { VideoTransport } from "./VideoTransport";
import { Icon } from "@/components/Icon";

/**
 * A video slide, played with `expo-video`.
 *
 * `expo-video` is bundled in Expo Go, so this needs no dev build — the
 * constraint that rules out most native modules in this app (README "Dependency
 * constraints"). Its `VideoSource` accepts request headers, which React Native
 * needs because there is no shared cookie jar for `/media/` the way the web
 * frontend relies on.
 *
 * **Only the active slide mounts a player.** A pager window is up to 500 slides
 * and each `useVideoPlayer` is a real native player holding a decoder; mounting
 * them all would exhaust the device. Inactive video slides render their poster
 * with a play badge, which is also what the user actually wants to see while
 * swiping past.
 */
export function VideoSlide({
  uri,
  posterUri,
  headers,
  width,
  height,
  active,
  onTap,
  testID,
  onEnd,
  onError,
  onReady,
  onFirstFrame,
  onBackground,
  chrome,
  fullscreenEnabled = true,
  initialPosition = 0,
}: {
  uri: string;
  posterUri: string | null;
  headers: Record<string, string>;
  width: number;
  height: number;
  active: boolean;
  onTap?: () => void;
  testID?: string;
  onEnd?: () => void;
  onError?: (position: number) => void;
  onReady?: () => void;
  onFirstFrame?: () => void;
  chrome?: boolean;
  onBackground?: (position: number) => void;
  fullscreenEnabled?: boolean;
  initialPosition?: number;
}) {
  if (!active) {
    return (
      <VideoPoster
        testID={testID}
        posterUri={posterUri}
        headers={headers}
        width={width}
        height={height}
        onTap={onTap}
      />
    );
  }
  return (
    <ActiveVideo
      key={uri + JSON.stringify(headers)}
      testID={testID}
      uri={uri}
      headers={headers}
      width={width}
      height={height}
      onTap={onTap}
      onEnd={onEnd}
      onError={onError}
      onReady={onReady}
      onFirstFrame={onFirstFrame}
      posterUri={posterUri}
      chrome={chrome}
      onBackground={onBackground}
      fullscreenEnabled={fullscreenEnabled}
      initialPosition={initialPosition}
    />
  );
}

function PosterImage({ posterUri, headers, width, height, testID }: {
  posterUri: string | null; headers: Record<string, string>; width: number; height: number; testID?: string;
}) {
  const local = posterUri !== null && posterUri.startsWith("file://");
  const source = local ? { uri: posterUri } : posterUri && headers.Authorization ? { uri: posterUri, headers } : undefined;
  return <Image testID={testID} source={source} style={{ width, height }}
    contentFit="contain" cachePolicy={local ? "memory" : "disk"} transition={0} />;
}

function VideoPoster({
  posterUri,
  headers,
  width,
  height,
  onTap,
  testID,
}: {
  posterUri: string | null;
  headers: Record<string, string>;
  width: number;
  height: number;
  onTap?: () => void;
  testID?: string;
}) {
  const { t } = useTranslation();
  return (
    <Pressable
      onPress={onTap}
      accessibilityRole="button"
      accessibilityLabel={t("viewer.playVideo")}
      style={{ width, height, alignItems: "center", justifyContent: "center" }}
    >
      <PosterImage testID={testID} posterUri={posterUri} headers={headers} width={width} height={height} />
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          width: 64,
          height: 64,
          borderRadius: 32,
          backgroundColor: "rgba(0,0,0,0.5)",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="play" size={28} color="#ffffff" />
      </View>
      <Text
        style={{
          position: "absolute",
          bottom: height * 0.16,
          color: "rgba(255,255,255,0.85)",
          fontSize: 12,
        }}
      >
        {t("viewer.video")}
      </Text>
    </Pressable>
  );
}

function ActiveVideo({
  uri,
  posterUri,
  headers,
  width,
  height,
  onTap,
  testID,
  onEnd,
  onError,
  onReady,
  onFirstFrame,
  onBackground,
  chrome,
  fullscreenEnabled,
  initialPosition,
}: {
  uri: string;
  headers: Record<string, string>;
  width: number;
  height: number;
  onTap?: () => void;
  testID?: string;
  onEnd?: () => void;
  onError?: (position: number) => void;
  onReady?: () => void;
  onFirstFrame?: () => void;
  chrome?: boolean;
  onBackground?: (position: number) => void;
  fullscreenEnabled: boolean;
  initialPosition: number;
  posterUri: string | null;
}) {
  const video = useRef<VideoView>(null);
  const custom = Platform.OS === "android" && chrome !== undefined && !!onTap;
  const [started, setStarted] = useState(false);
  const player = useVideoPlayer({ uri, headers }, (instance) => {
    instance.loop = false;
    if (custom) instance.timeUpdateEventInterval = 0.125;
    instance.staysActiveInBackground = false;
    if (Number.isFinite(initialPosition) && initialPosition > 0) instance.currentTime = initialPosition;
  });

  useEffect(() => {
    // Subscribe before play so a fast failure or short Live clip cannot be lost.
    const end = player.addListener("playToEnd", () => onEnd?.());
    const status = player.addListener("statusChange", event => {
      if (event.status === "error") onError?.(player.currentTime);
      else if (event.status === "readyToPlay") onReady?.();
    });
    const app = AppState.addEventListener("change", next => {
      if (next !== "active") {
        player.pause();
        onBackground?.(player.currentTime);
      }
    });
    if (player.status === "error") onError?.(player.currentTime);
    else if (AppState.currentState === "active" || AppState.currentState === null) {
      player.play();
      if (player.status === "readyToPlay") onReady?.();
    }
    return () => {
      app.remove();
      status.remove();
      end.remove();
      // useVideoPlayer owns disposal; do not call native methods after release.
    };
  }, [player, onEnd, onError, onReady, onBackground]);

  return (
    <View style={{ width, height }}>
      <VideoView
        ref={video}
        pointerEvents={custom ? "none" : "auto"}
        testID={testID}
        player={player}
        onFirstFrameRender={() => { setStarted(true); onFirstFrame?.(); }}
        style={{ width, height }}
        contentFit="contain"
        nativeControls={!custom}
        fullscreenOptions={{ enable: fullscreenEnabled }}
        allowsPictureInPicture={false}
      />
      {posterUri && !started ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <PosterImage posterUri={posterUri} headers={headers} width={width} height={height} />
        </View>
      ) : null}
      {custom && <VideoTransport player={player} chrome={chrome} toggleChrome={onTap}
        fullscreen={() => { void video.current?.enterFullscreen().catch(() => {}); }} />}
    </View>
  );
}
