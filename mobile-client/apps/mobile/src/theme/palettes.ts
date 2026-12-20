export const customThemes = ["celadon","apricot","tide","wisteria"] as const;
export type Studio = typeof customThemes[number];
export function studioFor(theme: ThemeColors): Studio | undefined {
  return customThemes.find(key => theme === themes[key]);
}
export type Palette = Studio | "light" | "dark";
export type ThemePreference = "system" | Palette;
export type ThemeColors = {
  background: string;
  card: string;
  text: string;
  muted: string;
  border: string;
  brand: string;
  onBrand: string;
};

export const themes: Record<Palette, ThemeColors & { scheme: "light" | "dark" }> = {
  light: {
    scheme: "light", background: "#ffffff", card: "#f4f5f7", border: "#e5e7eb",
    text: "#11181c", muted: "#606875", brand: "#096ABE", onBrand: "#ffffff",
  },
  dark: {
    scheme: "dark", background: "#0b0d0f", card: "#16191d", border: "#272b30",
    text: "#ecedee", muted: "#9aa0a6", brand: "#4aa3ff", onBrand: "#0b0d0f",
  },
  celadon: {
    scheme: "light", background: "#F3F8F5", card: "#E3F0E9", border: "#C3DBCF",
    text: "#16382F", muted: "#49695F", brand: "#006C58", onBrand: "#FFFFFF",
  },
  apricot: {
    scheme: "light", background: "#FFFAF2", card: "#F8ECDD", border: "#E9CDB6",
    text: "#3E291F", muted: "#78584B", brand: "#99401F", onBrand: "#FFFFFF",
  },
  tide: {
    scheme: "dark", background: "#0B1928", card: "#132B40", border: "#264762",
    text: "#E5F5FF", muted: "#A0BCCD", brand: "#63DDCE", onBrand: "#082627",
  },
  wisteria: {
    scheme: "dark", background: "#191525", card: "#2B233D", border: "#493B62",
    text: "#F5EEFF", muted: "#C2B2D5", brand: "#D0AEFF", onBrand: "#2A113D",
  },
};

export function readThemeChoice(value: unknown): ThemePreference {
  if (value === "light" || value === "dark") return value;
  return customThemes.find(key => key === value) ?? "system";
}
