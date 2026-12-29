import { useCallback, useRef } from "react";
import { useAuthStore } from "@/stores/auth";
import { SourceProvider } from "@/features/local/LibraryTab";
import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import type { ColorValue } from "react-native";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { studioFor } from "@/theme/palettes";
import { useTheme } from "@/theme";
import { GallerySyncBanner } from "@/components/GallerySyncBanner";

/**
 * Bottom tabs: Photos, Albums, Search, Backup, Profile (matches doc 01).
 *
 * Two device-run bugs are fixed here and are easy to reintroduce:
 *
 *  1. Icons were bare Unicode glyphs (`▦ ▧ ⌕ ↑ ☺`) in a `<Text>`. iOS's system
 *     font has no glyph for most of them, so they rendered as blank space on a
 *     real iPhone (they look fine in a desktop editor). Icons must come from a
 *     real icon font — `@expo/vector-icons` is bundled inside Expo Go, so it
 *     adds no native code and works without a dev build.
 *  2. `<Tabs.Screen name>` must match the *route* name, not the URL. A folder
 *     with only an `index.tsx` and no `_layout.tsx` registers as `search/index`,
 *     so `name="search"` matched nothing and those two tabs silently rendered
 *     with default options — no icon and no label. Every tab folder here has a
 *     `_layout.tsx`; keep it that way when adding one.
 */
export default function TabsLayout() {
  const { t } = useTranslation();
  const theme = useTheme();
  const studio = studioFor(theme);

  const top = useRef<() => void>(undefined);
  const registerTop = useCallback((fn: () => void) => {
    top.current = fn;
    return () => { if (top.current === fn) top.current = undefined; };
  }, []);
  const account = useAuthStore(s => s.userId);
  const connected = useAuthStore(s => s.status === "authenticated" && s.userId !== null);
  const tabs = (
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: theme.brand,
          tabBarInactiveTintColor: theme.muted,
          tabBarStyle: {
            backgroundColor: studio === "tide" ? "#050e18" : studio ? theme.card : theme.background,
            borderTopColor: theme.border,
            ...(studio === "wisteria" ? { marginHorizontal: 10, marginBottom: 5, borderRadius: 32,
              borderWidth: 1, borderColor: theme.border, overflow: "hidden" } : {}),
            ...(studio === "celadon" ? { borderTopLeftRadius: 20, borderTopRightRadius: 20 } : {}),
          },
          // Five tabs on a 375pt-wide iPhone: shrink the label a touch and never
          // let it wrap, so "Backup"/"Profile" stay fully readable.
          tabBarLabelStyle: { fontSize: 10, marginBottom: 2 },
          tabBarLabelPosition: "below-icon",
          tabBarAllowFontScaling: false,
        }}
      >
        <Tabs.Screen
          name="photos"
          listeners={({ navigation }: { navigation: { isFocused(): boolean } }) => ({
            tabPress: () => { if (navigation.isFocused()) top.current?.(); },
          })}
          options={{
            title: t("tabs.photos"),
            tabBarLabel: t("tabs.photos"),
            tabBarIcon: tabIcon("images", "images-outline"),
          }}
        />
        <Tabs.Screen
          name="albums"
          options={{
            title: t("tabs.albums"),
            tabBarLabel: t("tabs.albums"),
            tabBarIcon: tabIcon("albums", "albums-outline"),
          }}
        />
        <Tabs.Screen
          name="search"
          options={{
            title: t("tabs.search"),
            tabBarLabel: t("tabs.search"),
            tabBarIcon: tabIcon("search", "search-outline"),
          }}
        />
        <Tabs.Screen
          name="backup"
          options={{
            title: t("tabs.backup"),
            tabBarLabel: t("tabs.backup"),
            tabBarIcon: tabIcon("cloud-upload", "cloud-upload-outline"),
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: t("tabs.profile"),
            tabBarLabel: t("tabs.profile"),
            tabBarIcon: tabIcon("person-circle", "person-circle-outline"),
          }}
        />
      </Tabs>
  );
  return connected ? <SourceProvider key={account} registerTop={registerTop}><GallerySyncBanner>{tabs}</GallerySyncBanner></SourceProvider> : tabs;
}

type IoniconName = React.ComponentProps<typeof Ionicons>["name"];

/**
 * Build a `tabBarIcon` renderer. expo-router hands it `{ color, size, focused }`
 * from the navigator, so the icon follows the active/inactive tint and switches
 * to the filled variant when selected.
 */
function tabIcon(active: IoniconName, inactive: IoniconName) {
  return function TabIcon({
    color,
    size,
    focused,
  }: {
    color: ColorValue;
    size: number;
    focused: boolean;
  }) {
    const theme = useTheme();
    const studio = studioFor(theme);
    const icon = <Ionicons name={focused ? active : inactive} size={studio ? 21 : size ?? 24} color={color} />;
    if (!focused || !studio) return icon;
    return (
      <View style={{ width: 44, height: 28, alignItems: "center", justifyContent: "center",
        ...(studio === "celadon" ? { backgroundColor: theme.border, borderRadius: 16 } : {}),
        ...(studio === "apricot" ? { borderBottomWidth: 2, borderColor: theme.brand, transform: [{ rotate: "-6deg" }] } : {}),
        ...(studio === "tide" ? { borderTopWidth: 2, borderColor: "#ffb668" } : {}),
        ...(studio === "wisteria" ? { borderRadius: 18, backgroundColor: theme.border } : {}),
      }}>{icon}</View>
    );
  };
}
