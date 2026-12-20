import { Platform, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { SvgXml } from "react-native-svg";
import { useTheme } from "@/theme";
import type { Studio } from "./palettes";

// Decorative artwork is bundled and never needs access to the user's library.
const artwork: Record<Studio, string> = {
  celadon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80"><circle cx="120" cy="28" r="19" fill="#edb36c"/><path d="M0 76Q38 72 58 45T110 48T165 32T202 29V80H0" fill="#b4d4c3"/><path d="M25 80Q74 39 108 58T159 53T202 43V80" fill="#69a28f"/><path d="M0 80Q62 66 113 71T201 52V80" fill="#247565"/><path d="M51 22q6 -2 11 3q2 -6 9 -7m-1 13q4 -1 7 2q1 -4 5 -5" stroke="#256254" stroke-width="1.5" fill="none"/></svg>',
  apricot: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80"><g fill="none" stroke="#b76543" stroke-width="1.25" opacity=".8"><path stroke-dasharray="4 4" d="M0 62Q47 78 66 44Q75 26 61 31Q46 43 89 44L121 41"/><g transform="rotate(-12 148 40)"><circle cx="148" cy="40" r="34"/><circle cx="148" cy="40" r="30" stroke-dasharray="1.5 3"/><path d="M122 44H174M128 49H168M134 54H162M140 59H156"/><circle cx="148" cy="33" r="10" fill="#eda45e" stroke="none"/><path d="M128 44L141 30L151 40L158 35L169 44" fill="#ffedd2"/><path d="M161 27Q178 35 200 27M161 33Q178 41 200 33M173 40Q185 45 200 39"/></g></g></svg>',
  tide: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80"><g fill="none" stroke="#60b5b7" opacity=".72"><circle cx="137" cy="40" r="32"/><circle cx="137" cy="40" r="27" stroke-dasharray="1 4.65"/><circle cx="137" cy="40" r="20"/><path d="M102 14v-7h8m54 0h8v7m0 52v7h-8m-54 0h-8v-7M88 40h24m50 0h25M132 40h10m-5 -5v10"/><path d="M12 33V47m7-10v6m7-6v6m7-6v6m7-6v6m7-10V47m7-10v6m7-6v6m7-6v6m7-6v6"/></g><circle cx="172" cy="25" r="3" fill="#ffa45e"/></svg>',
  wisteria: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80" width="200" height="80"><defs><linearGradient id="h"><stop stop-color="#7767bc" stop-opacity="0"/><stop offset="1" stop-color="#ac7cb8"/></linearGradient></defs><path d="M0 65Q60 11 117 56T203 26V80H0" fill="url(#h)" opacity=".65"/><path d="M0 80Q73 69 106 43T206 55V80" fill="url(#h)" opacity=".4"/><path d="M149 12A18 18 0 1 0 169 34A20 20 0 0 1 149 12" fill="#ffe2b4"/><path d="M88 9Q89 20 97 21Q89 22 88 32Q87 22 79 21Q87 20 88 9M180 44l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#eedbff"/><g fill="#fff"><circle cx="62" cy="39" r="1.4"/><circle cx="106" cy="52" r="1.8"/><circle cx="178" cy="15" r="1.3"/><circle cx="46" cy="17" r="1"/><circle cx="120" cy="8" r="1"/></g></svg>',
};

export function StudioArt({ studio, width }: { studio: Studio; width: number }) {
  return (
    <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SvgXml xml={artwork[studio]} width={width} height={width * .4} />
    </View>
  );
}

const serif = Platform.OS === "ios" ? "Georgia" : "serif";
const mono = Platform.OS === "ios" ? "Menlo" : "monospace";
export const titles: Record<Studio, TextStyle> = {
  celadon: { fontFamily: serif, fontSize: 30, fontWeight: "500", letterSpacing: 2 },
  apricot: { fontFamily: serif, fontSize: 27, fontStyle: "italic", letterSpacing: .8 },
  tide: { fontFamily: mono, fontSize: 22, fontWeight: "800", letterSpacing: 1.5 },
  wisteria: { fontSize: 28, letterSpacing: .5, fontWeight: "800" },
};

export const actions: Record<Studio, ViewStyle> = {
  celadon: { borderRadius: 24, paddingHorizontal: 13 },
  apricot: { borderRadius: 4, borderWidth: 1, borderColor: "#d8b596", borderStyle: "dashed" },
  tide: { borderRadius: 2, borderLeftWidth: 2, borderLeftColor: "#579d9e" },
  wisteria: { borderRadius: 24, borderWidth: 1, borderColor: "#5d497d", paddingHorizontal: 13 },
};

export function StudioDay({ studio, day, label, count }: {
  studio: Studio; day: string; label: string; count: number;
}) {
  const theme = useTheme();
  const date = /^\d{4}-\d\d-(\d\d)$/.exec(day)?.[1];
  const darkroom = studio === "tide";
  const journal = studio === "apricot";
  const night = studio === "wisteria";
  return (
    <View testID={"day-" + studio} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 9,
      paddingBottom: journal ? 7 : 3, marginBottom: journal ? 8 : 2 }}>
      {studio === "celadon" && date ? (
        <Text style={{ color: theme.brand, fontFamily: serif, fontSize: 30 }}>{date}</Text>
      ) : null}
      {journal ? (
        <View style={{ borderColor: theme.brand, borderWidth: 1, borderRadius: 20, padding: 2, transform: [{ rotate: "-9deg" }] }}>
          <View style={{ borderRadius: 18, paddingHorizontal: 6, paddingVertical: 4, borderColor: theme.brand, borderWidth: 1, borderStyle: "dashed" }}>
            <Text style={{ fontSize: 14, color: theme.brand, fontFamily: serif }}>{date ?? "·"}</Text>
          </View>
        </View>
      ) : null}
      {darkroom ? <View style={{ width: 4, height: 14, backgroundColor: "#ffb668" }} /> : null}
      {night ? <Text style={{ fontSize: 20, color: "#ffdaa9" }}>✦</Text> : null}
      <Text style={{ flexShrink: 1, fontSize: darkroom ? 13 : 15, fontWeight: "600",
        fontFamily: darkroom ? mono : night ? undefined : serif, color: theme.text }}>
        {label}
      </Text>
      <View style={{ flex: 1, borderBottomWidth: 1, borderStyle: journal ? "dashed" : "solid", borderColor: theme.border }} />
      <Text style={{ fontSize: 12, color: darkroom ? "#ffb668" : theme.brand, fontFamily: mono,
        backgroundColor: night ? theme.card : undefined, borderRadius: 14, paddingVertical: 3, paddingHorizontal: 8 }}>
        {darkroom ? "[" + String(count).padStart(2, "0") + "]" : count}
      </Text>
    </View>
  );
}

export function FilmEdge({ width }: { width: number }) {
  return (
    <View pointerEvents="none" style={{ flexDirection: "row", gap: 8, alignItems: "center", height: 16, paddingLeft: 5 }}>
      {Array.from({ length: Math.floor(width / 17) }, (_, n) => (
        <View key={n} style={{ width: 9, height: 5, backgroundColor: "#6f8ba0", borderRadius: 1 }} />
      ))}
    </View>
  );
}
