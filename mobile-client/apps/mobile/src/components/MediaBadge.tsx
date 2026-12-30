import { useEffect, useState } from "react";
import { NativeModules, Platform, StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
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
    gap: 3, paddingHorizontal: 5, height: 19, borderRadius: 6, backgroundColor: "rgba(0,0,0,0.62)",
  },
  label: { color: "#fff", fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"], includeFontPadding: false },
});

type Props = { item: GridItem; inset: number; captionHeight: number; width: number };

function LiveBadge({ item, inset, width }: Props) {
  const { t } = useTranslation();
  const label = t("fusion.sendPhotos.motion");
  return (
    <View pointerEvents="none" testID={"live-badge-" + item.key} accessibilityLabel={label}
      style={[styles.badge, { left: inset, top: inset }]}>
      <Svg width={14} height={14} viewBox="0 0 20 20">
        <Circle cx={10} cy={10} r={9} stroke="#fff" strokeWidth={1.5} strokeDasharray="1.65 2.12" fill="none" />
        <Circle cx={10} cy={10} r={5.9} stroke="#fff" strokeWidth={1.6} fill="none" />
        <Circle cx={10} cy={10} r={3.1} fill="#fff" />
      </Svg>
      {width >= 88 ? <Text numberOfLines={1} maxFontSizeMultiplier={1.1} style={styles.label}>{label}</Text> : null}
    </View>
  );
}

// Key by the OS media revision. Recycled cells must never paint a late answer
// for the previous file. Avoid probing a whole album during a fast scroll.
const known = new Map<string, boolean>();
function DeviceBadge({ identity, ...props }: Props & { identity: string }) {
  const [motion, setMotion] = useState(() => known.get(identity));
  const id = props.item.deviceId;
  useEffect(() => {
    const bridge = NativeModules.PhotoFusionSend;
    if (motion !== undefined || !id || !bridge?.hasMotionClip) return;
    let active = true;
    const timer = setTimeout(() => {
      void bridge.hasMotionClip?.(id).then(found => {
        if (typeof found !== "boolean") return;
        if (known.size >= 1024) known.delete(known.keys().next().value ?? "");
        known.set(identity, found);
        if (active) setMotion(found);
      }).catch(() => { /* A revoked permission never prevents opening the grid. */ });
    }, 140);
    return () => { active = false; clearTimeout(timer); };
  }, [id, identity, motion]);
  return motion ? <LiveBadge {...props} /> : null;
}

export function MediaBadge(props: Props) {
  const { item, inset, captionHeight, width } = props;
  const { t } = useTranslation();
  if (item.type === "video") {
    const time = videoTime(item.durationMs);
    const label = t("fusion.views.video");
    return (
      <View pointerEvents="none" testID={"video-badge-" + item.key}
        accessibilityLabel={time ? label + " " + time : label}
        style={[styles.badge, { right: inset, bottom: inset + captionHeight }]}>
        <Icon name="play" size={11} color="#fff" />
        {time && width >= (time.length > 5 ? 88 : 66) ?
          <Text numberOfLines={1} maxFontSizeMultiplier={1.1} style={styles.label}>{time}</Text> : null}
      </View>
    );
  }
  if (item.live || item.type === "motion_photo") return <LiveBadge {...props} />;
  if (Platform.OS !== "android" || !item.localUri || !item.deviceId || !/^\d+$/.test(item.deviceId)) return null;
  const identity = item.deviceId + ":" + item.revision;
  return <DeviceBadge key={identity} {...props} identity={identity} />;
}
