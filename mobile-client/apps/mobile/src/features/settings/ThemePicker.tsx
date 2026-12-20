import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "@/stores/settings";
import { themes, useTheme } from "@/theme";
import { StudioArt } from "@/theme/StudioArt";
import { compositions, useLayoutStore } from "@/features/layout/preference";
import { customThemes } from "@/theme/palettes";

export function ThemePicker() {
  const { t } = useTranslation();
  const theme = useTheme();
  const studios = useLayoutStore(s => s.studios);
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
              style={{ flexGrow: 1, flexBasis: "46%", minHeight: 108, gap: 3, overflow: "hidden", padding: 10,
                borderRadius: option === "tide" ? 3 : option === "apricot" ? 6 : option === "wisteria" ? 24 : 15,
                borderWidth: 2, backgroundColor: colors.background, borderColor: active ? colors.brand : colors.border }}>
              <View style={{ alignItems: "flex-end", marginTop: -6 }}>
                <StudioArt studio={option} width={112} />
              </View>
              {active ? (
                <View style={{ position: "absolute", top: 8, left: 8, backgroundColor: colors.brand, borderRadius: 12,
                  width: 21, height: 21, alignItems: "center", justifyContent: "center" }}>
                  <Text allowFontScaling={false} style={{ color: colors.onBrand, fontWeight: "800" }}>✓</Text>
                </View>
              ) : null}
              <Text style={{ color: colors.text, fontWeight: "700" }}>{t("fusion.palettes." + option)}</Text>
              <Text style={{ color: colors.muted, fontSize: 12 }}>
                {t("fusion.views." + (studios[option] ?? compositions[option]).layout)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
