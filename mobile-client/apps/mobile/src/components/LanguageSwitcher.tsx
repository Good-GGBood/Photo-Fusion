import { Pressable, Text, View } from "react-native";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AVAILABLE_LOCALES } from "@/i18n";
import { useSettingsStore } from "@/stores/settings";
import { useTheme } from "@/theme";

/** Available before login, without a server connection. */
export function LanguageSwitcher() {
  const { t } = useTranslation();
  const theme = useTheme();
  const locale = useSettingsStore(s => s.locale);
  const setLocale = useSettingsStore(s => s.setLocale);
  const [saveError, setSaveError] = useState(false);
  return <View>
    <View accessibilityLabel={t("fusion.languageLabel")} style={{ flexDirection: "row", gap: 12, justifyContent: "flex-end" }}>
    {AVAILABLE_LOCALES.map(item => <Pressable key={item.code} testID={`welcome-language-${item.code}`} accessibilityRole="button" accessibilityState={{ selected: locale === item.code }} onPress={() => { setSaveError(false); void setLocale(item.code).catch(() => setSaveError(true)); }} style={{ padding: 10, borderRadius: 10, backgroundColor: locale === item.code ? theme.card : "transparent" }}>
      <Text style={{ color: theme.brand, fontWeight: locale === item.code ? "700" : "400" }}>{item.label}</Text>
    </Pressable>)}
    </View>
    {saveError ? <Text accessibilityRole="alert" style={{ color: "#c44" }}>{t("fusion.languageSaveError")}</Text> : null}
  </View>;
}
