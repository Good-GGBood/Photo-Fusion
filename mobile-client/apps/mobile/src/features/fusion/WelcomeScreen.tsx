import Constants from "expo-constants";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useTheme } from "@/theme";

/** The standalone app has a useful entry point before a server account exists. */
export function WelcomeScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const [showHelp, setShowHelp] = useState(false);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView contentContainerStyle={{ padding: 24, gap: 20, paddingBottom: 40 }}>
        <LanguageSwitcher />
        <View style={{ paddingTop: 24, gap: 12 }}>
          <View style={{ width: 62, height: 62, borderRadius: 20, backgroundColor: theme.brand, justifyContent: "center", alignItems: "center" }}>
            <Ionicons name="images-outline" size={32} color={theme.onBrand} />
          </View>
          <Text style={{ fontSize: 30, fontWeight: "800", color: theme.text }}>Photo Fusion</Text>
          <Text style={{ fontSize: 17, lineHeight: 26, color: theme.muted }}>{t("fusion.tagline")}</Text>
        </View>

        <Pressable accessibilityRole="button" onPress={() => router.dismissTo("/login")} style={{ backgroundColor: theme.brand, borderRadius: 20, padding: 22, gap: 12 }}>
          <Ionicons name="albums-outline" size={28} color={theme.onBrand} />
          <Text style={{ fontSize: 22, fontWeight: "700", color: theme.onBrand }}>{t("fusion.connectAlbum")}</Text>
          <Text style={{ fontSize: 14, lineHeight: 22, color: theme.onBrand }}>{t("fusion.connectDescription")}</Text>
          <Text style={{ fontWeight: "700", color: theme.onBrand, marginTop: 4 }}>{t("fusion.connectAction")}</Text>
        </Pressable>

        <Pressable accessibilityRole="button" onPress={() => router.push("/fusion-transfer")} style={{ backgroundColor: theme.card, borderRadius: 20, padding: 22, gap: 12, borderWidth: 1, borderColor: theme.border }}>
          <Ionicons name="cloud-upload-outline" size={28} color={theme.brand} />
          <Text style={{ fontSize: 22, fontWeight: "700", color: theme.text }}>{t("fusion.sendOriginals")}</Text>
          <Text style={{ fontSize: 14, lineHeight: 22, color: theme.muted }}>{t("fusion.sendDescription")}</Text>
          <Text style={{ fontWeight: "700", color: theme.brand, marginTop: 4 }}>{t("fusion.sendAction")}</Text>
        </Pressable>

        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showHelp }} onPress={() => setShowHelp(value => !value)} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8 }}>
          <Text style={{ color: theme.text, fontSize: 16, fontWeight: "600" }}>{t("fusion.firstUse")}</Text>
          <Ionicons name={showHelp ? "chevron-up" : "chevron-down"} size={20} color={theme.muted} />
        </Pressable>
        {showHelp ? <View style={{ backgroundColor: theme.card, borderRadius: 16, padding: 18, gap: 12 }}>
          <Text style={{ color: theme.text, lineHeight: 24 }}>{t("fusion.help1")}</Text>
          <Text style={{ color: theme.text, lineHeight: 24 }}>{t("fusion.help2")}</Text>
          <Text style={{ color: theme.text, lineHeight: 24 }}>{t("fusion.help3")}</Text>
          <Text style={{ color: theme.text, lineHeight: 24 }}>{t("fusion.help4")}</Text>
        </View> : null}
        <Text style={{ fontSize: 12, lineHeight: 20, textAlign: "center", color: theme.muted }}>{t("fusion.version", { version: Constants.expoConfig?.version ?? "0.6.2" })}{"\n"}{t("fusion.basedOn")}</Text>
        <Pressable accessibilityRole="button" onPress={() => router.push("/licenses")}><Text style={{ color: theme.brand, textAlign: "center" }}>{t("fusion.licenses")}</Text></Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}
