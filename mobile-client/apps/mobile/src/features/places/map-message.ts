import { isRecord, parseJson } from "@/lib/guards";

type MapMessage =
  | { type: "pick"; id: number }
  | { type: "pack"; id: number; token: string; offset: number; bytes: string }
  | { type: "render" | "save"; id: number; token: string; size: number; lat: number; lon: number; zoom: number }
  | { type: "atlas"; id: number; edition: string; offset: number; length: number }
  | { type: "select"; key: string }
  | { type: "tileerror" }
  | { type: "tileready" }
  | { type: "attribution" };

/** Accept only the small map bridge protocol; selection is checked against current groups by its caller. */
export function parseMapMessage(text: string): MapMessage | null {
  if (text.length > 263000) return null;
  try {
    const value = parseJson(text);
    if (!isRecord(value)) return null;
    if (value.type === "pack" || value.type === "render" || value.type === "save") {
      const { type, id, token, offset, bytes, size, lat, lon, zoom } = value;
      if (typeof token !== "string" || !/^[0-9]{1,20}$/.test(token) ||
          typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return null;
      if (type === "pack") {
        if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset >= 96 * 1048576 ||
            typeof bytes !== "string" || !bytes.length || bytes.length > 262144 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(bytes)) return null;
        return { type, id, token, offset, bytes };
      }
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > 96 * 1048576 ||
          typeof lat !== "number" || !Number.isFinite(lat) || Math.abs(lat) > 90 ||
          typeof lon !== "number" || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
          typeof zoom !== "number" || !Number.isFinite(zoom) || zoom < 0 || zoom > 20) return null;
      return { type, id, token, size, lat, lon, zoom };
    }
    if (text.length > 512) return null;
    if (value.type === "pick") {
      const id = value.id;
      return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? { type: "pick", id } : null;
    }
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
