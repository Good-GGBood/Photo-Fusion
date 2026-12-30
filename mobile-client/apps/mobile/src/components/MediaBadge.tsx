import { useEffect, useState } from "react";
import { NativeModules, Platform, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { useTranslation } from "react-i18next";
import type { GridItem } from "./PhotoTile";

export function videoTime(ms?: number | null) {
  if (!ms || !Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.max(1, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ":" : "") + pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60);
}

const styles = StyleSheet.create({
  badge: {
    position: "absolute", flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 4, paddingHorizontal: 2, height: 22, borderRadius: 11, backgroundColor: "rgba(0,0,0,0.30)",
  },
  label: { color: "#fff", fontSize: 12, fontWeight: "500", fontVariant: ["tabular-nums"], includeFontPadding: false,
    paddingRight: 4, textShadowColor: "#0009", textShadowRadius: 2, textShadowOffset: { width: 0, height: 1 } },
});

type Props = { item: GridItem; inset: number; captionHeight: number; width: number };

export function MotionGlyph({ color, size = 16 }: { color: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20">
      <Circle cx={10} cy={10} r={9} stroke={color} strokeWidth={1.4} strokeDasharray="1.65 2.12" fill="none" />
      <Circle cx={10} cy={10} r={5.9} stroke={color} strokeWidth={1.6} fill="none" />
      <Circle cx={10} cy={10} r={3.1} fill={color} />
    </Svg>
  );
}

function VideoGlyph() {
  return <Svg width={18} height={18} viewBox="0 0 20 20">
    <Circle cx={10} cy={10} r={8.9} stroke="#fff" strokeWidth={1.6} fill="none" />
    <Path d="M8 5.9 L14.2 10 L8 14.1 Z" fill="#fff" />
  </Svg>;
}

// Key by the OS media revision. Recycled cells must never paint a late answer
// for the previous file. Avoid probing a whole album during a fast scroll.
const known = new Map<string, boolean>();
type MotionSource = Pick<GridItem, "deviceId" | "revision" | "type" | "live" | "localUri">;
export function useMotionPhoto(item?: MotionSource | null) {
  const confirmed = item?.type !== "video" && (!!item?.live || item?.type === "motion_photo");
  const id = !confirmed && item?.type !== "video" && Platform.OS === "android" &&
    item?.localUri && item.deviceId && /^\d+$/.test(item.deviceId) ? item.deviceId : undefined;
  const identity = id && id + ":" + item?.revision;
  const [result, setResult] = useState<{ identity: string; found: boolean }>();
  const motion = identity ? (result?.identity === identity ? result.found : known.get(identity)) : undefined;
  useEffect(() => {
    const bridge = NativeModules.PhotoFusionSend;
    if (motion !== undefined || !id || !identity || !bridge?.hasMotionClip) return;
    let active = true;
    const timer = setTimeout(() => {
      void bridge.hasMotionClip?.(id).then(found => {
        if (typeof found !== "boolean") return;
        if (known.size >= 1024) known.delete(known.keys().next().value ?? "");
        known.set(identity, found);
        if (active) setResult({ identity, found });
      }).catch(() => { /* A revoked permission never prevents opening the grid. */ });
    }, 140);
    return () => { active = false; clearTimeout(timer); };
  }, [id, identity, motion]);
  return confirmed || !!motion;
}

export function MediaBadge(props: Props & { motion: boolean }) {
  const { item, inset, captionHeight, width } = props;
  const { t } = useTranslation();
  const video = item.type === "video";
  if (!video && !props.motion) return null;
  const time = video ? videoTime(item.durationMs) : null;
  const label = t(video ? "fusion.views.video" : "fusion.sendPhotos.motion");
  // Anchor both glyphs in the same position on the image, above any caption.
  return (
    <View pointerEvents="none" testID={(video ? "video-badge-" : "live-badge-") + item.key}
      accessibilityLabel={time ? label + " " + time : label}
      style={[styles.badge, { left: inset, bottom: inset + captionHeight }]}>
      {video ? <VideoGlyph /> : <MotionGlyph color="#fff" size={18} />}
      {time && width >= (time.length > 5 ? 96 : 70) ?
        <Text numberOfLines={1} maxFontSizeMultiplier={1.1} style={styles.label}>{time}</Text> : null}
    </View>
  );
}
