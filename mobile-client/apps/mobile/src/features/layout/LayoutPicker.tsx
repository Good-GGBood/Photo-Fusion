import { useState } from "react";
import { Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import type { Browse, MediaFilter } from "./browse";
import { Icon, type IconName } from "@/components/Icon";
import { useTheme } from "@/theme";
import { layouts, type Layout } from "./geometry";
import { useLayoutStore, usePhotoLayout } from "./preference";

const diagrams = {
  tiles: [[1, 1, 1], [1, 1, 1]],
  cards: [[1, 1], [1, 1]],
  justified: [[3, 2, 4], [2, 4, 3]],
  masonry: [[1, 2], [2, 1], [1, 1]],
};

function Preview({ layout, color }: { layout: Layout; color: string }) {
  const vertical = layout === "masonry";
  return (
    <View style={{ width: 42, height: 30, flexDirection: vertical ? "row" : "column", gap: 2 }}>
      {diagrams[layout].map((row, i) => (
        <View key={i} style={{ flex: 1, flexDirection: vertical ? "column" : "row", gap: 2 }}>
          {row.map((weight, j) => (
            <View key={j} style={{ flex: weight, borderRadius: 2, backgroundColor: color, opacity: (i+j)%2 ? 0.62 : 1 }}>
              {layout === "cards" ? <View style={{ height: 3, marginTop: "auto", backgroundColor: "#ffffffab" }} /> : null}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

type PickerProps = {
  compact?: boolean;
  browse?: Browse;
  onChange?: (next: Browse, original?: boolean) => void;
  original?: boolean;
  deviceOnly?: boolean;
  undated?: boolean;
};

export function LayoutPicker({ compact = false, browse, onChange, original, deviceOnly, undated }: PickerProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const { layout, density, studio } = usePhotoLayout();
  const change = useLayoutStore(s => s.change);
  const [panel, setPanel] = useState<"main" | "view" | "filter" | null>(null);
  const [anchor, setAnchor] = useState(0);
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const top = Math.max(insets.top + 6, Math.min(anchor, height - insets.bottom - 352));
  const close = () => setPanel(null);
  const back = () => browse && panel !== "main" ? setPanel("main") : close();
  const filtered = browse && browse.filter !== "all";
  const filters: MediaFilter[] = ["all", "image", "video"];
  if (!deviceOnly) filters.push("favorite");

  const row = (id: string, label: string, onPress: () => void, icon: IconName,
    checked?: boolean, summary?: string) => (
    <Pressable key={id} testID={id} accessibilityRole={checked == null ? "button" : "radio"}
      accessibilityState={checked == null ? undefined : { checked }} onPress={onPress}
      android_ripple={{ color: theme.brand + "18" }}
      style={{ flexDirection: "row", alignItems: "center", minHeight: 49, paddingVertical: 8,
        paddingHorizontal: 10, gap: 10, borderRadius: 10, overflow: "hidden" }}>
      <Icon name={icon} size={19} color={checked ? theme.brand : theme.muted} />
      <Text style={{ flex: 1, color: checked ? theme.brand : theme.text, fontSize: 16, fontWeight: checked ? "600" : "500" }}>
        {label}
      </Text>
      {checked ? <Icon name="check" size={22} color={theme.brand} /> : null}
      {checked == null ? <>
        <Text numberOfLines={1} style={{ maxWidth: "42%", color: id === "browse-filter" && filtered ? theme.brand : theme.muted, fontSize: 14 }}>
          {summary}
        </Text>
        <Icon name="viewAll" size={16} color={theme.muted} />
      </> : null}
    </Pressable>
  );

  return (
    <>
      <Pressable testID="photo-layout" accessibilityRole="button" accessibilityState={{ expanded: !!panel }}
        accessibilityLabel={[browse ? t("fusion.browse.menu") : t("fusion.views.layout"), t("fusion.views." + layout),
          filtered ? t("fusion.browse." + browse.filter) : null].filter(Boolean).join(" · ")}
        onPress={event => {
          const touch = event?.nativeEvent;
          setAnchor(touch ? touch.pageY - touch.locationY + 48 : insets.top + 56);
          setPanel(browse ? "main" : "view");
        }}
        style={{ minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 }}>
        <Icon name={layout} color={theme.brand} size={19} />
        {!compact ? <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("fusion.views." + layout)}</Text> : null}
        {!compact ? <Icon name="expand" color={theme.brand} size={14} /> : null}
        {filtered ? <View testID="filter-active" style={{ position: "absolute", right: 2, top: 6, backgroundColor: theme.brand,
          borderRadius: 5, height: 8, width: 8 }} /> : null}
      </Pressable>
      <Modal visible={!!panel} transparent statusBarTranslucent animationType="fade" onRequestClose={back}>
        <View style={{ flex: 1, backgroundColor: "#0003", alignItems: "flex-end", paddingTop: top, paddingRight: insets.right + 12 }}>
          <Pressable testID="dismiss-gallery-menu" style={{ position: "absolute", inset: 0 }} onPress={close} accessible={false} />
          <View accessibilityViewIsModal style={{ backgroundColor: theme.background, borderRadius: 20,
            width: Math.min(width - insets.left - insets.right - 24, panel === "view" ? 390 : Math.max(268, 264 * fontScale)),
            maxHeight: height - top - insets.bottom - 12, padding: 8, elevation: 14,
            shadowColor: "#000", shadowOpacity: .2, shadowRadius: 18, shadowOffset: { width: 0, height: 6 },
            borderWidth: 1, borderColor: theme.border }}>
            <ScrollView key={panel} bounces={false} contentContainerStyle={{ gap: panel === "view" ? 12 : 0 }}>
              {panel === "main" && browse && onChange ? <>
                {original != null ? row("sort-original", t("fusion.browse.original"),
                  () => onChange(browse, true), "album", original) : null}
                {!undated ? row("sort-taken", t("fusion.browse.taken"),
                  () => onChange({ ...browse, field: "taken" }), "camera", !original && browse.field === "taken") : null}
                {row("sort-added", t("fusion.browse.added"),
                  () => onChange({ ...browse, field: "added" }), "recent", !original && browse.field === "added")}
                {!original ? <View style={{ flexDirection: "row", backgroundColor: theme.card, margin: 5, padding: 3, borderRadius: 13 }}>
                  {(["asc", "desc"] as const).map(key => {
                    const ascending = key === "asc";
                    const checked = browse.ascending === ascending;
                    const color = checked ? theme.onBrand : theme.muted;
                    return <Pressable key={key} testID={"sort-" + key} accessibilityRole="radio" accessibilityState={{ checked }}
                      onPress={() => onChange({ ...browse, ascending })}
                      style={{ flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", gap: 5,
                        flexDirection: "row", backgroundColor: checked ? theme.brand : "transparent", borderRadius: 10 }}>
                      <Icon name={key} size={16} color={color} />
                      <Text style={{ color, flexShrink: 1, fontWeight: "600", fontSize: 14 }}>{t("fusion.browse." + key)}</Text>
                    </Pressable>;
                  })}
                </View> : null}
                <View style={{ marginHorizontal: 8, marginVertical: 6, height: 1, backgroundColor: theme.border }} />
                {row("browse-view", t("fusion.browse.view"), () => setPanel("view"), layout, undefined, t("fusion.views." + layout))}
                {row("browse-filter", t("fusion.browse.filter"), () => setPanel("filter"), "filter", undefined, t("fusion.browse." + browse.filter))}
              </> : null}
              {panel === "view" || panel === "filter" ? (
                <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4 }}>
                  {browse ? <Pressable testID="browse-back" accessibilityLabel={t("fusion.browse.back")} accessibilityRole="button"
                    onPress={back} style={{ minWidth: 44, minHeight: 44, justifyContent: "center" }}>
                    <Icon name="back" size={21} color={theme.brand} />
                  </Pressable> : null}
                  <Text accessibilityRole="header" style={{ fontSize: 18, color: theme.text, fontWeight: "700", flex: 1 }}>
                    {t(panel === "view" ? "fusion.browse.view" : "fusion.browse.filter")}
                  </Text>
                  <Pressable accessibilityRole="button" testID="layout-done" onPress={close} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}>
                    <Text style={{ color: theme.brand, fontWeight: "600", fontSize: 16 }}>{t("fusion.views.close")}</Text>
                  </Pressable>
                </View>
              ) : null}
              {panel === "filter" && browse && onChange ? filters.map(filter =>
                row("filter-" + filter, t("fusion.browse." + filter), () => {
                  onChange({ ...browse, filter }, original);
                  close();
                }, filter === "favorite" ? "starOutline" : filter === "video" ? "play" : filter === "image" ? "photo" : "tiles",
                browse.filter === filter)
              ) : null}
              {panel === "view" ? <>
              <View style={{ flexDirection: "row", gap: 7 }}>
                {layouts.map(option => {
                  const selected = layout === option;
                  return (
                    <Pressable key={option} testID={"layout-" + option} accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      onPress={() => { change({ layout: option, density }, studio); close(); }}
                      style={{ flex: 1, alignItems: "center", gap: 10, paddingVertical: 13, borderRadius: 14,
                        borderWidth: 1, borderColor: selected ? theme.brand : theme.border,
                        backgroundColor: selected ? theme.brand + "18" : theme.card }}>
                      <Preview layout={option} color={selected ? theme.brand : theme.muted} />
                      <Text style={{ color: selected ? theme.brand : theme.text, fontSize: 13, fontWeight: "600", textAlign: "center" }}>
                        {t("fusion.views." + option)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={{ color: theme.text, fontWeight: "600" }}>{t("fusion.views.size")}</Text>
              <View style={{ flexDirection: "row", padding: 3, borderRadius: 13, backgroundColor: theme.card }}>
                {([4, 3, 2] as const).map(size => (
                  <Pressable key={size} testID={"layout-size-" + size} accessibilityRole="radio"
                    accessibilityState={{ checked: density === size }} onPress={() => change({ layout, density: size }, studio)}
                    style={{ flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center",
                      borderRadius: 10, backgroundColor: size === density ? theme.background : "transparent" }}>
                    <Text style={{ color: size === density ? theme.brand : theme.muted, fontWeight: "600" }}>
                      {t(size === 2 ? "fusion.views.large" : size === 3 ? "fusion.views.medium" : "fusion.views.small")}
                    </Text>
                  </Pressable>
                ))}
              </View>
              </> : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
