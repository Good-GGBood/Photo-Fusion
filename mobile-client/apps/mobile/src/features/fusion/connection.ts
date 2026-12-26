import { z } from "zod";
import i18n from "@/i18n";

export function receiverAddress(server: string): string {
  let url: URL;
  try { url = new URL(server.trim()); }
  catch { throw new Error(i18n.t("fusion.addressRequired")); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error(i18n.t("fusion.addressInvalid"));
  }
  url.protocol = "https:";
  return url.origin;
}

/** Public readiness only. This never treats a health response as pairing approval. */
export async function probeReceiver(server: string): Promise<string> {
  const base = receiverAddress(server);
  const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(i18n.t("fusion.httpAddressError", { status: response.status }));
  const value: unknown = await response.json();
  const result = z.object({ service: z.literal("photo-fusion-receiver"), version: z.string(), authenticationRequired: z.literal(true) }).safeParse(value);
  if (!result.success) throw new Error(i18n.t("fusion.wrongService"));
  return result.data.version;
}
