import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { SafeAreaView } from "react-native-safe-area-context";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { ThemePicker } from "@/features/settings/ThemePicker";
import { useTheme } from "@/theme";
import { ProfileHeader } from "./ProfileHeader";

export function GuestBackup() {
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <ProfileHeader title={t("backup.title")} id="backup" />
      <ScrollView testID="offline-backup" contentContainerStyle={{ alignItems: "center", padding: 28, paddingTop: 52, gap: 16 }}>
        <View style={{ padding: 20, borderRadius: 28, backgroundColor: theme.card }}>
          <Ionicons name="cloud-upload-outline" size={44} color={theme.brand} />
        </View>
        <Text style={{ fontSize: 21, textAlign: "center", fontWeight: "700", color: theme.text }}>{t("fusion.hub.backupTitle")}</Text>
        <Text style={{ fontSize: 15, textAlign: "center", lineHeight: 23, color: theme.muted }}>{t("fusion.hub.backupHelp")}</Text>
        <Pressable testID="backup-connect" accessibilityRole="button" onPress={() => router.push("/login")}
          style={{ paddingHorizontal: 32, paddingVertical: 14, borderRadius: 24, marginTop: 8, backgroundColor: theme.brand }}>
          <Text style={{ color: theme.onBrand, fontSize: 16, fontWeight: "600" }}>{t("fusion.local.connect")}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

export function GuestSettings() {
  const theme = useTheme();
  const { t } = useTranslation();
  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <ProfileHeader title={t("profile.settings")} id="settings" />
      <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }}>
        <Text style={{ color: theme.text, fontSize: 17, fontWeight: "600" }}>{t("fusion.local.theme")}</Text>
        <ThemePicker />
        <Text style={{ color: theme.text, fontSize: 17, fontWeight: "600" }}>{t("settings.language")}</Text>
        <LanguageSwitcher />
      </ScrollView>
    </SafeAreaView>
  );
}
