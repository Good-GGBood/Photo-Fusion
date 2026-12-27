import { NativeModules } from "react-native";

type Bridge = {
  read(edition: string, offset: number, length: number): Promise<string>;
  block(id: string, offset: number, encoded: string): Promise<number>;
  open(id: string, size: number, save: boolean, pins: number[][], zh: boolean,
    lat: number, lon: number, zoom: number): Promise<number>;
};
function isBridge(value: unknown): value is Bridge {
  return !!value && typeof value === "object" && "read" in value && typeof value.read === "function"
    && "open" in value && typeof value.open === "function" && "block" in value && typeof value.block === "function";
}
const bridge: unknown = NativeModules.PhotoFusionMap;
export const nativeMaps = isBridge(bridge) ? bridge : undefined;
