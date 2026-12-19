import { NativeModules, Platform } from "react-native";
import { isRecord } from "@/lib/guards";
import { serverStorage } from "@/lib/tokenStorage";
import { isDevice } from "expo-device";
import { getIpAddressAsync } from "expo-network";
import {
  createApiClient,
  endpoints,
  userIdFromAccessToken,
} from "@librephotos/api-client";
import { networkFetch, networkRequests } from "@/sync/network-requests";

const hotspot = "http://192.168.137.1:8000";

export type Computer = {
  origin: string;
  id?: string;
  source: "saved" | "lan" | "hotspot";
};

const validId = /^[0-9a-f]{16}$/;
function privateAddress(ip: string) {
  const parts = ip.split(".");
  if (
    parts.length !== 4 ||
    parts.some((n) => !/^(0|[1-9][0-9]{0,2})$/.test(n) || Number(n) > 255)
  )
    return false;
  const [a, b] = parts.map(Number);
  return (
    a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  );
}

export function localComputer(saved: string | null) {
  const host = saved?.match(/^http:\/\/([\d.]+):8000$/)?.[1];
  return !!host && privateAddress(host);
}

async function hotspotOrigin() {
  if (Platform.OS === "web") return null;
  if (Platform.OS === "android" && isDevice === false)
    return "http://10.0.2.2:8000";
  const ip = await getIpAddressAsync();
  return /^192\.168\.137\.\d{1,3}$/.test(ip) && ip !== "192.168.137.1"
    ? hotspot
    : null;
}

// These public hints select an address, never authorize a session. Only
// check origins from Android NSD, the saved URL, or the known hotspot.
async function check(
  computer: Computer,
  signal: AbortSignal,
): Promise<Computer | null> {
  try {
    return await networkRequests.run(
      async (scope) => {
        const endpoint = computer.origin + "/api/firsttimesetup/";
        const response = await globalThis.fetch(endpoint, {
          signal: scope.signal,
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (
          response.status !== 200 ||
          response.redirected ||
          (response.url && response.url !== endpoint) ||
          !response.headers
            .get("content-type")
            ?.toLowerCase()
            .startsWith("application/json")
        )
          return null;
        const data: unknown = await response.json();
        const id = response.headers.get("x-photo-fusion-id");
        if (computer.id && id !== computer.id) return null;
        if (
          !scope.isActive() ||
          !data ||
          typeof data !== "object" ||
          !("photoFusionHost" in data) ||
          data.photoFusionHost !== true ||
          !("isFirstTimeSetup" in data) ||
          data.isFirstTimeSetup !== false
        )
          return null;
        return id && validId.test(id) ? { ...computer, id } : computer;
      },
      { signal, timeoutMs: 3000 },
    );
  } catch {
    return null;
  }
}

type Browser = { browse(): Promise<unknown> };
function isBrowser(value: unknown): value is Browser {
  return isRecord(value) && typeof value.browse === "function";
}
export async function browseLan(signal: AbortSignal): Promise<Computer[]> {
  const discovery: unknown = NativeModules.PhotoFusionLan;
  if (Platform.OS !== "android" || !isBrowser(discovery) || signal.aborted) return [];
  try {
    const hints = await networkRequests.run(() => discovery.browse(), {
      signal,
      timeoutMs: 4200,
    });
    if (!Array.isArray(hints) || signal.aborted) return [];
    const candidates = new Map<string, Computer>();
    for (const hint of hints.slice(0, 8)) {
      if (!isRecord(hint)) continue;
      const { address, id } = hint;
      if (
        typeof address !== "string" ||
        !privateAddress(address) ||
        typeof id !== "string" ||
        !validId.test(id)
      )
        continue;
      const origin = "http://" + address + ":8000";
      candidates.set(origin, { origin, id, source: "lan" });
    }
    const results = await Promise.all(
      [...candidates.values()].map((c) => check(c, signal)),
    );
    return results
      .filter((c): c is Computer => c !== null)
      .sort((a, b) => a.origin.localeCompare(b.origin));
  } catch {
    return [];
  }
}

export type Choices = { options: Computer[]; selected?: Computer };
export async function findComputers(
  saved: string | null,
  signal: AbortSignal,
): Promise<Choices> {
  const pinned = saved ? await serverStorage.lanId().catch(() => null) : null;
  if (saved && localComputer(saved)) {
    const previous = await check(
      { origin: saved, source: "saved", id: pinned || undefined },
      signal,
    );
    if (previous) return { options: [previous], selected: previous };
  }
  const options = await browseLan(signal);
  if (!options.length && !signal.aborted) {
    const origin = await hotspotOrigin().catch(() => null);
    if (origin) {
      const computer = await check({ origin, source: "hotspot" }, signal);
      if (computer) options.push(computer);
    }
  }
  // A different computer must be explicitly chosen, even if it is the only
  // response. A new address for the same remembered ID can be preselected.
  const matches = pinned
    ? options.filter((c) => c.id === pinned)
    : saved
      ? []
      : options;
  return { options, selected: matches.length === 1 ? matches[0] : undefined };
}

export async function confirmComputer(computer: Computer, signal: AbortSignal) {
  if (
    computer.source === "hotspot" &&
    (await hotspotOrigin().catch(() => null)) !== computer.origin
  )
    return false;
  return !!(await check(computer, signal));
}

// Login is scoped to the displayed origin. A stale session must never refresh
// or attach its tokens to a different computer, including after a redirect.
export async function loginToDesktop(
  origin: string,
  username: string,
  password: string,
  signal: AbortSignal,
) {
  const guest = createApiClient({
    baseUrl: origin,
    tokens: {
      getAccessToken: () => null,
      getRefreshToken: () => null,
      setAccessToken: () => {},
      clearTokens: () => {},
    },
    useCredentials: false,
    fetch: (input, init) =>
      networkFetch(input, {
        ...init,
        signal,
        credentials: "omit",
        redirect: "error",
      }),
  });
  const pair = await endpoints.login(guest, {
    username: username.trim(),
    password,
  });
  if (!pair.refresh || userIdFromAccessToken(pair.access) === null)
    throw new Error("Invalid login response");
  return pair;
}
