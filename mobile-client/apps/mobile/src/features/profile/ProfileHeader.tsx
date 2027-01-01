import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { goBackOr } from "@/lib/navigation";
import { useTheme } from "@/theme";

export function ProfileHeader({ title, id }: { title: string; id: string }) {
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 54, paddingHorizontal: 6 }}>
      <Pressable testID={id + "-back"} accessibilityRole="button" accessibilityLabel={t("fusion.hub.back")}
        style={{ minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center" }}
        onPress={() => goBackOr(router, "/profile")}>
        <Ionicons name="chevron-back" color={theme.brand} size={26} />
      </Pressable>
      <Text accessibilityRole="header" testID={id + "-title"} style={{ flex: 1, fontSize: 21, fontWeight: "700", color: theme.text }}>{title}</Text>
    </View>
  );
}
