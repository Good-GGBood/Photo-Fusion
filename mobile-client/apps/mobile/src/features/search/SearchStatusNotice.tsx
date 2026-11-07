import type { SearchPhotosResult } from "@librephotos/api-client";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Icon";
import { useTheme } from "@/theme";

/** Only the current successful server response may describe the engine used. */
export function SearchStatusNotice({ status }: { status: SearchPhotosResult["fusionSearch"] }) {
  const { t } = useTranslation();
  const theme = useTheme();
  if (!status) return null;
  const key = status.mode === "semantic" ? "semantic" : status.reason;
  return (
    <View
      testID={`search-status-${key}`}
      accessibilityLiveRegion="polite"
      style={{
        marginHorizontal: 16, marginBottom: 8, padding: 12, gap: 6,
        borderRadius: 10, borderWidth: 1, borderColor: theme.border,
        backgroundColor: theme.card, flexDirection: "row", alignItems: "flex-start",
      }}
    >
      <Icon name={status.mode === "semantic" ? "sparkle" : "info"} size={18} color={theme.brand} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: theme.text, fontWeight: "600" }}>{t(`fusion.searchStatus.${key}.title`)}</Text>
        <Text style={{ color: theme.muted, fontSize: 12 }}>{t(`fusion.searchStatus.${key}.detail`)}</Text>
      </View>
    </View>
  );
}
