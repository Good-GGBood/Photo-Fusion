import { Platform } from "react-native";
import { isDevice } from "expo-device";
import { getIpAddressAsync } from "expo-network";
import {
  createApiClient,
  endpoints,
  userIdFromAccessToken,
} from "@librephotos/api-client";
import { networkFetch, networkRequests } from "@/sync/network-requests";

const hotspot = "http://192.168.137.1:8000";

// Never enumerate other machines. A fresh install only knows the Windows
// hotspot on its own subnet (or the Android emulator's host adapter).
async function hotspotOrigin() {
  if (Platform.OS === "web") return null;
  if (Platform.OS === "android" && isDevice === false)
    return "http://10.0.2.2:8000";
  const ip = await getIpAddressAsync();
  return /^192\.168\.137\.\d{1,3}$/.test(ip) && ip !== "192.168.137.1"
    ? hotspot
    : null;
}

/** A service hint, not proof of identity. Never send credentials during discovery. */
export async function findHotspot(signal: AbortSignal): Promise<string | null> {
  try {
    return await networkRequests.run(
      async (scope) => {
        const url = await hotspotOrigin();
        if (!url || !scope.isActive()) return null;
        const endpoint = url + "/api/firsttimesetup/";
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
        return data &&
          typeof data === "object" &&
          "photoFusionHost" in data &&
          data.photoFusionHost === true &&
          "isFirstTimeSetup" in data &&
          data.isFirstTimeSetup === false
          ? url
          : null;
      },
      { signal, timeoutMs: 3500 },
    );
  } catch {
    return null;
  }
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
