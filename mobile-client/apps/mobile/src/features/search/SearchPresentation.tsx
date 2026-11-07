import { Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { useTheme, type ThemeColors } from "@/theme";

export function SectionLabel({ title, count }: { title: string; count?: number }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 8 }}>
      <Text style={{ color: theme.text, fontWeight: "700", fontSize: 14 }}>{title}</Text>
      {count != null ? <Text style={{ color: theme.muted, fontSize: 12 }}>{count}</Text> : null}
    </View>
  );
}

export function ResultBanner({
  icon,
  color,
  title,
  subtitle,
  testID,
}: {
  icon: "search" | "offline";
  color: string;
  title: string;
  subtitle?: string;
  testID: string;
}) {
  const theme: ThemeColors = useTheme();
  return (
    <View
      testID={testID}
      style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 4 }}
    >
      <Icon name={icon} size={15} color={color} />
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} style={{ color, fontWeight: "700", fontSize: 13 }}>
          {title}
        </Text>
        {subtitle ? <Text style={{ color: theme.muted, fontSize: 12 }}>{subtitle}</Text> : null}
      </View>
    </View>
  );
}
