import { Pressable, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/Icon";
import { useTheme } from "@/theme";

export function SearchIntro({
  recent,
  onPick,
  onClear,
}: {
  recent: string[];
  onPick: (term: string) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();

  return (
    <ScrollView testID="search-intro" contentContainerStyle={{ paddingBottom: 24 }}>
      {recent.length > 0 ? (
        <View style={{ paddingHorizontal: 16 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              minHeight: 44,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="recent" size={15} color={theme.muted} />
              <Text style={{ color: theme.muted, fontWeight: "600", fontSize: 13 }}>{t("search.recent")}</Text>
            </View>
            <Pressable
              testID="search-recent-clear"
              accessibilityRole="button"
              accessibilityLabel={t("search.clearRecent")}
              onPress={onClear}
              hitSlop={12}
              style={{ minHeight: 44, justifyContent: "center" }}
            >
              <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("search.clearRecent")}</Text>
            </Pressable>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {recent.map(term => (
              <Pressable
                key={term}
                testID={`search-recent-${term}`}
                accessibilityRole="button"
                accessibilityLabel={term}
                onPress={() => onPick(term)}
                style={{
                  minHeight: 44,
                  justifyContent: "center",
                  backgroundColor: theme.card,
                  borderColor: theme.border,
                  borderWidth: 1,
                  borderRadius: 22,
                  paddingHorizontal: 16,
                }}
              >
                <Text style={{ color: theme.text, fontSize: 14 }}>{term}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : (
        <View testID="search-recent-empty" style={{ paddingHorizontal: 16 }}>
          <Text style={{ color: theme.muted, fontSize: 13 }}>{t("search.noRecent")}</Text>
        </View>
      )}

      <View style={{ alignItems: "center", paddingHorizontal: 32, paddingTop: 48, gap: 8 }}>
        <Icon name="search" size={44} color={theme.muted} />
        <Text style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}>{t("search.emptyTitle")}</Text>
        <Text style={{ color: theme.muted, fontSize: 13, textAlign: "center" }}>{t("search.emptyHint")}</Text>
      </View>
    </ScrollView>
  );
}

