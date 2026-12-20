// Existing theme indices are persisted. Extend each list after its last built-in entry.
export const photoThemes = [
  { id: "pf-celadon", name: "Celadon Gallery", zh: "青瓷画廊", layout: 1, appearance: 0, value: 21, swatches: ["#F3F8F5", "#C3DBCF", "#006C58", "#16382F"] },
  { id: "pf-apricot", name: "Apricot Journal", zh: "杏茶手账", layout: 0, appearance: 0, value: 22, swatches: ["#FFFAF2", "#E9CDB6", "#99401F", "#3E291F"] },
  { id: "pf-tide", name: "Tide Film", zh: "深海暗房", layout: 2, appearance: 1, value: 14, swatches: ["#0B1928", "#264762", "#63DDCE", "#E5F5FF"] },
  { id: "pf-wisteria", name: "Wisteria Sky", zh: "紫藤星幕", layout: 3, appearance: 1, value: 15, swatches: ["#191525", "#493B62", "#D0AEFF", "#F5EEFF"] },
] as const;

export function photoThemeName(option: typeof photoThemes[number], language: string) {
  return language?.startsWith("zh") ? option.zh : option.name;
}
