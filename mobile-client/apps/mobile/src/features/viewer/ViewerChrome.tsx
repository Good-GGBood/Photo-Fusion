import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Icon";
import { formatFullDate } from "@/lib/format";
import { useTheme } from "@/theme";
import { studioFor } from "@/theme/palettes";
import { titles } from "@/theme/StudioArt";

// The media can be black while a light header is still behind the status bar.
export function useViewerSurface(showChrome: boolean, video: boolean) {
  const theme = useTheme();
  const barStyle = showChrome && theme.scheme === "light" ? "dark-content" : "light-content";
  return {
    theme,
    backgroundColor: showChrome && !video ? theme.background : "#000",
    barStyle,
  } as const;
}

export const headerHeight = 50;
export const actionHeight = 52;
export const stripHeight = 44;

const styles = StyleSheet.create({
  header: { position: "absolute", top: 0, left: 0, right: 0, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { height: headerHeight, flexDirection: "row", alignItems: "center", paddingHorizontal: 3 },
  slot: { alignItems: "center", justifyContent: "center", width: 48, height: 44 },
  title: { textAlign: "center", fontWeight: "600", fontSize: 16 },
  sub: { textAlign: "center", fontSize: 12, marginTop: 1, fontVariant: ["tabular-nums"] },
  footer: { position: "absolute", left: 0, bottom: 0, right: 0, borderTopWidth: StyleSheet.hairlineWidth },
  actions: { height: actionHeight, flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 8, borderTopWidth: StyleSheet.hairlineWidth },
});

export function ViewerTopBar({ title, subtitle, topInset, sideInset, onClose, right, local }: {
  title: string; subtitle?: string; topInset: number; sideInset: number;
  onClose: () => void; right?: ReactNode; local?: boolean;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const studio = studioFor(theme);
  const typography = studio && titles[studio];
  return <View testID="viewer-top-bar" style={[styles.header, {
    paddingTop: topInset, paddingHorizontal: sideInset, backgroundColor: theme.card, borderBottomColor: theme.border,
  }]}>
    <View style={styles.row}>
      <Pressable testID={local ? "local-close" : "viewer-close"} accessibilityRole="button"
        accessibilityLabel={t(local ? "fusion.local.close" : "common.close")} onPress={onClose} style={styles.slot}>
        <Icon name="back" size={29} color={theme.brand} />
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text testID={local ? "local-filename" : "viewer-title"} numberOfLines={1} ellipsizeMode="middle"
          maxFontSizeMultiplier={1.25} style={[styles.title, { color: theme.text }, typography && {
            fontFamily: typography.fontFamily, fontStyle: typography.fontStyle, fontWeight: typography.fontWeight, letterSpacing: .5,
          }]}>{title}</Text>
        {!!subtitle && <Text testID="viewer-date" numberOfLines={1} adjustsFontSizeToFit
          maxFontSizeMultiplier={1.25} style={[styles.sub, { color: theme.muted }]}>{subtitle}</Text>}
      </View>
      <View style={styles.slot}>{right}</View>
    </View>
  </View>;
}

export function viewerHeading(name: string | null | undefined, timestamp: number | null | undefined,
  language: string, fallback: string, computerTime?: string) {
  const date = computerTime || (timestamp != null && timestamp !== 0 && formatFullDate(timestamp, { locale: language })) || fallback;
  const title = name?.trim();
  return title ? { title, subtitle: date } : { title: date };
}

export function ViewerFooter({ bottomInset, sideInset, children, actions, scrubbing }: {
  bottomInset: number; sideInset: number; children?: ReactNode; actions?: ReactNode; scrubbing?: boolean;
}) {
  const theme = useTheme();
  return <View testID="viewer-footer" style={[styles.footer, {
    paddingBottom: bottomInset, paddingHorizontal: sideInset, backgroundColor: theme.card, borderTopColor: theme.border,
  }]}>
    {children}
    {actions && <View pointerEvents={scrubbing ? "none" : "auto"} style={[styles.actions, { borderTopColor: theme.border }]}>{actions}</View>}
  </View>;
}
