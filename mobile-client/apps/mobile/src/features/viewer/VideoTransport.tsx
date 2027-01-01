import { createContext, useContext, useEffect, useRef, useState } from "react";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { AppState, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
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

function setScrubbing(player: VideoPlayer, enabled: boolean) {
  player.scrubbingModeOptions = { scrubbingModeEnabled: enabled };
}

// While a finger owns the timeline, stop the surrounding horizontal
// FlatList from turning a time adjustment into a page change.
export const VideoSeeking = createContext<(active: boolean) => void>(() => {});

const styles = StyleSheet.create({
  row: { position: "absolute", left: 10, right: 10, borderRadius: 24, backgroundColor: "rgba(18,18,20,0.84)",
    flexDirection: "row", alignItems: "center" },
  button: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  time: { color: "white", fontVariant: ["tabular-nums"], fontSize: 12, textAlign: "center", minWidth: 34 },
  track: { height: 48, flex: 1, justifyContent: "center", marginHorizontal: 10 },
  rail: { overflow: "hidden", height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.35)" },
  fill: { width: "100%", height: 4, borderRadius: 2, backgroundColor: "white" },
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
  const trackWidth = useSharedValue(0);
  const progress = useSharedValue(duration ? Math.min(time / duration, 1) : 0);
  const fillStyle = useAnimatedStyle(() => ({ transform: [{ translateX: (progress.value - 1) * trackWidth.value }] }));
  const knobStyle = useAnimatedStyle(() => ({ transform: [{ translateX: progress.value * trackWidth.value }] }));
  const drag = useRef<{
    resume: boolean; duration: number; start: number; origin: number; width: number;
    position: number; lastSeek: number; sampled: boolean;
  } | null>(null);
  const pending = useRef<{ target: number; since: number } | null>(null);

  // A seek is asynchronous on Android. Ignore old position samples until the
  // new position can be reconciled, with a bound for coarse streams.
  function commit(position: number) {
    const target = Math.max(0, Math.min(duration, position));
    pending.current = { target, since: Date.now() };
    progress.set(duration ? target / duration : 0);
    setTime(target);
    seek(player, target);
  }
  function move(event: GestureResponderEvent, sample: boolean) {
    const active = drag.current;
    if (!active) return;
    const { pageX, locationX } = event.nativeEvent;
    const x = Number.isFinite(pageX) && Number.isFinite(active.origin) ? pageX - active.origin : locationX;
    if (!Number.isFinite(x)) return;
    const fraction = Math.min(1, Math.max(0, x / active.width));
    active.position = fraction * active.duration;
    progress.set(fraction);
    // Keep layout and accessibility announcements off the per-pixel path.
    setPreview(Math.floor(active.position));
    const now = Date.now();
    if (sample && now - active.lastSeek >= 120 && active.position < active.duration - 0.1) {
      active.lastSeek = now;
      if (!active.sampled) setScrubbing(player, true);
      active.sampled = true;
      seek(player, active.position);
    }
  }
  function finish(event?: GestureResponderEvent) {
    const active = drag.current;
    if (!active) return;
    if (event) move(event, false);
    drag.current = null;
    lockPager(false);
    setPreview(undefined);
    if (active.sampled) setScrubbing(player, false);
    if (AppState.currentState && AppState.currentState !== "active") return;
    if (event) commit(active.position);
    else if (active.sampled) commit(active.start);
    else progress.set(active.start / active.duration);
    if (active.resume) player.play();
  }
  const seeking = preview !== undefined;
  useEffect(() => {
    const currentDrag = drag;
    const fence = pending;
    function cancel() {
      if (currentDrag.current) lockPager(false);
      currentDrag.current = null;
      fence.current = null;
    }
    const subscriptions = [
      player.addListener("playingChange", ({ isPlaying }) => setPlaying(isPlaying)),
      player.addListener("sourceLoad", event => {
        if (seconds(event.duration)) setDuration(event.duration);
      }),
      player.addListener("timeUpdate", event => {
        if (currentDrag.current || !Number.isFinite(event.currentTime)) return;
        const next = seconds(event.currentTime);
        const recent = fence.current;
        if (recent) {
          const elapsed = Date.now() - recent.since;
          // A playing clip can legitimately advance during the guard interval.
          const advance = player.playing ? Math.max(0, elapsed) / 1000 : 0;
          if (elapsed >= 1800) fence.current = null;
          else if (next < recent.target - 0.12 || next > recent.target + advance + 0.15) return;
        }
        const length = seconds(player.duration);
        if (length) {
          setDuration(length);
          progress.set(Math.min(next / length, 1));
        }
        setTime(next);
      }),
      player.addListener("playToEnd", () => {
        const recent = fence.current;
        if (currentDrag.current || (recent && Date.now() - recent.since < 1800 &&
            recent.target < player.duration - 0.75 && player.currentTime < player.duration - 0.25)) return;
        fence.current = null;
        progress.set(1);
        setPlaying(false);
        setTime(seconds(player.duration));
        show(true);
      }),
      AppState.addEventListener("change", state => {
        if (state === "active") return;
        if (currentDrag.current?.sampled) setScrubbing(player, false);
        cancel();
        setPreview(undefined);
        show(true);
      }),
    ];
    return () => {
      cancel();
      subscriptions.forEach(s => s.remove());
    };
  }, [player, lockPager, progress]);

  useEffect(() => {
    if (!visible || !playing || seeking) return;
    const timer = setTimeout(() => show(false), 3500);
    return () => clearTimeout(timer);
  }, [visible, playing, seeking]);

  const position = preview ?? time;
  const fraction = duration ? Math.min(1, position / duration) : 0;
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
            if (duration && time >= duration) commit(0);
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
            commit(next);
          }}
          onLayout={event => {
            width.current = event.nativeEvent.layout.width;
            trackWidth.set(width.current);
          }}
          onStartShouldSetResponder={() => duration > 0}
          onResponderTerminationRequest={() => false}
          onResponderGrant={event => {
            if (!duration || !width.current || drag.current) return false;
            const { pageX, locationX } = event.nativeEvent;
            lockPager(true);
            drag.current = {
              resume: player.playing, duration, origin: pageX - locationX, width: width.current,
              start: time, position: time, lastSeek: Date.now(), sampled: false,
            };
            player.pause();
            move(event, false);
            return true;
          }}
          onResponderMove={event => move(event, true)}
          onResponderRelease={event => finish(event)}
          onResponderTerminate={() => finish()}>
          <View pointerEvents="none" style={styles.rail}>
            <Animated.View style={[styles.fill, fillStyle]} />
          </View>
          <Animated.View pointerEvents="none" style={[styles.knob, knobStyle,
            seeking && { width: 18, height: 18, borderRadius: 9, marginLeft: -9 }]} />
        </View>
      <Text maxFontSizeMultiplier={1.4} style={styles.time} testID="video-duration">{clock(duration)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t("viewer.fullscreenVideo")}
        testID="video-fullscreen" style={styles.button} onPress={fullscreen}>
        <Icon name="fullscreen" size={20} color="white" />
      </Pressable>
    </View>}
  </>;
}
