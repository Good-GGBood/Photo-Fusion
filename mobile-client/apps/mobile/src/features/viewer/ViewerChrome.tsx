import { useEffect, useRef, type ReactNode } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Image, type ImageSource } from "expo-image";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Icon";
import { formatFullDate } from "@/lib/format";

export const viewerBlue = "#0670db";
export const headerHeight = 50;
export const actionHeight = 52;
export const stripHeight = 44;
const cell = 32;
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

export function ViewerFooter({ bottomInset, sideInset, children, actions }: {
  bottomInset: number; sideInset: number; children?: ReactNode; actions?: ReactNode;
}) {
  return <View testID="viewer-footer" style={[styles.footer, { paddingBottom: bottomInset, paddingHorizontal: sideInset }]}>
    {children}
    {actions && <View style={styles.actions}>{actions}</View>}
  </View>;
}

// The same small fixed-pitch strip follows either pager. No album-wide map of
// thumbnail sources; only visible cells ask for a file or a cached URL.
export function ThumbnailStrip<T extends { key: string }>({
  slides, activeIndex, source, onSelect, local,
}: {
  slides: T[]; activeIndex: number; source: (slide: T) => ImageSource | undefined;
  onSelect: (index: number) => void; local?: boolean;
}) {
  const ref = useRef<FlatList<T>>(null);
  const { width } = useWindowDimensions();
  const previous = useRef<number | null>(null);
  useEffect(() => {
    if (activeIndex < 0 || slides.length <= 1) return;
    const animate = previous.current !== null && Math.abs(previous.current - activeIndex) < 5;
    previous.current = activeIndex;
    ref.current?.scrollToIndex({ index: activeIndex, viewPosition: 0.5, animated: animate });
  }, [activeIndex, slides.length, width]);

  if (slides.length <= 1) return null;
  const id = local ? "local-filmstrip" : "viewer-filmstrip";
  return <View testID={id} style={{ height: stripHeight, backgroundColor: "#fff" }}>
    <FlatList ref={ref} data={slides} horizontal showsHorizontalScrollIndicator={false}
      keyExtractor={s => s.key} extraData={activeIndex} initialNumToRender={local ? 14 : 41}
      initialScrollIndex={local ? Math.max(0, activeIndex - Math.floor(width / cell / 2)) : undefined}
      getItemLayout={(_, index) => ({ length: cell, offset: cell * index, index })}
      windowSize={3}
      renderItem={({ item, index }) => {
        const selected = index === activeIndex;
        return <Pressable testID={id + "-" + item.key} accessibilityRole="button"
          accessibilityState={{ selected }} accessibilityLabel={String(index + 1) + " / " + slides.length}
          onPress={() => onSelect(index)}
          style={{ width: cell, height: stripHeight, alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: selected ? 31 : 28, height: selected ? 41 : 33, borderRadius: 3,
            overflow: "hidden", borderWidth: selected ? 1.5 : 0, borderColor: viewerBlue }}>
            <Image source={source(item)} priority="low" transition={0} recyclingKey={item.key}
              style={{ width: "100%", height: "100%", backgroundColor: "#e4e6ea" }}
              contentFit="cover" cachePolicy={local || ("local_uri" in item && !!item.local_uri) ? "memory" : "disk"} />
          </View>
        </Pressable>;
      }}
    />
  </View>;
}
