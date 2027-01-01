import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { LibraryStats } from "@/db/queries/counts";
import { useTheme } from "@/theme";

/** The photo and video totals are already in the account heading. */
export function StatsCard({ stats }: { stats: LibraryStats }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View testID="stats-card" style={{ flexDirection: "row", paddingVertical: 12 }}>
      {(["albums", "favorites", "people", "places"] as const).map(key => (
        <View key={key} testID={"stat-" + key} style={{ flex: 1, alignItems: "center", gap: 3 }}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: theme.text, fontSize: 18, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
            {stats[key]}
          </Text>
          <Text style={{ color: theme.muted, textAlign: "center", fontSize: 12 }}>{t("stats." + key)}</Text>
        </View>
      ))}
    </View>
  );
}
