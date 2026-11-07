import { useTranslation } from "react-i18next";
import { useState } from "react";
import { FlatList, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useTheme } from "@/theme";
import notices from "./licenses.generated.json";

export function LicensesScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const [selected, setSelected] = useState<number | null>(null);
  const license = selected === null ? null : notices[selected];
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
    <View style={{ padding: 20, gap: 14 }}>
      <Pressable accessibilityRole="button" onPress={() => license ? setSelected(null) : router.back()}><Text style={{ color: theme.brand }}>{t("fusion.back")}</Text></Pressable>
      <Text style={{ color: theme.text, fontSize: 24, fontWeight: "700" }}>{license?.name ?? t("fusion.licenses")}</Text>
      <Text style={{ color: theme.muted }}>{t("fusion.licenseIntro")}</Text>
    </View>
    {license ? <ScrollView contentContainerStyle={{ padding: 20 }}><Text selectable style={{ color: theme.text, lineHeight: 22 }}>{license.version} · {license.license}{"\n"}{license.source}{"\n\n"}{license.text}</Text></ScrollView> : <FlatList
      data={notices} keyExtractor={item => `${item.name}@${item.version}`}
      renderItem={({ item, index }) => <Pressable accessibilityRole="button" onPress={() => setSelected(index)} style={{ padding: 18, borderBottomWidth: 1, borderColor: theme.border }}>
        <Text style={{ color: theme.text, fontWeight: "600" }}>{item.name}</Text>
        <Text style={{ color: theme.muted }}>{item.version} · {item.license}</Text>
      </Pressable>} />}
  </SafeAreaView>;
}
