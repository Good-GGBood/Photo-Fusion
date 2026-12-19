// Existing theme indices are persisted. Extend each list after its last built-in entry.
export const photoThemes = [
  { id: "pf-celadon", name: "Celadon", zh: "青瓷", appearance: 0, value: 21, swatches: ["#F3F8F5", "#C3DBCF", "#006C58", "#16382F"] },
  { id: "pf-apricot", name: "Apricot", zh: "杏茶", appearance: 0, value: 22, swatches: ["#FFFAF2", "#E9CDB6", "#99401F", "#3E291F"] },
  { id: "pf-tide", name: "Deep Sea", zh: "深海", appearance: 1, value: 14, swatches: ["#0B1928", "#264762", "#63DDCE", "#E5F5FF"] },
  { id: "pf-wisteria", name: "Wisteria", zh: "紫藤", appearance: 1, value: 15, swatches: ["#191525", "#493B62", "#D0AEFF", "#F5EEFF"] },
] as const;

export function photoThemeName(option: typeof photoThemes[number], language: string) {
  return language?.startsWith("zh") ? option.zh : option.name;
}
