import { Alert, NativeModules, Platform } from "react-native";
import { isRecord } from "@/lib/guards";
import i18n from "@/i18n";

export type Identity = {
  pin: string;
  id?: string;
  known: boolean;
  changed: boolean;
};
type Transport = {
  inspect(origin: string): Promise<unknown>;
  approve(origin: string, pin: string): Promise<boolean>;
};
declare module "react-native" {
  interface NativeModulesStatic {
    PhotoFusionTls?: Transport;
  }
}
function transport(): Transport | undefined {
  const native = NativeModules.PhotoFusionTls;
  if (!isRecord(native) || typeof native.inspect !== "function" ||
      typeof native.approve !== "function") return undefined;
  return native;
}

export function privateAddress(ip: string) {
  const parts = ip.split(".");
  if (parts.length !== 4 ||
      parts.some((n) => !/^(0|[1-9][0-9]{0,2})$/.test(n) || Number(n) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function localTls(origin: string) {
  const host = origin.match(/^https:\/\/([\d.]+):(8000|8765)$/)?.[1];
  return !!host && privateAddress(host);
}

export async function inspectComputer(origin: string): Promise<Identity | undefined> {
  if (Platform.OS !== "android" || !localTls(origin)) return undefined;
  const native = transport();
  if (!native) throw new Error("Secure transport unavailable");
  const data = await native.inspect(origin);
  if (!isRecord(data) || typeof data.pin !== "string" || !/^[a-f0-9]{64}$/.test(data.pin) ||
      typeof data.known !== "boolean" || typeof data.changed !== "boolean")
    throw new Error("Missing computer identity");
  return { pin:data.pin, known:data.known, changed:data.changed,
    id:typeof data.id === "string" ? data.id : undefined };
}

function compare(origin: string, pin: string): Promise<boolean> {
  const code = pin.slice(0,20).toUpperCase().match(/.{4}/g)?.join(" ");
  return new Promise(resolve => Alert.alert(
    i18n.t("fusion.tlsTitle"),
    i18n.t("fusion.tlsCompare", { origin, code }),
    [
      { text:i18n.t("fusion.tlsCancel"), style:"cancel", onPress:()=>resolve(false) },
      { text:i18n.t("fusion.tlsAccept"), onPress:()=>resolve(true) },
    ],
    { cancelable:true, onDismiss:()=>resolve(false) },
  ));
}

export type Approval = "ok" | "tlsChanged" | "tlsCancelled" | "tlsUnavailable";
export async function authorizeComputer(origin: string, expected?: string, signal?: AbortSignal, qrCode?: string): Promise<Approval> {
  if (!origin.startsWith("https://")) return "tlsUnavailable";
  if (Platform.OS !== "android" || !localTls(origin)) return qrCode === undefined ? "ok" : "tlsUnavailable";
  try {
    const identity = await inspectComputer(origin);
    if (!identity || signal?.aborted) return "tlsUnavailable";
    // An untrusted image supplies a destination, never approval to send credentials.
    if (qrCode !== undefined && identity.pin.slice(0, 20).toUpperCase() !== qrCode) return "tlsChanged";
    if (identity.changed || (expected && expected !== identity.pin)) return "tlsChanged";
    if (!identity.known && !(await compare(origin,identity.pin))) return "tlsCancelled";
    if (signal?.aborted) return "tlsCancelled";
    const approved = await transport()?.approve(origin,identity.pin);
    return approved && !signal?.aborted ? "ok" : "tlsChanged";
  } catch {
    return "tlsUnavailable";
  }
}
