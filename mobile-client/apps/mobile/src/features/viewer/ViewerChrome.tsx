import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Icon";
import { formatFullDate } from "@/lib/format";

export const viewerBlue = "#0670db";
export const headerHeight = 50;
export const actionHeight = 52;
export const stripHeight = 44;
const panel = "#fafafa";

const styles = StyleSheet.create({
  header: { position: "absolute", top: 0, left: 0, right: 0, backgroundColor: panel,
    borderBottomColor: "#c8c9cc", borderBottomWidth: StyleSheet.hairlineWidth },
  row: { height: headerHeight, flexDirection: "row", alignItems: "center", paddingHorizontal: 3 },
  slot: { alignItems: "center", justifyContent: "center", width: 48, height: 44 },
  title: { textAlign: "center", color: "#16181b", fontWeight: "600", fontSize: 16 },
  sub: { textAlign: "center", color: "#3d424a", fontSize: 12, marginTop: 1, fontVariant: ["tabular-nums"] },
  footer: { position: "absolute", left: 0, bottom: 0, right: 0, backgroundColor: panel,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#d6d7da" },
  actions: { height: actionHeight, flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#e2e3e5" },
});

export function ViewerTopBar({ title, subtitle, topInset, sideInset, onClose, right, local }: {
  title: string; subtitle?: string; topInset: number; sideInset: number;
  onClose: () => void; right?: ReactNode; local?: boolean;
}) {
  const { t } = useTranslation();
  return <View testID="viewer-top-bar" style={[styles.header, { paddingTop: topInset, paddingHorizontal: sideInset }]}>
    <View style={styles.row}>
      <Pressable testID={local ? "local-close" : "viewer-close"} accessibilityRole="button"
        accessibilityLabel={t(local ? "fusion.local.close" : "common.close")} onPress={onClose} style={styles.slot}>
        <Icon name="back" size={29} color={viewerBlue} />
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text testID={local ? "local-filename" : "viewer-title"} numberOfLines={1} ellipsizeMode="middle"
          maxFontSizeMultiplier={1.25} style={styles.title}>{title}</Text>
        {!!subtitle && <Text testID="viewer-date" numberOfLines={1} adjustsFontSizeToFit
          maxFontSizeMultiplier={1.25} style={styles.sub}>{subtitle}</Text>}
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
  return <View testID="viewer-footer" style={[styles.footer, { paddingBottom: bottomInset, paddingHorizontal: sideInset }]}>
    {children}
    {actions && <View pointerEvents={scrubbing ? "none" : "auto"} style={styles.actions}>{actions}</View>}
  </View>;
}
