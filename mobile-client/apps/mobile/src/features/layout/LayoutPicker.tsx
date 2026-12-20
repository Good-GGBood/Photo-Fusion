import { useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Icon";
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

export function LayoutPicker({ compact = false }: { compact?: boolean }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const { layout, density, studio } = usePhotoLayout();
  const change = useLayoutStore(s => s.change);
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const close = () => setOpen(false);
  return (
    <>
      <Pressable testID="photo-layout" accessibilityRole="button"
        accessibilityLabel={t("fusion.views.layout") + " · " + t("fusion.views." + layout)}
        onPress={() => setOpen(true)}
        style={{ minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 }}>
        <Icon name={layout} color={theme.brand} size={19} />
        {!compact ? <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("fusion.views." + layout)}</Text> : null}
        {!compact ? <Icon name="expand" color={theme.brand} size={14} /> : null}
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <View style={{ flex: 1, backgroundColor: "#0007", justifyContent: "flex-end" }}>
          <Pressable style={{ flex: 1 }} onPress={close} accessible={false} />
          <View style={{ backgroundColor: theme.background, borderTopLeftRadius: 24, borderTopRightRadius: 24,
            paddingHorizontal: 16, paddingBottom: insets.bottom + 16, maxHeight: "90%" }}>
            <ScrollView contentContainerStyle={{ gap: 14 }}>
              <View style={{ flexDirection: "row", alignItems: "center", paddingTop: 12 }}>
                <Text accessibilityRole="header" style={{ fontSize: 20, color: theme.text, fontWeight: "700", flex: 1 }}>
                  {t("fusion.views.layout")}
                </Text>
                <Pressable accessibilityRole="button" testID="layout-done" onPress={close} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}>
                  <Text style={{ color: theme.brand, fontWeight: "600", fontSize: 16 }}>{t("fusion.views.close")}</Text>
                </Pressable>
              </View>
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
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
