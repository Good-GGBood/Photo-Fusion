import { NativeModules } from "react-native";

type Bridge = {
  cover(source: string, session: string, index: number): Promise<string | null>;
  read(z: number, x: number, y: number): Promise<string>;
  install(): Promise<number>;
  block(id: string, offset: number, encoded: string): Promise<number>;
  open(id: string, size: number, save: boolean, pins: number[][], zh: boolean,
    lat: number, lon: number, zoom: number): Promise<number | { index: number; lat: number; lon: number; zoom: number }>;
};
function isBridge(value: unknown): value is Bridge {
  return !!value && typeof value === "object" && "read" in value && typeof value.read === "function"
    && "cover" in value && typeof value.cover === "function"
    && "install" in value && typeof value.install === "function"
    && "open" in value && typeof value.open === "function" && "block" in value && typeof value.block === "function";
}
const bridge: unknown = NativeModules.PhotoFusionMap;
export const nativeMaps = isBridge(bridge) ? bridge : undefined;
