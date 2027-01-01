import { createContext, useContext, useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import type { VideoPlayer } from "expo-video";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/Icon";

function seconds(value: number) {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function clock(value: number) {
  const n = Math.floor(seconds(value));
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}

function seek(player: VideoPlayer, position: number) {
  player.currentTime = position;
}

// While a finger owns the timeline, stop the surrounding horizontal
// FlatList from turning a time adjustment into a page change.
export const VideoSeeking = createContext<(active: boolean) => void>(() => {});

const styles = StyleSheet.create({
  row: { position: "absolute", left: 10, right: 10, borderRadius: 24, backgroundColor: "rgba(18,18,20,0.84)",
    flexDirection: "row", alignItems: "center" },
  button: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  time: { color: "white", fontVariant: ["tabular-nums"], fontSize: 12 },
  track: { height: 48, flex: 1, justifyContent: "center", marginHorizontal: 10 },
  rail: { height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.35)" },
  fill: { height: 4, borderRadius: 2, backgroundColor: "white" },
  knob: { position: "absolute", width: 14, height: 14, marginLeft: -7, borderRadius: 7, backgroundColor: "white" },
});

// Only the active Android video owns a transport. Keep taps on the picture,
// the buttons and the seek track in separate hit areas, outside the decoder.
export function VideoTransport({ player, chrome, toggleChrome, fullscreen }: {
  player: VideoPlayer; chrome: boolean; toggleChrome: () => void; fullscreen: () => void;
}) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [playing, setPlaying] = useState(player.playing);
  const [duration, setDuration] = useState(() => seconds(player.duration));
  const [time, setTime] = useState(() => seconds(player.currentTime));
  const [preview, setPreview] = useState<number>();
  const [visible, show] = useState(true);
  const lockPager = useContext(VideoSeeking);
  const width = useRef(0);
  const drag = useRef<{ resume: boolean; duration: number } | null>(null);
  const at = (x: number, end: number) => Math.min(1, Math.max(0, x / Math.max(1, width.current))) * end;
  function finish(x?: number) {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    lockPager(false);
    setPreview(undefined);
    if (AppState.currentState && AppState.currentState !== "active") return;
    if (x !== undefined && Number.isFinite(x) && width.current > 0) {
      const target = at(x, active.duration);
      seek(player, target);
      setTime(target);
    }
    if (active.resume) player.play();
  }
  const seeking = preview !== undefined;
  useEffect(() => {
    const currentDrag = drag;
    function cancel() {
      if (currentDrag.current) lockPager(false);
      currentDrag.current = null;
    }
    const subscriptions = [
      player.addListener("playingChange", ({ isPlaying }) => setPlaying(isPlaying)),
      player.addListener("sourceLoad", event => setDuration(seconds(event.duration))),
      player.addListener("timeUpdate", event => {
        if (!currentDrag.current) setTime(seconds(event.currentTime));
        if (event.currentTime > 0) setDuration(seconds(player.duration));
      }),
      player.addListener("playToEnd", () => {
        setPlaying(false);
        setTime(seconds(player.duration));
        show(true);
      }),
      AppState.addEventListener("change", state => {
        if (state === "active") return;
        cancel();
        setPreview(undefined);
        show(true);
      }),
    ];
    return () => {
      cancel();
      subscriptions.forEach(s => s.remove());
    };
  }, [player, lockPager]);

  useEffect(() => {
    if (!visible || !playing || seeking) return;
    const timer = setTimeout(() => show(false), 3500);
    return () => clearTimeout(timer);
  }, [visible, playing, seeking]);

  const position = preview ?? time;
  const fraction = duration ? Math.min(1, position / duration) : 0;
  const progress = `${fraction * 100}%` as const;
  return <>
    <Pressable testID="video-surface" style={StyleSheet.absoluteFill} accessible={false}
      onPress={() => {
        if (visible || !chrome) toggleChrome();
        show(!visible);
      }} />
    {visible && <View style={[styles.row, { bottom: 10 + (chrome ? 0 : insets.bottom) }]}>
      <Pressable accessibilityRole="button" testID="video-toggle"
        accessibilityLabel={t(playing ? "viewer.pauseVideo" : "viewer.playVideo")}
        onPress={() => {
          if (player.playing) player.pause();
          else {
            if (duration && time >= duration) { seek(player, 0); setTime(0); }
            player.play();
          }
        }} style={styles.button}>
        <Icon name={playing ? "pause" : "play"} size={22} color="white" />
      </Pressable>
      <Text maxFontSizeMultiplier={1.4} style={styles.time} testID="video-clock">{clock(position)}</Text>
        <View testID="video-seek" style={styles.track} accessible accessibilityRole="adjustable"
          accessibilityLabel={t("viewer.seekVideo")} accessibilityState={{ disabled: !duration }}
          accessibilityValue={{ min: 0, now: Math.round(fraction * 100), max: 100, text: clock(position) + " / " + clock(duration) }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (!duration || seeking) return;
            const next = Math.max(0, Math.min(duration, time + (nativeEvent.actionName === "increment" ? 5 : -5)));
            seek(player, next);
            setTime(next);
          }}
          onLayout={event => { width.current = event.nativeEvent.layout.width; }}
          onStartShouldSetResponder={() => duration > 0}
          onResponderTerminationRequest={() => false}
          onResponderGrant={event => {
            lockPager(true);
            drag.current = { resume: player.playing, duration };
            player.pause();
            setPreview(at(event.nativeEvent.locationX, duration));
            return true;
          }}
          onResponderMove={event => {
            if (drag.current) setPreview(at(event.nativeEvent.locationX, drag.current.duration));
          }}
          onResponderRelease={event => finish(event.nativeEvent.locationX)}
          onResponderTerminate={() => finish()}>
          <View pointerEvents="none" style={styles.rail}>
            <View style={[styles.fill, { width: progress }]} />
          </View>
          <View pointerEvents="none" style={[styles.knob, { left: progress },
            seeking && { transform: [{ scale: 1.3 }] }]} />
        </View>
      <Text maxFontSizeMultiplier={1.4} style={styles.time} testID="video-duration">{clock(duration)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t("viewer.fullscreenVideo")}
        testID="video-fullscreen" style={styles.button} onPress={fullscreen}>
        <Icon name="fullscreen" size={20} color="white" />
      </Pressable>
    </View>}
  </>;
}
