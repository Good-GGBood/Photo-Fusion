import { useColorScheme } from "react-native";
import { useSettingsStore } from "@/stores/settings";
import { themes } from "./palettes";
export { themes, type ThemeColors } from "./palettes";

export function useTheme() {
  const preference = useSettingsStore(s => s.theme);
  const system = useColorScheme();
  return themes[preference === "system" ? (system === "dark" ? "dark" : "light") : preference];
}

export function useResolvedScheme(): "light" | "dark" {
  return useTheme().scheme;
}
