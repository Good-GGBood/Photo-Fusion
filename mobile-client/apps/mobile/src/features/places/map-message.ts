import { isRecord, parseJson } from "@/lib/guards";

type MapMessage =
  | { type: "pick" | "install"; id: number }
  | { type: "pack"; id: number; token: string; offset: number; bytes: string }
  | { type: "render" | "save"; id: number; token: string; size: number; lat: number; lon: number; zoom: number }
  | { type: "atlas"; id: number; z: number; x: number; y: number }
  | { type: "cover"; index: number; revision: number }
  | { type: "select"; key: string }
  | { type: "ready" | "painted" | "uncovered" | "covered" }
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
    if (value.type === "pick" || value.type === "install") {
      const id = value.id;
      return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? { type: value.type, id } : null;
    }
    if (value.type === "atlas") {
      const { id, z, x, y } = value;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 ||
          typeof z !== "number" || !Number.isInteger(z) || z < 0 || z > 14 ||
          typeof x !== "number" || !Number.isInteger(x) || x < 0 || x >= 2 ** z ||
          typeof y !== "number" || !Number.isInteger(y) || y < 0 || y >= 2 ** z) return null;
      return { type: "atlas", id, z, x, y };
    }
    if (value.type === "cover") {
      const { index, revision } = value;
      if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 ||
          typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) return null;
      return { type: "cover", index, revision };
    }
    if (value.type === "select" && typeof value.key === "string") return { type: value.type, key: value.key };
    if (value.type === "ready" || value.type === "painted" || value.type === "uncovered" || value.type === "covered") return { type: value.type };
    if (value.type === "tileready" || value.type === "tileerror" || value.type === "attribution") return { type: value.type };
  } catch { /* Malformed input is outside the bridge protocol. */ }
  return null;
}
