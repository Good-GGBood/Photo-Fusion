import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "@/stores/settings";
import { themes, useTheme } from "@/theme";
import { customThemes } from "@/theme/palettes";

export function ThemePicker() {
  const { t } = useTranslation();
  const theme = useTheme();
  const choice = useSettingsStore(s => s.theme);
  const setTheme = useSettingsStore(s => s.setTheme);
  return (
    <View style={{ gap: 10, marginBottom: 6 }}>
      <View style={{ flexDirection: "row", padding: 4, borderRadius: 12, backgroundColor: theme.background }}>
        {(["system", "light", "dark"] as const).map(option => (
          <Pressable key={option} testID={"theme-" + option}
            accessibilityRole="radio" accessibilityState={{ checked: choice === option }} onPress={() => setTheme(option)}
            style={{ flex: 1, minHeight: 42, padding: 5, borderRadius: 9, alignItems: "center", justifyContent: "center",
              backgroundColor: choice === option ? theme.brand : "transparent" }}>
            <Text style={{ color: choice === option ? theme.onBrand : theme.text, fontWeight: "600", textAlign: "center" }}>
              {t(option === "system" ? "settings.themeSystem" : option === "light" ? "settings.themeLight" : "settings.themeDark")}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {customThemes.map(option => {
          const colors = themes[option];
          const active = option === choice;
          return (
            <Pressable key={option} testID={"theme-" + option} onPress={() => setTheme(option)}
              accessibilityRole="radio" accessibilityState={{ checked: active }}
              style={{ flexGrow: 1, flexBasis: "46%", minHeight: 66, gap: 7, borderRadius: 13, padding: 10,
                borderWidth: 2, backgroundColor: colors.background, borderColor: active ? colors.brand : colors.border }}>
              <View style={{ flexDirection: "row", gap: 5, alignItems: "center" }}>
                <Text style={{ color: colors.text, fontWeight: "700", flex: 1 }}>{t("fusion.palettes." + option)}</Text>
                {active ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.brand }} /> : null}
              </View>
              <View style={{ flexDirection: "row", height: 9, gap: 3 }}>
                {[colors.border, colors.muted, colors.brand, colors.text].map(color => (
                  <View key={color} style={{ flex: 1, borderRadius: 4, backgroundColor: color }} />
                ))}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
