import { createContext, useContext, useState, type ReactNode } from "react";
import { Stack } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "@/stores/auth";
import { useTheme } from "@/theme";
import { LocalGallery, type Page } from "./LocalGallery";

// Never mount a DB consumer (even via a deep link) without the account gate.
export function TabStack({ page }: { page: Page }) {
  const connected = useAuthStore(s => s.status === "authenticated" && s.userId !== null);
  return connected ? <Stack screenOptions={{ headerShown: false }} /> : <LocalGallery page={page} />;
}

const Source = createContext<{ phone: boolean; term?: string; choose: (phone: boolean, term?: string) => void } | null>(null);
export function SourceProvider({ children }: { children: ReactNode }) {
  const [source, setSource] = useState<{ phone: boolean; term?: string }>({ phone: false });
  const choose = (phone: boolean, term?: string) => setSource({ phone, term });
  return <Source.Provider value={{ ...source, choose }}>{children}</Source.Provider>;
}

export function LibraryTab({ page, children }: { page: "photos" | "albums" | "search"; children: ReactNode | ((searchPhone: (term: string) => void) => ReactNode) }) {
  const source = useContext(Source);
  const theme = useTheme();
  const { t } = useTranslation();
  const { top } = useSafeAreaInsets();
  if (!source) return <LocalGallery page={page} />;
  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <View style={{ paddingTop: top, flexDirection: "row", justifyContent: "center", zIndex: 1 }}>
        {[true, false].map(phone => {
          const selected = phone === source.phone;
          const key = phone ? "phone" : "library";
          return (
            <Pressable key={key} testID={"source-" + key} accessibilityRole="button"
              accessibilityState={{ selected }} onPress={() => { if (!selected) source.choose(phone); }}
              style={{ justifyContent: "center", minHeight: 44, paddingHorizontal: 18 }}>
              <Text style={{ fontSize: 15, fontWeight: selected ? "700" : "400",
                color: selected ? theme.brand : theme.muted }}>{t("fusion.phone." + key)}</Text>
            </Pressable>
          );
        })}
      </View>
      {/* Both reusable children already inset their content at the top. */}
      <View style={{ flex: 1, marginTop: -top }}>
        {source.phone ? <LocalGallery page={page} initialSearch={page === "search" ? source.term : undefined} />
          : typeof children === "function" ? children(term => source.choose(true, term)) : children}
      </View>
    </View>
  );
}
