import { isRecord, parseJson } from "@/lib/guards";

type MapMessage =
  | { type: "select"; key: string }
  | { type: "tileerror" }
  | { type: "tileready" }
  | { type: "attribution" };

/** Accept only the small map bridge protocol; selection is checked against current groups by its caller. */
export function parseMapMessage(text: string): MapMessage | null {
  if (text.length > 512) return null;
  try {
    const value = parseJson(text);
    if (!isRecord(value)) return null;
    if (value.type === "select" && typeof value.key === "string") return { type: value.type, key: value.key };
    if (value.type === "tileready" || value.type === "tileerror" || value.type === "attribution") return { type: value.type };
  } catch { /* Malformed input is outside the bridge protocol. */ }
  return null;
}
