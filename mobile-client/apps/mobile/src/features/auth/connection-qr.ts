import { NativeModules } from "react-native";
import { privateAddress } from "./secure-computer";

declare module "react-native" {
  interface NativeModulesStatic {
    PhotoFusionQr?: { scan: (fromImage: boolean, prompt: string) => Promise<string | null> };
  }
}

export type ConnectionQr = { origin: string; code: string };

export function parseConnectionQr(value: unknown): ConnectionQr | null {
  if (typeof value !== "string" || value.length > 100) return null;
  const match = /^PF1\|(https:\/\/([0-9.]+):8000)\|([0-9A-F]{20})$/.exec(value);
  if (!match || !privateAddress(match[2])) return null;
  return { origin: match[1], code: match[3] };
}

export async function scanConnection(fromImage: boolean, prompt: string) {
  const scanner = NativeModules.PhotoFusionQr;
  if (!scanner) throw { code: "unavailable" };
  const text = await scanner.scan(fromImage, prompt);
  if (text === null) return null;
  const target = parseConnectionQr(text);
  if (!target) throw { code: "invalid" };
  return target;
}
