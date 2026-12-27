import { isRecord, parseJson } from "@/lib/guards";

type MapMessage =
  | { type: "atlas"; id: number; edition: string; offset: number; length: number }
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
    if (value.type === "atlas") {
      const { id, edition, offset, length } = value;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 ||
          typeof edition !== "string" || (edition !== "" && !/^[0-9]{8}$/.test(edition)) ||
          typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > 1e12 ||
          typeof length !== "number" || !Number.isSafeInteger(length) || length < 1 || length > 2097152) return null;
      return { type: "atlas", id, edition, offset, length };
    }
    if (value.type === "select" && typeof value.key === "string") return { type: value.type, key: value.key };
    if (value.type === "tileready" || value.type === "tileerror" || value.type === "attribution") return { type: value.type };
  } catch { /* Malformed input is outside the bridge protocol. */ }
  return null;
}
